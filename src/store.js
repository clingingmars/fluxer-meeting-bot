import fs from 'node:fs';
import path from 'node:path';

const dataDir = process.env.DATA_DIR || './data';

function ensure() {
  fs.mkdirSync(dataDir, {recursive: true});
}

function file(name) {
  ensure();
  return path.join(dataDir, name);
}

function readJson(name, fallback) {
  const p = file(name);
  if (!fs.existsSync(p)) return fallback;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function writeJson(name, value) {
  const p = file(name);
  fs.writeFileSync(p, JSON.stringify(value, null, 2));
}

export function listMeetings() {
  return readJson('meetings.json', []);
}

export function saveMeetings(meetings) {
  writeJson('meetings.json', meetings);
}

export function addMeeting(meeting) {
  const meetings = listMeetings();
  meetings.push(meeting);
  saveMeetings(meetings);
  return meeting;
}

export function getMeeting(id) {
  return listMeetings().find((m) => m.id === id) || null;
}

export function updateMeeting(id, patch) {
  const meetings = listMeetings();
  const i = meetings.findIndex((m) => m.id === id);
  if (i < 0) return null;
  meetings[i] = {...meetings[i], ...patch};
  saveMeetings(meetings);
  return meetings[i];
}

export function removeMeeting(id) {
  const meetings = listMeetings();
  const next = meetings.filter((m) => m.id !== id);
  if (next.length === meetings.length) return false;
  saveMeetings(next);
  return true;
}

export function writeWavPath(sessionId) {
  ensure();
  return path.join(dataDir, `recording-${sessionId}.wav`);
}

/** One WAV per Fluxer account so speech can be attributed. */
export function speakerWavPath(sessionId, participantId) {
  ensure();
  const safe = String(participantId).replace(/[^\w.-]+/g, '_').slice(0, 32) || 'unknown';
  return path.join(dataDir, `recording-${sessionId}-${safe}.wav`);
}
