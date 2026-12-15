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
  writeJsonAtomic(file(name), value);
}

function writeJsonAtomic(p, value) {
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, p);
}

export function listEvents() {
  return readJson('events.json', []);
}

export function saveEvents(events) {
  writeJson('events.json', events);
}

export function addEvent(event) {
  const events = listEvents();
  events.push(event);
  saveEvents(events);
  return event;
}

export function getEvent(id) {
  return listEvents().find((e) => e.id === id) || null;
}

export function findEventByThread(threadId) {
  if (!threadId) return null;
  return listEvents().find((e) => String(e.sourceThreadId) === String(threadId)) || null;
}

export function updateEvent(id, patch) {
  const events = listEvents();
  const i = events.findIndex((e) => e.id === id);
  if (i < 0) return null;
  events[i] = {...events[i], ...patch};
  saveEvents(events);
  return events[i];
}

export function removeEvent(id) {
  const events = listEvents();
  const next = events.filter((e) => e.id !== id);
  if (next.length === events.length) return false;
  saveEvents(next);
  return true;
}
