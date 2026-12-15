/** Parse !event schedule/edit pipe options (includes description). */

import {extractChannelRef, parseRemindOffsets} from './mentions.js';

/**
 * Like parseScheduleOptions but adds description and treats voice as optional location.
 */
export function parseEventOptions(pieces) {
  let voiceChannelId = null;
  let voiceChannelName = null;
  let announceChannelId = null;
  let announceChannelName = null;
  let title = null;
  let description = null;
  let whenText = null;
  let remindMinutesOpt = null;
  let remindAtStartOpt = null;
  const pingRoleIds = [];
  const pingRoleNames = [];
  const pingUserIds = [];

  const addRolesFromMentions = (text) => {
    for (const m of String(text).matchAll(/<@&(\d{16,22})>/g)) {
      if (!pingRoleIds.includes(m[1])) pingRoleIds.push(m[1]);
    }
  };
  const addUsers = (text) => {
    for (const m of String(text).matchAll(/<@!?(\d{16,22})>/g)) {
      if (!pingUserIds.includes(m[1])) pingUserIds.push(m[1]);
    }
  };
  const addNames = (text) => {
    let rest = String(text)
      .replace(/^(ping|roles?|mention)\s*:?\s*/i, '')
      .replace(/<@&\d{16,22}>/g, ' ')
      .replace(/<@!?\d{16,22}>/g, ' ')
      .replace(/<#\d{16,22}>/g, ' ');
    for (const part of rest.split(/[,]+/)) {
      const token = part.trim().replace(/^@/, '');
      if (!token || /^\d{16,22}$/.test(token)) continue;
      // allow multi-word role names separated by commas
      if (!pingRoleNames.includes(token)) pingRoleNames.push(token);
    }
  };

  for (const raw of pieces) {
    const piece = raw.trim();
    if (!piece) continue;
    const lower = piece.toLowerCase();

    if (/^(title)\b/.test(lower)) {
      title = piece.replace(/^(title)\s*:?\s*/i, '').trim() || title;
      continue;
    }
    if (/^(desc|description)\b/.test(lower)) {
      description = piece.replace(/^(desc|description)\s*:?\s*/i, '').trim() || description;
      if (description) {
        description = description.replace(/^["']|["']$/g, '').trim();
      }
      continue;
    }
    if (/^(when|time)\b/.test(lower)) {
      whenText = piece.replace(/^(when|time)\s*:?\s*/i, '').trim() || whenText;
      continue;
    }
    if (/^(voice|vc)\b/.test(lower)) {
      const ref = extractChannelRef(piece);
      if (ref.id) voiceChannelId = ref.id;
      else if (ref.name) voiceChannelName = ref.name;
      continue;
    }
    if (/^(alerts?|warn|offsets?|remindat|remindtimes|times)\b/.test(lower)) {
      const body = piece.replace(/^(alerts?|warn|offsets?|remindat|remindtimes|times)\s*:?\s*/i, '');
      const parsed = parseRemindOffsets(body);
      if (parsed) {
        if (parsed.remindMinutes?.length) remindMinutesOpt = parsed.remindMinutes;
        if (parsed.remindAtStart !== undefined && parsed.remindAtStart !== null) {
          remindAtStartOpt = parsed.remindAtStart;
        }
      }
      continue;
    }
    if (/^(reminders|channel|announce|text)\b/.test(lower)) {
      const ref = extractChannelRef(piece);
      if (ref.id) announceChannelId = ref.id;
      else if (ref.name) announceChannelName = ref.name;
      continue;
    }
    if (/^(ping|roles?|mention)\b/.test(lower)) {
      addRolesFromMentions(piece);
      addUsers(piece);
      addNames(piece);
      continue;
    }

    if (/^<#\d{16,22}>$/.test(piece)) {
      const id = piece.match(/(\d{16,22})/)?.[1];
      if (id && !voiceChannelId) voiceChannelId = id;
      continue;
    }

    if (/<@&\d{16,22}>/.test(piece) || /<@!?\d{16,22}>/.test(piece)) {
      addRolesFromMentions(piece);
      addUsers(piece);
    }
  }

  return {
    title,
    description,
    whenText,
    voiceChannelId,
    voiceChannelName,
    announceChannelId,
    announceChannelName,
    remindMinutesOpt,
    remindAtStartOpt,
    pingRoleIds,
    pingRoleNames,
    pingUserIds,
  };
}

/** Pull desc:/ping: lines from forum starter for import. */
export function parseForumMeta(body) {
  const descriptionLines = [];
  let pingText = null;
  for (const line of String(body || '').split(/\r?\n/)) {
    const t = line.trim();
    if (/^(ping|roles?)\s*:/i.test(t)) {
      pingText = t;
      continue;
    }
    if (/^(desc|description)\s*:/i.test(t)) {
      descriptionLines.push(t.replace(/^(desc|description)\s*:?\s*/i, '').trim());
      continue;
    }
    descriptionLines.push(line);
  }
  const pingRoleNames = [];
  if (pingText) {
    const rest = pingText.replace(/^(ping|roles?)\s*:?\s*/i, '');
    for (const part of rest.split(/[,]+/)) {
      const n = part.trim().replace(/^@/, '');
      if (n) pingRoleNames.push(n);
    }
  }
  return {
    description: descriptionLines.join('\n').trim(),
    pingRoleNames,
  };
}
