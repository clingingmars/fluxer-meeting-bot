import fs from 'node:fs';
import {Writer} from 'wav';
import {getVoiceManager, LiveKitRtcConnection, parseParticipantUserId} from '@fluxerjs/voice';
import {speakerWavPath} from './store.js';
import {noteChunk} from './speakers.js';
import {ensureLiveStage, isGuildVoiceOrStageChannel, isStageChannel} from './voiceChannels.js';

/** @type {Map<string, any>} */
const active = new Map();

export function getActive(guildId) {
  return active.get(guildId) || null;
}

export function listActive() {
  return [...active.values()];
}

function stopSubs(session) {
  for (const sub of session.subs || []) {
    try {
      sub.stop();
    } catch {}
  }
  session.subs = [];
}

/** Remove recording listeners from a connection without stopping it (used on migrate). */
function detachConnectionListeners(conn) {
  if (!conn) return;
  try {
    conn.removeAllListeners?.('audioFrame');
    conn.removeAllListeners?.('speakerStart');
    conn.removeAllListeners?.('disconnect');
    conn.removeAllListeners?.('serverLeave');
    conn.removeAllListeners?.('error');
  } catch {}
}

function detachConnection(session) {
  stopSubs(session);
  const conn = session.connection;
  if (!conn) return;
  detachConnectionListeners(conn);
  try {
    conn.stop?.();
  } catch {}
  try {
    conn.disconnect?.();
  } catch {}
  session.connection = null;
}

/** Leave guild voice only when no newer recording owns this community. */
function leaveGuildIfUnowned(session) {
  const current = active.get(session.guildId);
  if (current && current !== session) return;
  try {
    session.voiceManager.leave(session.guildId);
  } catch {}
}

function botUserId(session) {
  return session.client?.user?.id ? String(session.client.user.id) : null;
}

/** Normalize LiveKit identities (`user_…`, `m:…`) to Fluxer user ids when possible. */
function accountIdFromParticipant(participantId) {
  const raw = String(participantId || '');
  if (!raw) return '';
  return parseParticipantUserId(raw) || raw;
}

async function endStageInstance(channel, reason) {
  if (!channel) return;
  try {
    const instance = channel.stageInstance || (await channel.fetchStageInstance?.().catch(() => null));
    if (instance?.delete) {
      await instance.delete({disconnectAll: false, reason});
    }
  } catch (err) {
    console.warn('end stage failed', channel.id, err?.message || err);
  }
}

function ensureTrack(session, participantId, sampleRate) {
  const id = String(participantId);
  let track = session.tracks.get(id);
  if (track) return track;
  const rate = sampleRate || 48000;
  const wavPath = speakerWavPath(session.sessionId, id);
  const out = fs.createWriteStream(wavPath);
  const writer = new Writer({sampleRate: rate, channels: 1, bitDepth: 16});
  writer.pipe(out);
  track = {
    participantId: id,
    wavPath,
    writer,
    out,
    sampleRate: rate,
    samplesWritten: 0,
    chunks: [],
  };
  session.tracks.set(id, track);
  console.log('recording speaker', id);
  return track;
}

/**
 * Subscribe to a LiveKit participant identity.
 * `session.subscribed` keys are the exact identity string passed to LiveKit
 * (not the normalized account id), so a later `speakerStart` with `user_…` /
 * `m:…` is not skipped after a pre-subscribe with a plain user id.
 */
function subscribeSpeaker(session, connection, participantId) {
  const identity = String(participantId || '');
  if (!identity) return;
  const id = accountIdFromParticipant(identity);
  if (!id || id === botUserId(session)) return;
  if (session.subscribed.has(identity)) return;
  try {
    connection.subscribeParticipantAudio(identity, {autoResubscribe: true});
    session.knownSpeakers.add(id);
    session.subscribed.add(identity);
  } catch (err) {
    console.error('subscribe speaker failed', identity, err);
  }
}

function subscribeKnownSpeakers(session, connection) {
  const present = session.voiceManager.listParticipantsInChannel(session.guildId, session.channelId) || [];
  for (const identity of present) {
    subscribeSpeaker(session, connection, identity);
  }
  // Account ids we already heard — try them too; speakerStart will still
  // subscribe the real LiveKit identity when it differs.
  for (const id of session.knownSpeakers) {
    subscribeSpeaker(session, connection, id);
  }
}

function monoSamples(frame) {
  let samples = frame.samples;
  if (!samples?.length) return null;
  const channels = frame.channels || 1;
  if (channels <= 1) return samples;
  const mono = new Int16Array(Math.floor(samples.length / channels));
  for (let i = 0, j = 0; i + channels - 1 < samples.length; i += channels, j++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += samples[i + c];
    mono[j] = sum / channels;
  }
  return mono;
}

