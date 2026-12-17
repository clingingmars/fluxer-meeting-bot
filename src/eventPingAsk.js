/** Pending role-ping (and optional when) prompt before the RSVP announce is posted. */

import {getEvent, listEvents, updateEvent} from './eventStore.js';
import {parseEventOptions} from './eventOptions.js';
import {
  formatPingLabelsSafe,
  NO_PING_MENTIONS,
  resolvePingRoles,
} from './mentions.js';
import {extractWhenFromText} from './extractWhen.js';
import {applyTimeToDateMs, formatWhen, parseTimeFragment, parseWhen} from './time.js';
import {finalizeEventAnnounce} from './eventScheduler.js';
import {calendarUrlForDisplay, gatherConfigured, syncEventToGather} from './gather.js';

export const PING_ASK_MS = 30 * 60_000;

export function hasSuggestedPing(event) {
  return Boolean(
    (event.pingRoleIds && event.pingRoleIds.length) ||
      event.pingEveryone ||
      event.pingHere ||
      (event.pingUserIds && event.pingUserIds.length),
  );
}

export function needsWhen(event) {
  return Boolean(event?.awaitingWhen) || !event?.startAt;
}

export function buildPingAskContent(event) {
  const suggested = formatPingLabelsSafe(event);
  const pingTail = suggested
    ? `and either \`yes\` to keep ping **${suggested}**, a role name/@mention, or \`none\` / \`skip\`.`
    : `and optionally a role to ping (role name/@mention), or \`none\` / \`skip\`.`;

  if (needsWhen(event)) {
    return (
      `Event \`#${event.id}\`${event.title ? ` **${event.title}**` : ''} is ready. ` +
      `I could not find a clear **date/time**. **Reply to this message** with when it starts ` +
      `(e.g. \`Saturday 8pm\` or \`December 20 7 PM\`) ${pingTail} _(30 min)_`
    );
  }

  if (event.timeUncertain) {
    return (
      `Event \`#${event.id}\`${event.title ? ` **${event.title}**` : ''} is ready. ` +
      `I read the date as **${formatWhen(event.startAt)}** but I’m unsure of the clock time ` +
      `(noon was assumed). **Reply to this message** with the correct time ` +
      `(e.g. \`8pm\` or \`Saturday 8pm\`) ${pingTail} _(30 min)_`
    );
  }

  if (suggested) {
    return (
      `Event \`#${event.id}\` **${event.title}** is ready. Before I post the RSVP announcement: ` +
      `you suggested ping **${suggested}**. **Reply to this message** with \`yes\` to keep it, a role name/@mention to change it, ` +
      `or \`none\` / \`skip\` for no role ping. _(30 min)_`
    );
  }
  return (
    `Event \`#${event.id}\` **${event.title}** is ready. Before I post the RSVP announcement: ` +
    `ping a role? **Reply to this message** with a role name/@mention, or \`none\` / \`skip\`. _(30 min)_`
  );
}

function referencedAskMessageId(message) {
  const ref =
    message?.messageReference?.messageId ||
    message?.messageReference?.message_id ||
    message?.referencedMessage?.id ||
    null;
  return ref ? String(ref) : null;
}

export function findPendingPingEvent(message) {
  if (!message?.author?.id || !message.channelId) return null;
  const askId = referencedAskMessageId(message);
  // Only accept Fluxer replies to the bot's ask message (not casual channel chat).
  if (!askId) return null;
  const authorId = String(message.author.id);
  const channelId = String(message.channelId);
  return (
    listEvents().find(
      (e) =>
        e.status === 'pending_announce' &&
        String(e.awaitingPingFrom || '') === authorId &&
        String(e.awaitingPingChannelId || e.channelId || '') === channelId &&
        String(e.awaitingPingAskMessageId || '') === askId,
    ) || null
  );
}

function clearPings() {
  return {
    pingRoleIds: [],
    pingLabels: [],
    pingEveryone: false,
    pingHere: false,
    pingUserIds: [],
  };
}

const PING_ONLY_RE = /^(none|skip|no|yes|y|ok|keep)$/i;

