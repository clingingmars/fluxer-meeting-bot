import fs from 'node:fs';

const whisperUrl = (process.env.WHISPER_URL || 'http://whisper:8000').replace(/\/$/, '');

/** Minimum PCM bytes (~0.25s of 48kHz mono 16-bit) before calling Whisper. */
const MIN_AUDIO_BYTES = 24_000;

function wavDataBytes(filePath) {
  try {
    const st = fs.statSync(filePath);
    // 44-byte header with no PCM, or streaming header left unpatched
    if (st.size <= 44) return 0;
    return Math.max(0, st.size - 44);
  } catch {
    return 0;
  }
}

/**
 * Transcribe a WAV. Empty/near-empty files skip Whisper (which 500s on 0s audio)
 * and return an empty transcript so notes can still be delivered.
 */
export async function transcribeWav(filePath) {
  const dataBytes = wavDataBytes(filePath);
  if (dataBytes < MIN_AUDIO_BYTES) {
    console.warn('transcribeWav: skipping Whisper — little/no audio', filePath, `dataBytes=${dataBytes}`);
    return {text: '', segments: [], skipped: true, reason: 'empty_audio'};
  }

  const buf = fs.readFileSync(filePath);
  const form = new FormData();
  form.append('file', new Blob([buf], {type: 'audio/wav'}), 'meeting.wav');
  form.append('response_format', 'verbose_json');
  const res = await fetch(`${whisperUrl}/v1/audio/transcriptions`, {method: 'POST', body: form});
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Whisper ${res.status}: ${text.slice(0, 400)}`);
  }
  const json = await res.json();
  return {text: json.text || '', segments: json.segments || [], skipped: false};
}
