/** Pending role-ping prompt before the RSVP announce is posted. */

import {getEvent, listEvents, updateEvent} from './eventStore.js';
import {parseEventOptions} from './eventOptions.js';
import {
  formatPingLabelsSafe,
  NO_PING_MENTIONS,
  resolvePingRoles,
} from './mentions.js';
import {finalizeEventAnnounce} from './eventScheduler.js';

export const PING_ASK_MS = 30 * 60_000;

export function hasSuggestedPing(event) {
  return Boolean(
    (event.pingRoleIds && event.pingRoleIds.length) ||
      event.pingEveryone ||
      event.pingHere ||
      (event.pingUserIds && event.pingUserIds.length),
  );
}

export function buildPingAskContent(event) {
  const suggested = formatPingLabelsSafe(event);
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
  // Only accept Fluxer replies to the bot's ping-ask message (not casual channel chat).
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

/**
 * Parse a creator reply for the ping ask.
 * @returns {{ok: true, patch: object, label: string}|{ok: false, error: string}|{ok: true, keep: true}}
 */
export async function resolvePingAskReply(guild, event, text) {
  const raw = String(text || '').trim();
  const lower = raw.toLowerCase();
  if (!raw) return {ok: false, error: 'Empty reply.'};

  if (['none', 'skip', 'no'].includes(lower)) {
    return {ok: true, patch: clearPings(), label: 'none'};
  }

  if (['yes', 'y', 'ok', 'keep'].includes(lower)) {
    if (hasSuggestedPing(event)) return {ok: true, keep: true, label: formatPingLabelsSafe(event) || 'suggested'};
    return {ok: false, error: 'No suggested ping to keep — name a role, or reply `none`.'};
  }

  if (!guild) return {ok: false, error: 'Could not load this community to resolve roles.'};

  const piece = /^ping\s*:/i.test(raw) ? raw : `ping:${raw}`;
  const opts = parseEventOptions([piece]);
  const resolved = await resolvePingRoles(guild, opts);
  if (
    resolved.missing.length &&
    !resolved.pingRoleIds.length &&
    !resolved.pingEveryone &&
    !resolved.pingHere &&
    !(resolved.pingUserIds || []).length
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
    label: formatPingLabelsSafe(resolved) || 'roles',
  };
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
  if (parsed.patch) {
    fresh = updateEvent(event.id, {...parsed.patch, updatedAt: Date.now()}) || {
      ...fresh,
      ...parsed.patch,
    };
  }

  const result = await finalizeEventAnnounce(client, fresh);
  const pingNote = parsed.label && parsed.label !== 'none' ? ` Ping: **${parsed.label}**.` : ' No role ping.';
  await message.reply({
    content: result.ok
      ? `Posted the RSVP announcement for \`#${event.id}\`.${pingNote}`
      : `Could not post the RSVP announcement for \`#${event.id}\` — check bot permissions.${pingNote}`,
    allowedMentions: NO_PING_MENTIONS,
  });
  return true;
}