function wireAudio(session, connection) {
  if (!(connection instanceof LiveKitRtcConnection)) return;

  stopSubs(session);
  // Re-subscribe after a rejoin/migrate even if we already know these accounts.
  session.subscribed.clear();

  connection.on('speakerStart', ({participantId}) => {
    const id = accountIdFromParticipant(participantId);
    if (!id || id === botUserId(session)) return;
    session.knownSpeakers.add(id);
    session.participants.set(id, (session.participants.get(id) || 0) + 1);
    subscribeSpeaker(session, connection, participantId);
  });

  connection.on('audioFrame', (frame) => {
    if (session.stopRequested) return;
    const participantId = accountIdFromParticipant(frame.participantId);
    if (!participantId || participantId === botUserId(session)) return;
    const samples = monoSamples(frame);
    if (!samples?.length) return;
    const sampleRate = frame.sampleRate || 48000;
    const track = ensureTrack(session, participantId, sampleRate);
    if (track.sampleRate !== sampleRate) {
      console.warn('ignoring sample-rate change', participantId, sampleRate);
      return;
    }
    const owned = Buffer.from(samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength));
    const meetingMs = Date.now() - session.startedAt;
    try {
      track.writer.write(owned);
      const next = noteChunk(track, {sampleCount: samples.length, meetingMs, sampleRate});
      track.samplesWritten = next.samplesWritten;
      session.frames += 1;
    } catch (err) {
      console.error('wav write failed', participantId, err);
    }
  });

  subscribeKnownSpeakers(session, connection);

  const onDrop = (reason) => {
    // Ignore disconnect from a connection we already migrated away from.
    if (session.connection !== connection) return;
    if (session.stopRequested || session.rejoining) return;
    if (session.dropped) return;
    session.dropped = true;
    session.droppedAt = Date.now();
    session.dropReason = reason || 'disconnect';
    console.warn('voice dropped', session.guildId, session.sessionId, reason);
    // Auto-rejoin once; manual !meeting rejoin remains available if this fails
    if (!session.autoRejoinAttempted) {
      session.autoRejoinAttempted = true;
      setTimeout(() => {
        if (session.stopRequested || !active.has(session.guildId)) return;
        rejoinRecording(session.client, {guildId: session.guildId}).catch((err) => {
          console.error('auto-rejoin failed', session.guildId, err);
        });
      }, 1500);
    }
  };

  connection.on('disconnect', () => onDrop('disconnect'));
  connection.on('serverLeave', () => onDrop('serverLeave'));
  connection.on('error', (err) => {
    console.error('voice connection error', session.guildId, err);
  });
}

function attachMigrateHandler(session) {
  if (session._migrateHandler) return;
  const handler = (oldConnection, newConnection) => {
    if (session.stopRequested || session.rejoining) return;
    // Only follow a migrate of *this* session's connection. A null connection
    // during rejoin/leave must not match another guild's migrate event.
    if (!session.connection || session.connection !== oldConnection) return;
    if (active.get(session.guildId) !== session) return;
    console.log('voice connection migrated', session.guildId, session.channelId);
    // Strip listeners from the old room so its disconnect cannot trigger rejoin.
    stopSubs(session);
    detachConnectionListeners(oldConnection);
    session.connection = newConnection;
    session.dropped = false;
    session.dropReason = null;
    wireAudio(session, newConnection);
  };
  session._migrateHandler = handler;
  session.voiceManager.on('connectionMigrate', handler);
}

function detachMigrateHandler(session) {
  if (!session?._migrateHandler || !session.voiceManager) return;
  try {
    session.voiceManager.off('connectionMigrate', session._migrateHandler);
  } catch {}
  session._migrateHandler = null;
}

async function joinRecordingChannel(voiceManager, channel, title) {
  if (!isStageChannel(channel)) {
    return {connection: await voiceManager.join(channel), createdStage: false};
  }

  let createdStage = false;
  try {
    createdStage = await ensureLiveStage(channel, title);
  } catch (err) {
    console.warn('ensure live stage failed', channel.id, err?.message || err);
  }

  try {
    try {
      const connection = await voiceManager.join(channel, {speaker: true});
      return {connection, createdStage};
    } catch (err) {
      console.warn('stage speaker join failed; joining as audience', channel.id, err?.message || err);
      const connection = await voiceManager.join(channel, {speaker: false});
      return {connection, createdStage};
    }
  } catch (err) {
    if (createdStage) {
      await endStageInstance(channel, 'Meeting join failed');
    }
    throw err;
  }
}

/**
 * Re-attach to the VC/stage for an in-progress recording without closing the WAV.
 */
