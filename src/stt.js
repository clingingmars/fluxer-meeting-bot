import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import {randomUUID} from 'node:crypto';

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
 * POST a file as multipart/form-data, streamed from disk.
 * No client timeout: a long meeting track can take longer than fetch's 5-minute
 * header limit to transcribe, and Whisper only answers once it is done.
 */
function postMultipart(url, fields, filePath, fileName) {
  const boundary = `----fluxer-meeting-${randomUUID()}`;
  const head = Object.entries(fields)
    .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
    .join('');
  const fileHead = Buffer.from(
    `${head}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
      'Content-Type: audio/wav\r\n\r\n',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const length = fileHead.length + fs.statSync(filePath).size + tail.length;

  const target = new URL(url);
  const transport = target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(
      target,
      {
        method: 'POST',
        headers: {'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': length},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({status: res.statusCode, body: Buffer.concat(chunks).toString('utf8')}));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.write(fileHead);
    const file = fs.createReadStream(filePath);
    file.on('error', (err) => req.destroy(err));
    file.on('end', () => req.end(tail));
    file.pipe(req, {end: false});
  });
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

  // Each speaker's track spans the whole meeting, mostly silence; VAD skips it.
  const res = await postMultipart(
    `${whisperUrl}/v1/audio/transcriptions`,
    {response_format: 'verbose_json', vad_filter: 'true'},
    filePath,
    'meeting.wav',
  );
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Whisper ${res.status}: ${res.body.slice(0, 400)}`);
  }
  const json = JSON.parse(res.body);
  return {text: json.text || '', segments: json.segments || [], skipped: false};
}
