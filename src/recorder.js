import fs from 'node:fs';
import {Writer} from 'wav';
import {getVoiceManager, LiveKitRtcConnection} from '@fluxerjs/voice';
import {writeWavPath} from './store.js';

/** @type {Map<string, any>} */
const active = new Map();

export function getActive(guildId) {
  return active.get(guildId) || null;
}

function stopSubs(session) {
  for (const sub of session.subs || []) {
    try {
      sub.stop();
    } catch {}
  }
  session.subs = [];
}

function detachConnection(session) {
  stopSubs(session);
  const conn = session.connection;
  if (!conn) return;
  try {
    conn.removeAllListeners?.('audioFrame');
    conn.removeAllListeners?.('speakerStart');
    conn.removeAllListeners?.('disconnect');
    conn.removeAllListeners?.('serverLeave');
    conn.removeAllListeners?.('error');
  } catch {}
  try {
    conn.stop?.();
  } catch {}
  try {
    conn.disconnect?.();
  } catch {}
  session.connection = null;
}

function wireAudio(session, connection) {
  if (!(connection instanceof LiveKitRtcConnection)) return;

  const voiceManager = session.voiceManager;
  const participants = session.participants;
  const channelId = session.channelId;

  stopSubs(session);
  const subs = voiceManager.subscribeChannelParticipants(channelId);
  session.subs = subs;

  connection.on('speakerStart', ({participantId}) => {
    participants.set(participantId, (participants.get(participantId) || 0) + 1);
  });

  connection.on('audioFrame', (frame) => {
    if (session.stopRequested || !session.writer) return;
    let samples = frame.samples;
    if (frame.channels > 1) {
      const mono = new Int16Array(samples.length / frame.channels);
      for (let i = 0, j = 0; i < samples.length; i += frame.channels, j++) {
        let sum = 0;
        for (let c = 0; c < frame.channels; c++) sum += samples[i + c];
        mono[j] = sum / frame.channels;
      }
      samples = mono;
    }
    const buf = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
    try {
      session.writer.write(buf);
      session.frames += 1;
    } catch (err) {
      console.error('wav write failed', err);
    }
  });

  const onDrop = (reason) => {
    if (session.stopRequested) return;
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

/**
 * Re-attach to the VC for an in-progress recording without closing the WAV.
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
    detachConnection(session);
    try {
      session.voiceManager.leave(guildId);
    } catch {}

    let voiceChannel = channel;
    if (!voiceChannel) {
      voiceChannel = await client.channels.fetch(session.channelId).catch(() => null);
    }
    if (!voiceChannel) {
      throw new Error(`Could not find voice channel <#${session.channelId}>.`);
    }

    const connection = await session.voiceManager.join(voiceChannel);
    session.connection = connection;
    session.channelId = voiceChannel.id;
    session.client = client;
    session.dropped = false;
    session.dropReason = null;
    session.rejoinedAt = Date.now();
    session.autoRejoinAttempted = false;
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

  const voiceManager = getVoiceManager(client);
  const connection = await voiceManager.join(channel);
  const sessionId = `${guildId}-${Date.now()}`;
  const wavPath = writeWavPath(sessionId);

  const sampleRate = 48000;
  const channels = 1;
  const out = fs.createWriteStream(wavPath);
  const writer = new Writer({sampleRate, channels, bitDepth: 16});
  writer.pipe(out);

  const session = {
    sessionId,
    guildId,
    channelId: channel.id,
    textChannelId: message.channelId,
    notesChannelId: notesChannelId || message.channelId,
    title: title || 'Voice meeting',
    meetingId: meetingId || null,
    startedBy: message.author.id,
    startedAt: Date.now(),
    wavPath,
    connection,
    voiceManager,
    client,
    writer,
    out,
    participants: new Map(),
    frames: 0,
    subs: [],
    stopRequested: false,
    dropped: false,
    rejoining: false,
    autoRejoinAttempted: false,
  };

  wireAudio(session, connection);
  active.set(guildId, session);
  return session;
}

export async function stopRecording(guildId) {
  const session = active.get(guildId);
  if (!session) return null;
  session.stopRequested = true;
  session.dropped = false;

  detachConnection(session);

  await new Promise((resolve) => {
    session.writer.end();
    session.out.on('finish', resolve);
    session.out.on('close', resolve);
    setTimeout(resolve, 2000);
  });

  try {
    session.voiceManager.leave(guildId);
  } catch {}

  active.delete(guildId);
  return session;
}
