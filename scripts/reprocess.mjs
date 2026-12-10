// Re-run transcription, summary and notes delivery for a recording whose
// `!meeting stop` failed. The in-memory timing map is gone after a restart, so
// each track is assumed to be one contiguous block that ended when the file was
// last written; line timestamps are approximate.
//
// Usage (inside the bot image, with the same env/secrets as the bot):
//   node scripts/reprocess.mjs <meetingId> <dir-with-speaker-wavs> [--dry-run]
//   node scripts/reprocess.mjs <meetingId> <dir-with-speaker-wavs> --post
// --dry-run saves notes-<meetingId>.json in the WAV dir; --post delivers that file
// without transcribing again.

import fs from 'node:fs';
import path from 'node:path';
import {Client} from '@fluxerjs/core';
import {buildSpeakerTranscript} from '../src/transcript.js';
import {summarizeTranscript} from '../src/summarize.js';
import {deliverNotes} from '../src/deliverNotes.js';
import {getMeeting, updateMeeting} from '../src/store.js';

const [meetingId, dir] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dryRun = process.argv.includes('--dry-run');
const postSaved = process.argv.includes('--post');
if (!meetingId || !dir) {
  console.error('usage: node scripts/reprocess.mjs <meetingId> <wav-dir> [--dry-run]');
  process.exit(2);
}

const meeting = getMeeting(meetingId);
if (!meeting) throw new Error(`meeting ${meetingId} not found`);
const startedAt = meeting.recordingStartedAt || meeting.sentStart || meeting.startAt;
if (!startedAt) throw new Error(`meeting ${meetingId} has no recording start time`);

function readWavFormat(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(44);
    fs.readSync(fd, head, 0, 44, 0);
    return {sampleRate: head.readUInt32LE(24), channels: head.readUInt16LE(22), bits: head.readUInt16LE(34)};
  } finally {
    fs.closeSync(fd);
  }
}

const tracks = [];
for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.wav')).sort()) {
  const m = /-user_(\d{16,22})_/.exec(name);
  if (!m) continue;
  const wavPath = path.join(dir, name);
  const st = fs.statSync(wavPath);
  const {sampleRate, channels, bits} = readWavFormat(wavPath);
  const samples = Math.floor((st.size - 44) / (channels * (bits / 8)));
  const endMs = st.mtimeMs - startedAt;
  const meetingMs = Math.max(0, endMs - (samples / sampleRate) * 1000);
  tracks.push({
    participantId: m[1],
    wavPath,
    sampleRate,
    samplesWritten: samples,
    chunks: [{meetingMs, sampleOffset: 0, sampleCount: samples}],
  });
}
if (!tracks.length) throw new Error(`no speaker WAVs in ${dir}`);

console.log(`meeting ${meetingId} "${meeting.title}" — ${tracks.length} tracks`);
for (const t of tracks) {
  const mins = (t.samplesWritten / t.sampleRate / 60).toFixed(1);
  console.log(`  ${t.participantId}  ${mins} min  starts +${(t.chunks[0].meetingMs / 60000).toFixed(1)} min`);
}

const client = await Client.fromDiscovery(process.env.FLUXER_INSTANCE_URL);
await client.login(process.env.FLUXER_BOT_TOKEN);

try {
  const title = meeting.title || 'Voice meeting';
  const savedPath = path.join(dir, `notes-${meetingId}.json`);
  let summary;
  let transcript;
  if (postSaved) {
    ({summary, transcript} = JSON.parse(fs.readFileSync(savedPath, 'utf8')));
    console.log(`posting saved notes from ${savedPath}`);
  } else {
    const t0 = Date.now();
    const tr = await buildSpeakerTranscript(client, {guildId: meeting.guildId, tracks});
    console.log(`transcribed in ${((Date.now() - t0) / 60000).toFixed(1)} min, ${tr.text.length} chars, reason=${tr.reason}`);
    transcript = tr.text || '';
    summary = await summarizeTranscript(transcript, title);
  }
  if (dryRun) {
    fs.writeFileSync(savedPath, JSON.stringify({summary, transcript}, null, 2));
    fs.writeFileSync(path.join(dir, `transcript-${meetingId}.md`), `${summary || ''}\n\n---\n\n${transcript}`);
    console.log('dry run: wrote notes files, nothing posted');
  } else {
    const delivered = await deliverNotes(client, {
      notesChannelId: meeting.notesChannelId,
      title,
      summary,
      transcript: transcript.trim() || '_No speech detected._',
      startedAt,
      threadId: meeting.announceThreadId || null,
    });
    updateMeeting(meetingId, {
      status: 'completed',
      notesError: null,
      notesThreadId: delivered.threadId || null,
      notesReprocessedAt: Date.now(),
    });
    console.log('notes delivered', delivered);
  }
} finally {
  await client.destroy?.();
  process.exit(0);
}
