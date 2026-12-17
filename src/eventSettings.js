/** Global + per-guild on/off for the calendar-event portion of the bot. */

import fs from 'node:fs';
import path from 'node:path';

const dataDir = process.env.DATA_DIR || './data';
const SETTINGS_FILE = 'eventSettings.json';

function ensure() {
  fs.mkdirSync(dataDir, {recursive: true});
}

function filePath() {
  ensure();
  return path.join(dataDir, SETTINGS_FILE);
}

function readSettings() {
  const p = filePath();
  if (!fs.existsSync(p)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function writeSettings(settings) {
  const p = filePath();
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, p);
}

/** Parse EVENTS_ENABLED-style values. Default true when unset/empty. */
export function parseEventsEnabledFlag(raw) {
  if (raw == null || String(raw).trim() === '') return true;
  const v = String(raw).trim().toLowerCase();
  return !['0', 'false', 'no', 'off'].includes(v);
}

export function eventsEnabledGlobally() {
  return parseEventsEnabledFlag(process.env.EVENTS_ENABLED);
}

/** Guild flag only (ignores global). Missing guild → enabled. */
export function guildEventsEnabledInStore(guildId) {
  if (!guildId) return true;
  const settings = readSettings();
  const row = settings[String(guildId)];
  if (!row || typeof row !== 'object') return true;
  if (row.enabled === false) return false;
  return true;
}

/** Global off wins; otherwise per-guild store (default on). */
export function eventsEnabledForGuild(guildId) {
  if (!eventsEnabledGlobally()) return false;
  return guildEventsEnabledInStore(guildId);
}

export function setGuildEventsEnabled(guildId, enabled) {
  if (!guildId) throw new Error('guildId required');
  const settings = readSettings();
  settings[String(guildId)] = {
    ...(settings[String(guildId)] || {}),
    enabled: !!enabled,
    updatedAt: Date.now(),
  };
  writeSettings(settings);
  return settings[String(guildId)];
}

export function eventStatusSummary(guildId) {
  const globalOn = eventsEnabledGlobally();
  const guildOn = guildEventsEnabledInStore(guildId);
  const effective = eventsEnabledForGuild(guildId);
  return {globalOn, guildOn, effective};
}
