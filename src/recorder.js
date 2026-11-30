import fs from 'node:fs';
import {Writer} from 'wav';
import {getVoiceManager, LiveKitRtcConnection} from '@fluxerjs/voice';
import {writeWavPath} from './store.js';

/** @type {Map<string, any>} */
const active = new Map();

export function getActive(guildId) {
  return active.get(guildId) || null;
}

export async function startRecording({client, message, channel, notesChannelId = null, title = null, meetingId = null}) {
  const guildId = message.guildId;
  if (active.has(guildId)) {
    throw new Error('A meeting is already being recorded in this community. Use `!meeting stop` first.');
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

  const participants = new Map();
  let frames = 0;
  let subs = [];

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
    writer,
    out,
    participants,
    frames,
    subs,
    stopRequested: false,
  };

  if (connection instanceof LiveKitRtcConnection) {
    subs = voiceManager.subscribeChannelParticipants(channel.id);
    session.subs = subs;

    connection.on('speakerStart', ({participantId}) => {
      participants.set(participantId, (participants.get(participantId) || 0) + 1);
    });

    connection.on('audioFrame', (frame) => {
      if (session.stopRequested) return;
      // Downmix to mono Int16 if needed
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
      // Resample-ish: if not 48k, still write (whisper is robust); prefer native rate if 48k
      const buf = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
      writer.write(buf);
      session.frames += 1;
    });
  }

  active.set(guildId, session);
  return session;
}

export async function stopRecording(guildId) {
  const session = active.get(guildId);
  if (!session) return null;
  session.stopRequested = true;

  try {
    for (const sub of session.subs || []) {
      try { sub.stop(); } catch {}
    }
  } catch {}

  await new Promise((resolve) => {
    session.writer.end();
    session.out.on('finish', resolve);
    session.out.on('close', resolve);
    setTimeout(resolve, 2000);
  });

  try { session.connection.stop(); } catch {}
  try { session.voiceManager.leave(guildId); } catch {}

  active.delete(guildId);
  return session;
}
