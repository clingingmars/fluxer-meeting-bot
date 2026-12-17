/** Build mention text and extract schedule / start options. */

function wantsEveryone(meeting) {
  if (meeting.pingEveryone) return true;
  const everyoneId = meeting.guildId ? String(meeting.guildId) : null;
  if (everyoneId && (meeting.pingRoleIds || []).some((id) => String(id) === everyoneId)) return true;
  return (meeting.pingLabels || []).some((n) => {
    const s = String(n || '').trim().toLowerCase().replace(/^@+/, '');
    return s === 'everyone';
  });
}

function wantsHere(meeting) {
  if (meeting.pingHere) return true;
  return (meeting.pingLabels || []).some((n) => {
    const s = String(n || '').trim().toLowerCase().replace(/^@+/, '');
    return s === 'here';
  });
}

/** Mentions that actually notify (for reminders / schedule announcements). */
export function formatPings(meeting) {
  const parts = [];
  // Always emit a single @everyone / @here — never @@everyone and never <@&guildId>
  if (wantsEveryone(meeting)) parts.push('@everyone');
  if (wantsHere(meeting)) parts.push('@here');

  const everyoneId = meeting.guildId ? String(meeting.guildId) : null;
  for (const id of meeting.pingRoleIds || []) {
    if (everyoneId && String(id) === everyoneId) continue;
    parts.push(`<@&${id}>`);
  }
  for (const id of meeting.pingUserIds || []) {
    parts.push(`<@${id}>`);
  }
  // Only fall back to creator ping when nothing else was requested
  if (!parts.length && meeting.mention) parts.push(meeting.mention);
  else if (!parts.length && meeting.createdBy) parts.push(`<@${meeting.createdBy}>`);
  return parts.join(' ');
}

/** Plain-text ping summary for bot replies — never notifies. */
export function formatPingLabelsSafe(meetingOrLabels) {
  const labels = Array.isArray(meetingOrLabels)
    ? meetingOrLabels
    : (meetingOrLabels?.pingLabels || []);
  const meeting = Array.isArray(meetingOrLabels) ? null : meetingOrLabels;
  const out = [];
  if (meeting?.pingEveryone) out.push('everyone');
  if (meeting?.pingHere) out.push('here');
  for (const raw of labels) {
    const n = String(raw || '').replace(/^@/, '').trim();
    if (!n) continue;
    if (['everyone', 'here'].includes(n.toLowerCase())) continue; // already covered by flags
    out.push(n);
  }
  return out.map((n) => `**${n}**`).join(', ');
}

export const NO_PING_MENTIONS = Object.freeze({
  parse: [],
  roles: [],
  users: [],
  repliedUser: false,
});

/** Reply to the creator's message and notify them (Fluxer replied-user ping). */
export const REPLY_NOTIFY_MENTIONS = Object.freeze({
  parse: [],
  roles: [],
  users: [],
  repliedUser: true,
});

export function announceChannelId(meeting) {
  return meeting.announceChannelId || meeting.channelId;
}

