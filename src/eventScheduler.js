/** Reminders for calendar events (never recording / autostart). */

import {listEvents, removeEvent, updateEvent} from './eventStore.js';
import {formatWhen} from './time.js';
import {formatPings, NO_PING_MENTIONS} from './mentions.js';
import {postToAnnounceChannel} from './channelPost.js';
import {calendarUrlForDisplay, gatherPublicUrl} from './gather.js';
import {eventsEnabledForGuild, eventsEnabledGlobally} from './eventSettings.js';
import {resolveRsvpReminderAudience, seedRsvpReactions} from './rsvp.js';

const DEFAULT_REMINDS = (process.env.DEFAULT_REMIND_MINUTES || '10080,1440,720,60,15')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0)
  .sort((a, b) => b - a);

function formatAlertList(event) {
  const mins = [...(event.remindMinutes || [])].sort((a, b) => b - a);
  const bits = mins.map((n) => {
    if (n % (24 * 60) === 0) return `${n / (24 * 60)}d`;
    if (n % 60 === 0) return `${n / 60}h`;
    return `${n}m`;
  });
  if (event.remindAtStart !== false) bits.push('start');
  return bits.length ? bits.join(', ') : 'start';
}

function allowedMentionsFor(event) {
  const parse = [];
  if (event.pingEveryone || event.pingHere) parse.push('everyone');
  const everyoneId = event.guildId ? String(event.guildId) : null;
  const roles = (event.pingRoleIds || []).filter((id) => !everyoneId || String(id) !== everyoneId);
  const hasRoleOrMass = roles.length || event.pingEveryone || event.pingHere;
  return {
    parse,
    roles,
    users: event.pingUserIds?.length
      ? event.pingUserIds
      : (event.createdBy && !hasRoleOrMass ? [event.createdBy] : event.pingUserIds || []),
  };
}

function rsvpAllowedMentions(userIds) {
  return {parse: [], roles: [], users: userIds};
}

function formatUserPings(userIds) {
  return userIds.map((id) => `<@${id}>`).join(' ');
}

async function calendarLine(event) {
  const url = await calendarUrlForDisplay(event.gatherUrl || gatherPublicUrl());
  return url ? `\nCalendar: ${url}` : '';
}

function descBlurb(event, max = 180) {
  const d = String(event.description || '').replace(/\s+/g, ' ').trim();
  if (!d) return '';
  return d.length > max ? `${d.slice(0, max - 1)}…` : d;
}

async function seedAnnounceRsvp(client, event, result) {
  if (result.message) {
    await seedRsvpReactions(result.message);
    updateEvent(event.id, {rsvpMessageId: result.message.id});
    event.rsvpMessageId = result.message.id;
    return;
  }
  if (result.threadId) {
    const thread = await client.channels.fetch(result.threadId).catch(() => null);
    const lastId = thread?.lastMessageId;
    if (lastId && thread?.messages?.fetch) {
      const msg = await thread.messages.fetch(lastId).catch(() => null);
      if (msg) {
        await seedRsvpReactions(msg);
        updateEvent(event.id, {rsvpMessageId: msg.id});
        event.rsvpMessageId = msg.id;
      }
    }
  }
}

async function sendReminder(client, event, minutes) {
  const audience = await resolveRsvpReminderAudience(client, event);
  const who = formatUserPings(audience);
  const vc = event.voiceChannelId ? ` Voice: <#${event.voiceChannelId}>.` : '';
  const blurb = descBlurb(event);
  const content =
    `⏰ **Event reminder:** “${event.title}” starts in **${minutes} min** (${formatWhen(event.startAt)}).` +
    (who ? ` ${who}` : '') +
    `${vc}` +
    (blurb ? `\n${blurb}` : '') +
    (await calendarLine(event));
  const result = await postToAnnounceChannel(client, event, {
    content,
    allowedMentions: rsvpAllowedMentions(audience),
    postName: `Reminder: ${event.title}`,
    pin: true,
  });
  if (!result.ok) throw new Error(result.error || 'event reminder failed');
  if (result.threadId && result.threadId !== event.announceThreadId) {
    updateEvent(event.id, {announceThreadId: result.threadId});
    event.announceThreadId = result.threadId;
  }
}

async function sendStart(client, event) {
  const audience = await resolveRsvpReminderAudience(client, event);
  const who = formatUserPings(audience);
  const vc = event.voiceChannelId ? ` → <#${event.voiceChannelId}>` : '';
  const content =
    `🟢 **Event now:** “${event.title}”${vc}\n` +
    (who || '') +
    (await calendarLine(event));
  const result = await postToAnnounceChannel(client, event, {
    content,
    allowedMentions: rsvpAllowedMentions(audience),
    postName: `Now: ${event.title}`,
    pin: true,
  });
  if (!result.ok) throw new Error(result.error || 'event start post failed');
  if (result.threadId && result.threadId !== event.announceThreadId) {
    updateEvent(event.id, {announceThreadId: result.threadId});
    event.announceThreadId = result.threadId;
  }
}

