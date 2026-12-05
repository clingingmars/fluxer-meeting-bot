/** Transcribe each Fluxer account's audio and label who said what. */

import {transcribeWav} from './stt.js';
import {formatSpeakerTranscript, segmentsFromWhisper} from './speakers.js';

async function lookupSpeaker(client, guildId, participantId) {
  const id = String(participantId);
  if (!/^\d{16,22}$/.test(id)) {
    return {label: 'Unknown speaker', username: null};
  }
  try {
    const guild = guildId ? await client.guilds.fetch(guildId).catch(() => null) : null;
    if (guild?.members?.resolve) {
      const member = await guild.members.resolve(id).catch(() => null);
      if (member) {
        const username = member.user?.username || null;
        const label = member.displayName || member.nick || member.user?.globalName || username || id;
        return {label, username};
      }
    }
    const user = await client.users.fetch(id);
    return {label: user.globalName || user.username || id, username: user.username || null};
  } catch (err) {
    console.error('speaker lookup failed', id, err?.message || err);
    return {label: 'Unknown speaker', username: null};
  }
}

async function resolveSpeakerLabels(client, guildId, ids) {
  const labels = new Map();
  for (const id of ids) {
    labels.set(id, await lookupSpeaker(client, guildId, id));
  }
  return labels;
}

/**
 * Build a transcript whose lines name the Fluxer member who spoke.
 * Returns {text, skipped, reason}. Throws only when every non-empty track fails.
 */
export async function buildSpeakerTranscript(client, session) {
  const tracks = (session?.tracks || []).filter((t) => (t.samplesWritten || 0) > 0);
  if (!tracks.length) return {text: '', skipped: true, reason: 'empty_audio'};

  const turns = [];
  const failures = [];
  let anyText = false;
  let skippedShort = 0;
  for (const track of tracks) {
    try {
      const tr = await transcribeWav(track.wavPath);
      if (tr.skipped) {
        skippedShort += 1;
        continue;
      }
      let segs = segmentsFromWhisper(track.participantId, track.chunks, track.sampleRate, tr.segments);
      if (!segs.length && tr.text?.trim()) {
        const at = track.chunks?.[0]?.meetingMs || 0;
        segs = [{participantId: String(track.participantId), meetingMs: at, endMs: at, text: tr.text.trim()}];
      }
      if (segs.length) anyText = true;
      turns.push(...segs);
    } catch (err) {
      failures.push(err);
      console.error('speaker transcribe failed', track.participantId, err);
    }
  }

  if (!anyText && failures.length) throw failures[0];
  if (!anyText && skippedShort === tracks.length) return {text: '', skipped: true, reason: 'empty_audio'};
  if (!anyText) return {text: '', skipped: true, reason: 'no_speech'};

  const ids = [...new Set(turns.map((t) => t.participantId))];
  const labels = await resolveSpeakerLabels(client, session.guildId, ids);
  return {text: formatSpeakerTranscript(turns, labels), skipped: false, reason: null};
}
