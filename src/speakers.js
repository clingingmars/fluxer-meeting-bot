/** Map per-account audio back onto the meeting clock and format a labeled transcript. */

const GAP_TOLERANCE_MS = 40;
const MERGE_GAP_MS = 2000;

/**
 * Record a block of samples for one speaker.
 * Contiguous frames (about one frame apart) stay in a single chunk so Whisper
 * timestamps can be converted back to meeting time.
 */
export function noteChunk(state, {sampleCount, meetingMs, sampleRate}) {
  const chunks = state.chunks;
  const samplesWritten = state.samplesWritten;
  const last = chunks[chunks.length - 1];
  const expectedMs = last ? last.meetingMs + (last.sampleCount / sampleRate) * 1000 : null;
  const contiguous =
    last &&
    samplesWritten === last.sampleOffset + last.sampleCount &&
    expectedMs != null &&
    Math.abs(meetingMs - expectedMs) <= GAP_TOLERANCE_MS;
  if (contiguous) {
    last.sampleCount += sampleCount;
  } else {
    chunks.push({meetingMs, sampleOffset: samplesWritten, sampleCount});
  }
  return {chunks, samplesWritten: samplesWritten + sampleCount};
}

/** Meeting-clock milliseconds for a sample index inside one speaker's WAV. */
export function meetingMsAtSample(chunks, sampleIndex, sampleRate) {
  if (!chunks?.length || !sampleRate) return 0;
  let chosen = chunks[0];
  for (const chunk of chunks) {
    if (chunk.sampleOffset <= sampleIndex) chosen = chunk;
    else break;
  }
  const into = Math.min(Math.max(0, sampleIndex - chosen.sampleOffset), chosen.sampleCount);
  return chosen.meetingMs + (into / sampleRate) * 1000;
}

/** Whisper segments are timed against that speaker's audio, not the meeting. */
export function segmentsFromWhisper(participantId, chunks, sampleRate, whisperSegments) {
  const out = [];
  for (const seg of whisperSegments || []) {
    const text = String(seg.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const startSample = Math.max(0, Number(seg.start || 0) * sampleRate);
    const endSample = Math.max(startSample, Number(seg.end ?? seg.start ?? 0) * sampleRate);
    out.push({
      participantId: String(participantId),
      meetingMs: meetingMsAtSample(chunks, startSample, sampleRate),
      endMs: meetingMsAtSample(chunks, endSample, sampleRate),
      text,
    });
  }
  return out;
}

export function formatOffset(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

function displayLabel(id, labels, ids) {
  const info = labels.get(id) || {label: 'Unknown speaker', username: null};
  const name = String(info.label || 'Unknown speaker').replace(/[*_`]/g, '') || 'Unknown speaker';
  const twins = ids.filter((other) => (labels.get(other)?.label || 'Unknown speaker') === name);
  if (twins.length <= 1) return name;
  if (info.username && info.username !== name) return `${name} (${info.username})`;
  return `${name} (${String(id).slice(-4)})`;
}

/**
 * Chronological transcript. `labels` maps participant id -> {label, username}.
 */
export function formatSpeakerTranscript(turns, labels = new Map()) {
  const sorted = [...(turns || [])]
    .filter((t) => t?.text && String(t.text).trim())
    .sort((a, b) => a.meetingMs - b.meetingMs || String(a.participantId).localeCompare(String(b.participantId)));
  if (!sorted.length) return '';

  const merged = [];
  for (const turn of sorted) {
    const text = String(turn.text).replace(/\s+/g, ' ').trim();
    const prev = merged[merged.length - 1];
    const same =
      prev &&
      prev.participantId === turn.participantId &&
      turn.meetingMs - prev.endMs <= MERGE_GAP_MS;
    if (same) {
      prev.text = `${prev.text} ${text}`.replace(/\s+/g, ' ').trim();
      prev.endMs = Math.max(prev.endMs, turn.endMs ?? turn.meetingMs);
    } else {
      merged.push({
        participantId: String(turn.participantId),
        meetingMs: turn.meetingMs,
        endMs: turn.endMs ?? turn.meetingMs,
        text,
      });
    }
  }

  const seen = [];
  for (const turn of merged) {
    if (!seen.includes(turn.participantId)) seen.push(turn.participantId);
  }
  const names = seen.map((id) => displayLabel(id, labels, seen));
  const lines = merged.map((turn) => {
    const name = displayLabel(turn.participantId, labels, seen);
    return `[${formatOffset(turn.meetingMs)}] **${name}** — ${turn.text}`;
  });
  return `Speakers: ${names.join(', ')}\n\n${lines.join('\n\n')}`;
}