function firstChannel(text) {
  const m = String(text).match(/<#(\d{16,22})>/) || String(text).match(/(?<![\w-])(\d{16,22})(?![\w-])/);
  return m ? m[1] : null;
}

/** Snowflake mention/id, or a #channel-name / channel-name for later resolution. */
export function extractChannelRef(text) {
  const id = firstChannel(text);
  if (id) return {id, name: null};
  let rest = String(text)
    .replace(/^(voice|vc|notes|note|docs?|minutes|reminders?|channel|announce|text)\s*:?\s*/i, '')
    .trim();
  rest = rest.replace(/^<#(\d{16,22})>$/, '$1');
  if (/^\d{16,22}$/.test(rest)) return {id: rest, name: null};
  rest = rest.replace(/^#/, '').trim();
  // reject leftover option junk
  if (!rest || /<@/.test(rest)) return {id: null, name: null};
  // Keep full name so "Staff Meeting" resolves; strip wrapping quotes
  const name = rest.replace(/^["']|["']$/g, '').trim() || null;
  return {id: null, name};
}

/**
 * Resolve channel ids and names (e.g. #meeting-notes) against a guild.
 */
export async function resolveChannelRef(guild, ref) {
  if (!ref) return null;
  if (ref.id) return String(ref.id);
  if (!ref.name || !guild) return null;
  const needle = String(ref.name).toLowerCase();
  let channels = [];
  try {
    if (guild.channels?.fetch) {
      const fetched = await guild.channels.fetch().catch(() => null);
      if (fetched?.values) channels = [...fetched.values()];
      else if (Array.isArray(fetched)) channels = fetched;
    }
    if (!channels.length && guild.channels?.cache?.values) {
      channels = [...guild.channels.cache.values()];
    }
  } catch (err) {
    console.error('channel fetch failed', err);
  }
  // Also try REST list if available
  if (!channels.length && guild.client?.rest) {
    try {
      const {Routes} = await import('@fluxerjs/core');
      const data = await guild.client.rest.get(Routes.guildChannels(guild.id));
      if (Array.isArray(data)) channels = data.map((c) => ({id: c.id, name: c.name, type: c.type}));
    } catch (err) {
      console.error('guildChannels rest failed', err);
    }
  }
  const exact = channels.find((c) => (c.name || '').toLowerCase() === needle);
  if (exact) return String(exact.id);
  const starts = channels.filter((c) => (c.name || '').toLowerCase().startsWith(needle));
  if (starts.length === 1) return String(starts[0].id);
  const includes = channels.filter((c) => (c.name || '').toLowerCase().includes(needle));
  if (includes.length === 1) return String(includes[0].id);
  return null;
}

/**
 * Resolve role mentions and plain names (e.g. Staff, Admin) to IDs.
 * Plain names avoid pinging while typing the schedule command.
 */
export async function resolvePingRoles(guild, {pingRoleIds = [], pingRoleNames = [], pingUserIds = []} = {}) {
  const roles = await guild.fetchRoles();
  const byId = new Map(roles.map((r) => [String(r.id), r]));
  const resolved = [];
  const labels = [];
  const missing = [];
  let pingEveryone = false;
  let pingHere = false;

  const addRole = (role) => {
    const id = String(role.id);
    // Everyone role (id === guild.id) must be a flag, not a role mention
    if (id === String(guild.id) || String(role.name || '').toLowerCase() === '@everyone') {
      pingEveryone = true;
      if (!labels.includes('everyone')) labels.push('everyone');
      return;
    }
    if (resolved.includes(id)) return;
    resolved.push(id);
    // Strip leading @ from labels so UI/replies never become @@name
    const label = String(role.name || id).replace(/^@+/, '');
    labels.push(label);
  };

  for (const id of pingRoleIds) {
    if (String(id) === String(guild.id)) {
      pingEveryone = true;
      if (!labels.includes('everyone')) labels.push('everyone');
      continue;
    }
    const role = byId.get(String(id));
    if (role) addRole(role);
    else missing.push(id);
  }

  for (const rawName of pingRoleNames) {
    const needle = String(rawName).trim().toLowerCase().replace(/^@/, '');
    if (!needle) continue;
    // @everyone / @here — store as flags (do not rely on role mention tokens in replies)
    if (needle === 'everyone') {
      pingEveryone = true;
      if (!labels.includes('everyone')) labels.push('everyone');
      continue;
    }
    if (needle === 'here') {
      pingHere = true;
      if (!labels.includes('here')) labels.push('here');
      continue;
    }
    let role = roles.find((r) => r.name?.toLowerCase() === needle || r.name?.toLowerCase() === `@${needle}`);
    if (!role) {
      role = roles.find((r) => {
        const n = r.name?.toLowerCase() || '';
        return n === `${needle}s` || `${n}s` === needle;
      });
    }
    if (!role) {
      const starts = roles.filter((r) => (r.name?.toLowerCase() || '').startsWith(needle));
      if (starts.length === 1) role = starts[0];
    }
    if (!role) {
      const includes = roles.filter((r) => (r.name?.toLowerCase() || '').includes(needle));
      if (includes.length === 1) role = includes[0];
    }
    if (role) addRole(role);
    else missing.push(rawName);
  }

  return {pingRoleIds: resolved, pingUserIds: [...pingUserIds], pingLabels: labels, pingEveryone, pingHere, missing};
}


/** Parse alert offsets like: 1h,15m,5 | 60,15 | 2h 30m start | nostart */
export function parseRemindOffsets(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let remindAtStart = null; // null = unspecified
  const cleaned = raw
    .replace(/\bnostart\b/gi, () => { remindAtStart = false; return ' '; })
    .replace(/\b(at\s*)?start\b/gi, () => { if (remindAtStart === null) remindAtStart = true; return ' '; })
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const minutes = [];
  for (const tok of cleaned.split(' ').filter(Boolean)) {
    const m = tok.match(/^(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)?$/i);
    if (!m) continue;
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n <= 0) continue;
    const u = (m[2] || 'm').toLowerCase();
    let mins = n;
    if (u.startsWith('h')) mins = n * 60;
    else if (u.startsWith('d')) mins = n * 24 * 60;
    if (!minutes.includes(mins)) minutes.push(mins);
  }
  minutes.sort((a, b) => b - a);
  if (!minutes.length && remindAtStart === null) return null;
  return {
    remindMinutes: minutes,
    remindAtStart: remindAtStart === null ? true : remindAtStart,
  };
}

/**
 * Parse optional schedule segments after title.
 * Options: voice:#vc, reminders:#text, notes:#text|forum, ping:Staff (name or @Role)
 */
export function parseScheduleOptions(pieces) {
  let voiceChannelId = null;
  let voiceChannelName = null;
  let announceChannelId = null;
  let announceChannelName = null;
  let notesChannelId = null;
  let notesChannelName = null;
  let title = null;
  let whenText = null;
  let templateName = null;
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
    // Strip mentions and keyword, then split remaining tokens/commas into role names
    let rest = String(text)
      .replace(/^(ping|roles?|mention)\s*:?\s*/i, '')
      .replace(/<@&\d{16,22}>/g, ' ')
      .replace(/<@!?\d{16,22}>/g, ' ')
      .replace(/<#\d{16,22}>/g, ' ');
    for (const part of rest.split(/[,]+|\s{2,}/)) {
      const token = part.trim();
      if (!token) continue;
      // single words or multi-word role names separated by commas
      for (const name of token.split(/\s+/)) {
        const n = name.trim().replace(/^@/, '');
        if (!n || /^\d{16,22}$/.test(n)) continue;
        if (!pingRoleNames.includes(n)) pingRoleNames.push(n);
      }
    }
  };

  for (const raw of pieces) {
    const piece = raw.trim();
    if (!piece) continue;
    const lower = piece.toLowerCase();

    if (/^(template|tpl)\b/.test(lower)) {
      templateName = piece.replace(/^(template|tpl)\s*:?\s*/i, '').trim() || templateName;
      continue;
    }
    if (/^(title)\b/.test(lower)) {
      title = piece.replace(/^(title)\s*:?\s*/i, "").trim() || title;
      continue;
    }
    if (/^(when|time)\b/.test(lower)) {
      whenText = piece.replace(/^(when|time)\s*:?\s*/i, "").trim() || whenText;
      continue;
    }
    if (/^(voice|vc)\b/.test(lower)) {
      const ref = extractChannelRef(piece);
      if (ref.id) voiceChannelId = ref.id;
      else if (ref.name) voiceChannelName = ref.name;
      continue;
    }
    if (/^(notes|note|docs?|minutes)\b/.test(lower)) {
      const ref = extractChannelRef(piece);
      if (ref.id) notesChannelId = ref.id;
      else if (ref.name) notesChannelName = ref.name;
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
    // Channel for announcements/reminders — require full "reminders" (not "remind")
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
      const id = firstChannel(piece);
      if (id && !voiceChannelId) voiceChannelId = id;
      continue;
    }

    if (/<@&\d{16,22}>/.test(piece) || /<@!?\d{16,22}>/.test(piece)) {
      addRolesFromMentions(piece);
      addUsers(piece);
    }
  }

  return {title, whenText, templateName, voiceChannelId, voiceChannelName, announceChannelId, announceChannelName, notesChannelId, notesChannelName, remindMinutesOpt, remindAtStartOpt, pingRoleIds, pingRoleNames, pingUserIds};
}

/** Parse `!meeting start` args for voice + notes targets. */
export function parseStartOptions(args) {
  let voiceChannelId = null;
  let notesChannelId = null;
  let title = null;
  let templateName = null;
  const leftover = [];

  for (const raw of args) {
    const a = String(raw).trim();
    if (!a) continue;
    const lower = a.toLowerCase();
    if (/^(notes|note|docs?|minutes)[:\s]/.test(lower) || lower.startsWith('notes:') || lower.startsWith('note:')) {
      notesChannelId = firstChannel(a) || notesChannelId;
      continue;
    }
    if (/^(voice|vc)[:\s]/.test(lower) || lower.startsWith('voice:') || lower.startsWith('vc:')) {
      voiceChannelId = firstChannel(a) || voiceChannelId;
      continue;
    }
    if (/^(template|tpl)[:\s]/.test(lower) || lower.startsWith('template:') || lower.startsWith('tpl:')) {
      templateName = a.replace(/^(template|tpl)[:\s]+/i, '').trim() || templateName;
      continue;
    }
    if (/^(title)[:\s]/.test(lower) || lower.startsWith('title:')) {
      title = a.replace(/^title[:\s]+/i, '').trim() || title;
      continue;
    }
    if (/^<#\d{16,22}>$/.test(a) || /^\d{16,22}$/.test(a)) {
      if (!voiceChannelId) voiceChannelId = firstChannel(a);
      else leftover.push(a);
      continue;
    }
    leftover.push(a);
  }

  return {voiceChannelId, notesChannelId, title, templateName, leftover};
}


/** Human-readable meeting routing options for status/list. */
export function formatMeetingOptions(meeting, {multiline = false} = {}) {
  const bits = [];
  const reminders = meeting.announceChannelId || meeting.channelId;
  if (reminders) bits.push(`reminders: <#${reminders}>`);
  if (meeting.notesChannelId) bits.push(`notes: <#${meeting.notesChannelId}>`);
  else bits.push('notes: _(channel used at start/stop)_');
  if (meeting.voiceChannelId) bits.push(`voice: <#${meeting.voiceChannelId}>`);
  const safe = formatPingLabelsSafe(meeting);
  if (safe) bits.push(`ping: ${safe}`);
  else if ((meeting.pingRoleIds || []).length) {
    bits.push(`ping: ${(meeting.pingRoleIds || []).map((id) => `\`${id}\``).join(', ')}`);
  }
  const mins = meeting.remindMinutes;
  if (Array.isArray(mins) && mins.length) {
    const labels = [...mins].sort((a, b) => b - a).map((n) => {
      if (n % (24 * 60) === 0) return `${n / (24 * 60)}d`;
      if (n % 60 === 0) return `${n / 60}h`;
      return `${n}m`;
    });
    const start = meeting.remindAtStart === false ? '' : ' + start';
    bits.push(`alerts: ${labels.join(', ')}${start}`);
  } else if (meeting.remindAtStart !== false) {
    bits.push('alerts: start only');
  }
  if (!bits.length) return '';
  if (multiline) return bits.map((b) => `  · ${b}`).join('\n');
  return bits.join(' · ');
}
