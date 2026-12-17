/** Seed Fluxer RSVP reactions and resolve who reacted ✅. */

export const RSVP_YES = '✅';
export const RSVP_NO = '❌';

export async function seedRsvpReactions(message) {
  if (!message?.react) return false;
  try {
    await message.react(RSVP_YES);
    await message.react(RSVP_NO);
    return true;
  } catch (err) {
    console.error('rsvp react failed', message?.id, err?.message || err);
    return false;
  }
}

/** Merge OP + RSVP-yes ids, drop bot / empties. Pure helper for tests. */
export function mergeRsvpAudience(createdBy, yesUserIds = [], botId = null) {
  const out = [];
  const seen = new Set();
  const add = (id) => {
    if (id == null || id === '') return;
    const s = String(id);
    if (botId != null && s === String(botId)) return;
    if (seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };
  add(createdBy);
  for (const id of yesUserIds) add(id);
  return out;
}

async function fetchAllReactionUsers(message, emoji) {
  if (!message?.fetchReactionUsers && !message?.fetchReactionUsersPage) return [];
  const users = [];
  const seen = new Set();
  let after = undefined;
  for (let page = 0; page < 20; page++) {
    let batch = [];
    if (message.fetchReactionUsersPage) {
      const res = await message.fetchReactionUsersPage(emoji, {limit: 100, after});
      batch = res?.users || [];
      for (const u of batch) {
        const id = String(u.id || u);
        if (!seen.has(id)) {
          seen.add(id);
          users.push(u);
        }
      }
      if (!res?.hasMore || !res?.nextAfter) break;
      after = res.nextAfter;
    } else {
      batch = await message.fetchReactionUsers(emoji, {limit: 100, after});
      const list = Array.isArray(batch) ? batch : [];
      if (!list.length) break;
      for (const u of list) {
        const id = String(u.id || u);
        if (!seen.has(id)) {
          seen.add(id);
          users.push(u);
        }
      }
      if (list.length < 100) break;
      after = String(list[list.length - 1].id);
    }
  }
  return users;
}

/**
 * Load ✅ reactors for an event's RSVP message.
 * @returns {Promise<string[]>} user ids (may be empty)
 */
export async function fetchRsvpYesUserIds(client, event) {
  if (!event?.rsvpMessageId) return [];
  const channelId = event.announceThreadId || event.announceChannelId || event.channelId;
  if (!channelId) return [];
  try {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.messages?.fetch) return [];
    const msg = await channel.messages.fetch(String(event.rsvpMessageId)).catch(() => null);
    if (!msg) return [];
    const users = await fetchAllReactionUsers(msg, RSVP_YES);
    const botId = client.user?.id ? String(client.user.id) : null;
    return users
      .map((u) => String(u.id || u))
      .filter((id) => id && (!botId || id !== botId));
  } catch (err) {
    console.error('fetchRsvpYesUserIds failed', event.id, err?.message || err);
    return [];
  }
}

/** Audience for reminders / event-now: OP ∪ ✅ (minus bot). */
export async function resolveRsvpReminderAudience(client, event) {
  const yes = await fetchRsvpYesUserIds(client, event);
  const botId = client.user?.id ? String(client.user.id) : null;
  return mergeRsvpAudience(event.createdBy, yes, botId);
}