export async function announceEventScheduled(client, event) {
  const who = formatPings(event);
  const vc = event.voiceChannelId ? `\nVoice: <#${event.voiceChannelId}>` : '';
  const blurb = descBlurb(event, 400);
  const content =
    `📅 **Event scheduled:** “${event.title}”\n` +
    `When: **${formatWhen(event.startAt)}**${vc}\n` +
    (blurb ? `${blurb}\n` : '') +
    `${who}` +
    (await calendarLine(event)) +
    `\n_Alerts: ${formatAlertList(event)}._ · \`#${event.id}\` · React ✅ / ❌ to RSVP`;
  const result = await postToAnnounceChannel(client, event, {
    content,
    allowedMentions: allowedMentionsFor(event),
    postName: event.title || 'Event scheduled',
    pin: true,
  });
  if (!result.ok) {
    console.error('event announce failed', event.id, result.error);
    return {ok: false, message: null};
  }
  if (result.threadId) {
    updateEvent(event.id, {announceThreadId: result.threadId});
    event.announceThreadId = result.threadId;
  }
  return {ok: true, message: result.message || null, threadId: result.threadId || null};
}

/** Forum-thread RSVP confirmation (used after ping ask / timeout). */
export async function announceForumEvent(client, event) {
  const channelId = event.announceChannelId || event.channelId || event.sourceThreadId;
  if (!channelId) return {ok: false, message: null};
  const thread = await client.channels.fetch(channelId).catch(() => null);
  if (!thread?.send) return {ok: false, message: null};
  const who = formatPings(event);
  const cal = await calendarLine(event);
  const content =
    `📅 Added **${event.title}** to the community calendar for **${formatWhen(event.startAt)}**.` +
    (who ? `\n${who}` : '') +
    cal +
    `\nReact ✅ / ❌ to RSVP · \`#${event.id}\``;
  try {
    const msg = await thread.send({
      content,
      allowedMentions: who ? allowedMentionsFor(event) : NO_PING_MENTIONS,
    });
    return {ok: true, message: msg, threadId: String(channelId)};
  } catch (err) {
    console.error('forum event announce failed', event.id, err);
    return {ok: false, message: null};
  }
}

/**
 * Clear pending-ping fields, mark scheduled, post RSVP announce + seed reactions.
 */
export async function finalizeEventAnnounce(client, event) {
  const cleared = updateEvent(event.id, {
    status: 'scheduled',
    awaitingPingFrom: null,
    awaitingPingUntil: null,
    awaitingPingChannelId: null,
    awaitingPingAskMessageId: null,
    awaitingWhen: false,
    timeUncertain: false,
    updatedAt: Date.now(),
  });
  const fresh = cleared || {...event, status: 'scheduled', awaitingWhen: false, timeUncertain: false};

  const isForum = Boolean(fresh.sourceThreadId) && !String(fresh.sourceThreadId).startsWith('ask:');
  let result;
  try {
    result = isForum
      ? await announceForumEvent(client, fresh)
      : await announceEventScheduled(client, fresh);
  } catch (err) {
    console.error('finalizeEventAnnounce failed', fresh.id, err);
    return {ok: false, message: null};
  }
  if (result.ok) {
    try {
      await seedAnnounceRsvp(client, fresh, result);
    } catch (err) {
      console.error('rsvp seed after finalize failed', fresh.id, err);
    }
  }
  return result;
}

export async function tickEvents(client) {
  if (!eventsEnabledGlobally()) return;
  const now = Date.now();

  for (const event of listEvents()) {
    if (event.status === 'pending_announce') {
      if (event.guildId && !eventsEnabledForGuild(event.guildId)) continue;
      const until = Number(event.awaitingPingUntil || 0);
      const startAt = Number(event.startAt || 0);
      // Don't hold past start (or the last minute before it) or reminders/start get skipped.
      const forceBeforeStart = startAt > 0 && now >= startAt - 60_000;
      if ((until && now >= until) || forceBeforeStart) {
        try {
          // Never announce without a start time — drop the pending event instead.
          if (!startAt || event.awaitingWhen) {
            removeEvent(event.id);
            console.log('pending announce abandoned (no when)', event.id);
          } else {
            await finalizeEventAnnounce(client, event);
          }
        } catch (err) {
          console.error('pending announce timeout failed', event.id, err);
        }
      }
      continue;
    }

    if (!['scheduled', 'notified'].includes(event.status)) continue;
    if (event.guildId && !eventsEnabledForGuild(event.guildId)) continue;

    const startAt = event.startAt;
    if (!startAt) continue;

    if (now > startAt + 24 * 3600_000) {
      updateEvent(event.id, {status: 'past'});
      continue;
    }
    if (event.status !== 'scheduled') continue;

    for (const minutes of event.remindMinutes || DEFAULT_REMINDS) {
      const key = `r${minutes}`;
      if (event.sentReminders?.[key]) continue;
      const remindAt = startAt - minutes * 60_000;
      const createdAt = event.createdAt || event.updatedAt || 0;
      if (createdAt && remindAt <= createdAt) continue;
      if (now < remindAt) continue;
      if (now > startAt) continue;
      try {
        await sendReminder(client, event, minutes);
        event.sentReminders = {...(event.sentReminders || {}), [key]: now};
        updateEvent(event.id, {sentReminders: event.sentReminders});
      } catch (err) {
        console.error('event reminder failed', event.id, err);
      }
    }

    if (event.remindAtStart !== false && !event.sentStart && now >= startAt && now < startAt + 5 * 60_000) {
      try {
        await sendStart(client, event);
        updateEvent(event.id, {sentStart: now, status: 'notified'});
      } catch (err) {
        console.error('event start ping failed', event.id, err);
      }
    }
  }
}
