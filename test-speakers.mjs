import {
  noteChunk,
  meetingMsAtSample,
  segmentsFromWhisper,
  formatSpeakerTranscript,
  formatOffset,
} from './src/speakers.js';

const rate = 48000;
let state = {chunks: [], samplesWritten: 0};
state = noteChunk(state, {sampleCount: 480, meetingMs: 1000, sampleRate: rate});
state = noteChunk(state, {sampleCount: 480, meetingMs: 1010, sampleRate: rate});
state = noteChunk(state, {sampleCount: 480, meetingMs: 5000, sampleRate: rate});

if (state.chunks.length !== 2) throw new Error(`expected 2 chunks, got ${state.chunks.length}`);
if (state.chunks[0].sampleCount !== 960) throw new Error('contiguous frames did not merge');
if (state.chunks[1].meetingMs !== 5000) throw new Error('second chunk lost its meeting time');

const chunks = [
  {meetingMs: 1000, sampleOffset: 0, sampleCount: 48000},
  {meetingMs: 5000, sampleOffset: 48000, sampleCount: 48000},
];
const at = meetingMsAtSample(chunks, 72000, rate);
if (Math.round(at) !== 5500) throw new Error(`expected 5500ms, got ${at}`);

const turns = segmentsFromWhisper('111111111111111111', chunks, rate, [
  {start: 0.5, end: 1, text: ' Hello '},
  {start: 1.5, end: 2, text: 'again'},
]);
if (Math.round(turns[0].meetingMs) !== 1500) throw new Error(`first line at ${turns[0].meetingMs}`);
if (Math.round(turns[1].meetingMs) !== 5500) throw new Error(`second line at ${turns[1].meetingMs}`);

const labels = new Map([
  ['111111111111111111', {label: 'Alice', username: 'alice'}],
  ['222222222222222222', {label: 'Bob', username: 'bob'}],
  ['333333333333333333', {label: 'Alice', username: 'alice2'}],
]);
const text = formatSpeakerTranscript([
  {participantId: '222222222222222222', meetingMs: 8000, endMs: 9000, text: 'I agree.'},
  {participantId: '111111111111111111', meetingMs: 1500, endMs: 2000, text: 'Hello'},
  {participantId: '111111111111111111', meetingMs: 2500, endMs: 3200, text: 'everyone.'},
  {participantId: '333333333333333333', meetingMs: 12000, endMs: 13000, text: 'Same here.'},
], labels);

if (!text.startsWith('Speakers: Alice (alice), Bob, Alice (alice2)')) {
  throw new Error(`speaker list wrong:\n${text}`);
}
if (!text.includes('[0:01] **Alice (alice)** — Hello everyone.')) {
  throw new Error(`merged line missing:\n${text}`);
}
if (!text.includes('[0:08] **Bob** — I agree.')) throw new Error(`bob missing:\n${text}`);
if (!text.includes('[0:12] **Alice (alice2)** — Same here.')) throw new Error(`second alice missing:\n${text}`);
if (formatOffset(3661000) !== '1:01:01') throw new Error('hour format');

console.log('speaker tests ok');