/** Prefer custom alerts stored on the event; otherwise env defaults (re-filtered for startAt). */
export function remindMinutesForAsk(event, startAt) {
  const raw = Array.isArray(event?.remindMinutesOpt) && event.remindMinutesOpt.length
    ? event.remindMinutesOpt
    : (process.env.DEFAULT_REMIND_MINUTES || '10080,1440,720,60,15')
        .split(',')
        .map(Number)
        .filter(Boolean);
  return raw.filter((mins) => Number.isFinite(mins) && mins > 0 && startAt - mins * 60_000 > Date.now());
}

function hasExplicitClock(text) {
  const s = String(text || '');
  return (
    /\b\d{1,2}\s*(am|pm)\b/i.test(s) ||
    /\b\d{1,2}:\d{2}\b/.test(s) ||
    /\b(noon|midnight)\b/i.test(s) ||
    /\b\d{1,2}\s*-?ish\b/i.test(s)
  );
}

function isFutureStart(ms) {
  return ms != null && ms > Date.now() - 60_000;
}

/** Drop clock/date tokens so leftover can be tried as a role name. */
export function stripWhenTokens(text) {
  return String(text || '')
    .replace(
      /\b(?:tonight|today|tomorrow|this\s+\w+|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:\s+\d{4})?|(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*|\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?)\b/gi,
      ' ',
    )
    .replace(/\b(?:at|around|starting)\b/gi, ' ')
    .replace(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}\b/g, ' ')
    .replace(/\bping\s*:/gi, ' ')
    .replace(/\b(none|skip|yes|y|ok|keep|no)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scrubPingTokens(text) {
  return String(text || '')
    .replace(/\b(none|skip|yes|y|ok|keep|no)\b/gi, ' ')
    .replace(/\bping\s*:/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Try parseWhen / extractWhen, including trimming trailing role-like tokens.
 * Prefers hits that include an explicit clock over date-only noon.
 * @returns {number|null}
 */
function tryParseWhenCandidate(text, baseMs) {
  const cleaned = scrubPingTokens(text);
  if (!cleaned || PING_ONLY_RE.test(cleaned)) return null;

  const candidates = [cleaned];
  // "Saturday 8pm Raiders" → also try dropping trailing words until it parses.
  const words = cleaned.split(/\s+/);
  for (let n = words.length - 1; n >= 1; n--) {
    candidates.push(words.slice(0, n).join(' '));
  }

  let bestDateOnly = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const extracted = extractWhenFromText(candidate, '', {baseMs});
    if (extracted?.ms && isFutureStart(extracted.ms)) {
      if (!extracted.uncertain && hasExplicitClock(candidate)) return extracted.ms;
      if (!extracted.uncertain) return extracted.ms;
      if (bestDateOnly == null) bestDateOnly = extracted.ms;
      continue;
    }
    const ms = parseWhen(candidate.split(/\s+/), {baseMs});
    if (!isFutureStart(ms)) continue;
    if (hasExplicitClock(candidate)) return ms;
    if (bestDateOnly == null) bestDateOnly = ms;
  }
  return bestDateOnly;
}

/**
 * Parse a when from free text (full reply; role/ping tokens tolerated).
 * @returns {number|null}
 */
export function parseWhenFromAskReply(text, {baseMs, preferDateMs} = {}) {
  const raw = String(text || '').trim();
  if (!raw || PING_ONLY_RE.test(raw)) return null;
  const nowBase = baseMs != null ? baseMs : Date.now();

  // Bare / leading clock on an uncertain date — pin to that wall day (not noon-as-base).
  if (preferDateMs) {
    const scrubbed = scrubPingTokens(raw);
    // Whole reply is (optional ping tokens +) a clock: "8pm", "8pm none", "10am Raiders"
    const clockCandidate = scrubbed;
    if (clockCandidate && parseTimeFragment(clockCandidate)) {
      const ms = applyTimeToDateMs(preferDateMs, clockCandidate, {baseMs: preferDateMs});
      if (isFutureStart(ms)) return ms;
    }
    // Leading clock + role: take first time-looking token(s)
    const m = scrubbed.match(
      /^((?:at\s+|around\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?|(?:noon|midnight)|\d{1,2}\s*-?ish)\b/i,
    );
    if (m) {
      const ms = applyTimeToDateMs(preferDateMs, m[1], {baseMs: preferDateMs});
      if (isFutureStart(ms)) return ms;
    }
  }

  // Prefer the full reply (minus ping tokens) before comma/newline fragments.
  const full = tryParseWhenCandidate(raw, nowBase);
  if (full != null) return full;

  // Only fall back to fragments if the full reply failed — prefer clock-bearing fragments.
  const fragments = raw
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => s !== raw);
  let bestDateOnly = null;
  for (const frag of fragments) {
    const ms = tryParseWhenCandidate(frag, nowBase);
    if (ms == null) continue;
    if (hasExplicitClock(frag)) return ms;
    if (bestDateOnly == null) bestDateOnly = ms;
  }
  return bestDateOnly;
}

async function resolvePingFromText(guild, text) {
  if (!guild) return {ok: false, error: 'Could not load this community to resolve roles.'};
  const piece = /^ping\s*:/i.test(text) ? text : `ping:${text}`;
  const opts = parseEventOptions([piece]);
  const resolved = await resolvePingRoles(guild, opts);
  const found =
    resolved.pingRoleIds.length ||
    resolved.pingEveryone ||
    resolved.pingHere ||
    (resolved.pingUserIds || []).length;
  if (
    !found &&
    resolved.missing.length
  ) {
    return {
      ok: false,
      error: `Could not find role(s): ${resolved.missing.map((n) => `**${n}**`).join(', ')}. Try again or reply \`none\`.`,
    };
  }
  return {
    ok: true,
    patch: {
      pingRoleIds: resolved.pingRoleIds,
      pingLabels: resolved.pingLabels,
      pingEveryone: !!resolved.pingEveryone,
      pingHere: !!resolved.pingHere,
      pingUserIds: resolved.pingUserIds || [],
    },
    label: formatPingLabelsSafe(resolved) || (found ? 'roles' : 'none'),
    found: Boolean(found),
  };
}

/**
 * Parse a creator reply for when and/or ping.
 * @returns {{ok: true, patch: object, pingLabel: string, whenLabel?: string|null}|{ok: false, error: string}}
 */
export async function resolvePingAskReply(guild, event, text) {
  const raw = String(text || '').trim();
  if (!raw) return {ok: false, error: 'Empty reply.'};

  const lower = raw.toLowerCase();
  const mustResolveWhen = needsWhen(event);
  const uncertain = Boolean(event.timeUncertain);
  const patch = {};
  let whenLabel = null;
  let pingLabel = null;

  // --- when ---
  // Use "now" so relative replies (tomorrow) match the reply day, not create day.
  const whenMs = parseWhenFromAskReply(raw, {
    baseMs: Date.now(),
    preferDateMs: uncertain && event.startAt ? event.startAt : null,
  });

  if (whenMs != null) {
    patch.startAt = whenMs;
    patch.awaitingWhen = false;
    patch.timeUncertain = false;
    patch.remindMinutes = remindMinutesForAsk(event, whenMs);
    patch.sentReminders = {};
    patch.sentStart = null;
    whenLabel = formatWhen(whenMs);
  } else if (mustResolveWhen) {
    return {
      ok: false,
      error:
        'Please include a date/time (e.g. `Saturday 8pm` or `December 20 7 PM`), ' +
        'and optionally a role ping or `none`.',
    };
  } else if (uncertain) {
    // Accept assumed noon unless they tried to give a when that failed to parse.
    const leftover = stripWhenTokens(raw);
    const triedWhen = !PING_ONLY_RE.test(lower) && !leftover && scrubPingTokens(raw);
    if (triedWhen) {
      return {
        ok: false,
        error: `Please confirm the time for **${formatWhen(event.startAt)}** (e.g. \`8pm\`), and optionally a role ping or \`none\`.`,
      };
    }
    patch.timeUncertain = false;
  }

  // --- ping ---
  if (['none', 'skip', 'no'].includes(lower) || (whenMs != null && /\b(none|skip)\b/i.test(raw))) {
    Object.assign(patch, clearPings());
    pingLabel = 'none';
  } else if (['yes', 'y', 'ok', 'keep'].includes(lower)) {
    if (hasSuggestedPing(event)) {
      pingLabel = formatPingLabelsSafe(event) || 'suggested';
    } else if (whenMs != null || uncertain) {
      pingLabel = 'none';
    } else {
      return {ok: false, error: 'No suggested ping to keep — name a role, or reply `none`.'};
    }
  } else {
    const forPing = stripWhenTokens(raw) || (!whenMs && !mustResolveWhen && !uncertain ? raw : '');
    if (forPing) {
      const resolved = await resolvePingFromText(guild, forPing);
      if (!resolved.ok) {
        // When was given but role missing — keep the when, drop the bad role token.
        if (whenMs != null) {
          pingLabel = hasSuggestedPing(event) ? formatPingLabelsSafe(event) || 'suggested' : 'none';
        } else {
          return resolved;
        }
      } else if (resolved.found) {
        Object.assign(patch, resolved.patch);
        pingLabel = resolved.label;
      } else if (!whenMs && !uncertain) {
        return {
          ok: false,
          error: 'Could not resolve a role ping. Try a role name/@mention, or reply `none`.',
        };
      }
    } else if (!whenMs && !uncertain) {
      return {ok: false, error: 'Reply with a role name/@mention, `yes`, or `none`.'};
    }
  }

  const finalPingLabel =
    pingLabel ||
    (hasSuggestedPing({...event, ...patch})
      ? formatPingLabelsSafe({...event, ...patch})
      : 'none');

  return {ok: true, patch, pingLabel: finalPingLabel, whenLabel};
}

async function maybeSyncGather(event) {
  if (!gatherConfigured() || !event?.startAt || !event?.title) return event;
  try {
    const sync = await syncEventToGather(event);
    if (sync.ok) {
      return (
        updateEvent(event.id, {gatherEventId: sync.gatherEventId, gatherUrl: sync.gatherUrl}) || {
          ...event,
          gatherEventId: sync.gatherEventId,
          gatherUrl: sync.gatherUrl,
        }
      );
    }
  } catch (err) {
    console.error('gather sync after when ask failed', event.id, err);
  }
  return event;
}

export async function handlePendingPingReply(client, message) {
  const event = findPendingPingEvent(message);
  if (!event) return false;

  // Let real bot commands through (e.g. !event cancel) instead of treating them as role names.
  const prefix = process.env.BOT_PREFIX || '!';
  if (String(message.content || '').trimStart().startsWith(prefix)) return false;

  const guild = message.guildId
    ? await client.guilds.fetch(message.guildId).catch(() => null)
    : event.guildId
      ? await client.guilds.fetch(event.guildId).catch(() => null)
      : null;

  const parsed = await resolvePingAskReply(guild, event, message.content);
  if (!parsed.ok) {
    await message.reply({content: parsed.error, allowedMentions: NO_PING_MENTIONS});
    return true;
  }

  let fresh = getEvent(event.id) || event;
  if (parsed.patch && Object.keys(parsed.patch).length) {
    fresh = updateEvent(event.id, {...parsed.patch, updatedAt: Date.now()}) || {
      ...fresh,
      ...parsed.patch,
    };
  }

  if (!fresh.startAt) {
    await message.reply({
      content: 'Still need a date/time before I can post the RSVP announcement.',
      allowedMentions: NO_PING_MENTIONS,
    });
    return true;
  }

  fresh = await maybeSyncGather(fresh);

  const result = await finalizeEventAnnounce(client, fresh);
  const whenNote = parsed.whenLabel ? ` When: **${parsed.whenLabel}**.` : '';
  const pingNote =
    parsed.pingLabel && parsed.pingLabel !== 'none'
      ? ` Ping: **${parsed.pingLabel}**.`
      : ' No role ping.';
  let gatherNote = '';
  if (fresh.gatherUrl) {
    const calUrl = await calendarUrlForDisplay(fresh.gatherUrl);
    if (calUrl) gatherNote = ` Calendar: ${calUrl}.`;
  }
  await message.reply({
    content: result.ok
      ? `Posted the RSVP announcement for \`#${event.id}\`.${whenNote}${pingNote}${gatherNote}`
      : `Could not post the RSVP announcement for \`#${event.id}\` — check bot permissions.${whenNote}${pingNote}`,
    allowedMentions: NO_PING_MENTIONS,
  });
  return true;
}
