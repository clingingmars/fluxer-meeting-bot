import fs from 'node:fs';

const whisperUrl = (process.env.WHISPER_URL || 'http://whisper:8000').replace(/\/$/, '');

export async function transcribeWav(filePath) {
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
  return {text: json.text || '', segments: json.segments || []};
}
