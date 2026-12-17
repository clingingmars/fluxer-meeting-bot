/** Reminders for calendar events (never recording / autostart). */

import {listEvents, updateEvent} from './eventStore.js';
import {formatWhen} from './time.js';
import {formatPings} from './mentions.js';
import {postToAnnounceChannel} from './channelPost.js';
import {calendarUrlForDisplay, gatherPublicUrl} from './gather.js';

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

async function calendarLine(event) {
  const url = await calendarUrlForDisplay(event.gatherUrl || gatherPublicUrl());
  return url ? `\nCalendar: ${url}` : '';
}

function descBlurb(event, max = 180) {
  const d = String(event.description || '').replace(/\s+/g, ' ').trim();
  if (!d) return '';
  return d.length > max ? `${d.slice(0, max - 1)}…` : d;
}

async function sendReminder(client, event, minutes) {
  const who = formatPings(event);
  const vc = event.voiceChannelId ? ` Voice: <#${event.voiceChannelId}>.` : '';
  const blurb = descBlurb(event);
  const content =
    `⏰ **Event reminder:** “${event.title}” starts in **${minutes} min** (${formatWhen(event.startAt)}). ${who}${vc}` +
    (blurb ? `\n${blurb}` : '') +
    (await calendarLine(event));
  const result = await postToAnnounceChannel(client, event, {
    content,
    allowedMentions: allowedMentionsFor(event),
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
  const who = formatPings(event);
  const vc = event.voiceChannelId ? ` → <#${event.voiceChannelId}>` : '';
  const content =
    `🟢 **Event now:** “${event.title}”${vc}\n${who}` +
    (await calendarLine(event));
  const result = await postToAnnounceChannel(client, event, {
    content,
    allowedMentions: allowedMentionsFor(event),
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

export async function tickEvents(client) {
  const now = Date.now();
  for (const event of listEvents()) {
    if (!['scheduled', 'notified'].includes(event.status)) continue;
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
        // Update the in-memory object so a later offset in this same tick
        // does not rebuild sentReminders from a stale snapshot.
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
