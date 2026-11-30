/** Named meeting templates loaded from data/templates.json. */

import fs from 'node:fs';
import path from 'node:path';
import {extractChannelRef, parseRemindOffsets} from './mentions.js';

const dataDir = process.env.DATA_DIR || './data';

/** No built-in community-specific templates — ship examples in data/templates.example.json */
const BUILTIN = {};

function filePath() {
  return path.join(dataDir, 'templates.json');
}

function loadRaw() {
  const p = filePath();
  if (!fs.existsSync(p)) return {...BUILTIN};
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {...BUILTIN};
    return {...BUILTIN, ...parsed};
  } catch (err) {
    console.error('templates.json read failed', err);
    return {...BUILTIN};
  }
}

function normalizeKey(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/^template\s*:?\s*/i, '')
    .replace(/^#/, '')
    .replace(/\s+/g, '-');
}

/** Resolve a user-facing name/alias to the canonical template key. */
export function resolveTemplateKey(name) {
  const needle = normalizeKey(name);
  if (!needle) return null;
  const all = loadRaw();
  if (all[needle]) return needle;
  for (const [key, tpl] of Object.entries(all)) {
    const aliases = (tpl.aliases || []).map(normalizeKey);
    if (aliases.includes(needle)) return key;
    if (normalizeKey(tpl.label) === needle) return key;
  }
  return null;
}

export function getTemplate(name) {
  const key = resolveTemplateKey(name);
  if (!key) return null;
  const tpl = loadRaw()[key];
  if (!tpl) return null;
  return {key, ...tpl};
}

export function listTemplates() {
  const all = loadRaw();
  return Object.entries(all).map(([key, tpl]) => ({key, ...tpl}));
}

function applyChannelField(opts, fieldId, fieldName, raw) {
  if (raw == null || raw === '') return;
  if (opts[fieldId] || opts[fieldName]) return; // explicit option wins
  const ref = extractChannelRef(String(raw));
  if (ref.id) opts[fieldId] = ref.id;
  else if (ref.name) opts[fieldName] = ref.name;
}

/**
 * Fill missing schedule/start options from a template.
 * Explicit options always win.
 */
export function applyTemplate(opts, templateName) {
  const tpl = getTemplate(templateName);
  if (!tpl) return {opts, template: null, missing: templateName};

  const next = {...opts};

  if (!next.title && tpl.title) next.title = tpl.title;

  applyChannelField(next, 'voiceChannelId', 'voiceChannelName', tpl.voice);
  applyChannelField(next, 'notesChannelId', 'notesChannelName', tpl.notes);
  applyChannelField(next, 'announceChannelId', 'announceChannelName', tpl.reminders);

  const hasPing =
    (next.pingRoleNames && next.pingRoleNames.length) ||
    (next.pingRoleIds && next.pingRoleIds.length) ||
    (next.pingUserIds && next.pingUserIds.length);
  if (!hasPing && tpl.ping) {
    const names = String(tpl.ping)
      .split(/[,]+/)
      .map((s) => s.trim().replace(/^@/, ''))
      .filter(Boolean);
    next.pingRoleNames = [...(next.pingRoleNames || []), ...names];
  }

  if (next.remindMinutesOpt == null && tpl.alerts) {
    const parsed = parseRemindOffsets(String(tpl.alerts));
    if (parsed?.remindMinutes?.length) next.remindMinutesOpt = parsed.remindMinutes;
    if (parsed && parsed.remindAtStart !== undefined && parsed.remindAtStart !== null) {
      next.remindAtStartOpt = parsed.remindAtStart;
    }
  }

  next.templateKey = tpl.key;
  return {opts: next, template: tpl, missing: null};
}

/** One-line summary for help / templates list. */
export function formatTemplateSummary(tpl) {
  const bits = [];
  if (tpl.title) bits.push(`title:${tpl.title}`);
  if (tpl.voice) bits.push(`voice:${tpl.voice}`);
  if (tpl.notes) bits.push(`notes:${tpl.notes}`);
  if (tpl.reminders) {
    const rem = String(tpl.reminders);
    bits.push(/^\d{16,22}$/.test(rem) ? `reminders:<#${rem}>` : `reminders:${rem}`);
  }
  if (tpl.ping) bits.push(`ping:${tpl.ping}`);
  if (tpl.alerts) bits.push(`alerts:${tpl.alerts}`);
  return bits.join(' · ');
}