export async function rejoinRecording(client, {guildId, channel = null} = {}) {
  const session = active.get(guildId);
  if (!session) {
    throw new Error('No active recording to rejoin. Start with `!meeting start` first.');
  }
  if (session.stopRequested) {
    throw new Error('Recording is already stopping.');
  }
  if (session.rejoining) {
    throw new Error('Already trying to rejoin — wait a moment.');
  }

  session.rejoining = true;
  try {
    // Resolve/validate the target before leaving voice so a bad channel id
    // cannot tear down a healthy recording with nothing to reconnect to.
    let voiceChannel = channel;
    if (!voiceChannel) {
      voiceChannel = await client.channels.fetch(session.channelId).catch(() => null);
    }
    if (!voiceChannel) {
      throw new Error(`Could not find voice channel <#${session.channelId}>.`);
    }
    if (!isGuildVoiceOrStageChannel(voiceChannel, guildId)) {
      throw new Error('Voice/stage channel must be in this community.');
    }

    detachConnection(session);
    try {
      session.voiceManager.leave(guildId);
    } catch {}

    const previousOwnedStageId = session.ownedStageChannelId
      ? String(session.ownedStageChannelId)
      : null;
    const {connection, createdStage} = await joinRecordingChannel(
      session.voiceManager,
      voiceChannel,
      session.title,
    );
    if (session.stopRequested || active.get(guildId) !== session) {
      try {
        connection.stop?.();
      } catch {}
      try {
        connection.disconnect?.();
      } catch {}
      if (createdStage) {
        await endStageInstance(voiceChannel, 'Meeting rejoin aborted');
      }
      leaveGuildIfUnowned(session);
      throw new Error('Recording is already stopping.');
    }
    session.connection = connection;
    session.channelId = voiceChannel.id;
    session.isStage = isStageChannel(voiceChannel);
    // End a previously owned stage when we move away from it (whether or not
    // this rejoin also created a new stage on the destination channel).
    if (previousOwnedStageId && previousOwnedStageId !== String(voiceChannel.id)) {
      const abandoned = await client.channels.fetch(previousOwnedStageId).catch(() => null);
      await endStageInstance(abandoned, 'Meeting moved to another channel');
    }
    session.ownedStageChannelId = createdStage ? String(voiceChannel.id) : null;
    session.client = client;
    session.dropped = false;
    session.dropReason = null;
    session.rejoinedAt = Date.now();
    session.autoRejoinAttempted = false;
    attachMigrateHandler(session);
    wireAudio(session, connection);
    return session;
  } finally {
    session.rejoining = false;
  }
}

export async function startRecording({client, message, channel, notesChannelId = null, title = null, meetingId = null}) {
  const guildId = message.guildId;
  const existing = active.get(guildId);
  if (existing) {
    if (existing.dropped || !existing.connection) {
      // Resume instead of blocking when the bot already dropped from the call
      return rejoinRecording(client, {guildId, channel});
    }
    throw new Error('A meeting is already being recorded in this community. Use `!meeting stop` first, or `!meeting rejoin` if the bot left the VC.');
  }

  if (!isGuildVoiceOrStageChannel(channel, guildId)) {
    throw new Error('Voice/stage channel must be in this community.');
  }

  const voiceManager = getVoiceManager(client);
  const meetingTitle = title || 'Voice meeting';
  const {connection, createdStage} = await joinRecordingChannel(voiceManager, channel, meetingTitle);
  const sessionId = `${guildId}-${Date.now()}`;

  const session = {
    sessionId,
    guildId,
    channelId: channel.id,
    isStage: isStageChannel(channel),
    ownedStageChannelId: createdStage ? String(channel.id) : null,
    textChannelId: message.channelId,
    notesChannelId: notesChannelId || message.channelId,
    title: meetingTitle,
    meetingId: meetingId || null,
    startedBy: message.author.id,
    startedAt: Date.now(),
    connection,
    voiceManager,
    client,
    tracks: new Map(),
    knownSpeakers: new Set(),
    subscribed: new Set(),
    participants: new Map(),
    frames: 0,
    subs: [],
    stopRequested: false,
    dropped: false,
    rejoining: false,
    autoRejoinAttempted: false,
    wavPaths: [],
  };

  attachMigrateHandler(session);
  wireAudio(session, connection);
  active.set(guildId, session);
  return session;
}

export async function stopRecording(guildId) {
  const session = active.get(guildId);
  // Claim synchronously so manual stop and autostop cannot both finalize.
  if (!session || session.stopRequested) return null;
  session.stopRequested = true;
  session.dropped = false;
  active.delete(guildId);
  detachMigrateHandler(session);

  try {
    detachConnection(session);

    const openTracks = [...session.tracks.values()];
    try {
      await Promise.all(openTracks.map((track) => new Promise((resolve) => {
        try {
          track.writer.end();
        } catch (err) {
          console.error('wav end failed', track.participantId, err);
          resolve();
          return;
        }
        track.out.on('finish', resolve);
        track.out.on('close', resolve);
        setTimeout(resolve, 2000);
      })));
    } catch (err) {
      // Still hand the session to finalize so notes can run / be retried by the caller.
      console.error('wav flush failed', guildId, err);
    }

    session.wavPaths = openTracks.map((track) => track.wavPath).filter(Boolean);
    session.tracks = openTracks.map((track) => ({
      participantId: track.participantId,
      wavPath: track.wavPath,
      sampleRate: track.sampleRate,
      samplesWritten: track.samplesWritten,
      chunks: track.chunks,
    }));
  } finally {
    // End only the stage we opened, and only if we are still on that channel.
    if (
      session.ownedStageChannelId &&
      String(session.ownedStageChannelId) === String(session.channelId)
    ) {
      const channel = await session.client.channels.fetch(session.channelId).catch(() => null);
      await endStageInstance(channel, 'Meeting recording ended');
    }
    leaveGuildIfUnowned(session);
  }

  return session;
}
