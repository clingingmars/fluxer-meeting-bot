/** Watch forums → create Gather-backed calendar events (no recording). */

import {randomBytes} from 'node:crypto';
import {ChannelType} from '@fluxerjs/core';
import {extractWhenFromText} from './extractWhen.js';
import {parseForumMeta} from './eventOptions.js';
import {addEvent, findEventByThread, listEvents, removeEvent, updateEvent} from './eventStore.js';
import {calendarUrlForDisplay, cancelGatherEvent, syncEventToGather, gatherConfigured} from './gather.js';
import {resolvePingRoles, NO_PING_MENTIONS} from './mentions.js';
import {isForumChannel, isThreadChannel} from './channelPost.js';
import {seedRsvpReactions} from './rsvp.js';
import {formatWhen} from './time.js';
import {channelBelongsToGuild} from './voiceChannels.js';

function newId() {
  return randomBytes(3).toString('hex');
}

export function watchedForumIds() {
  return (process.env.FORUM_EVENT_CHANNEL_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function defaultRemindMinutes(startAt) {
  const raw = (process.env.DEFAULT_REMIND_MINUTES || '10080,1440,720,60,15')
    .split(',')
    .map(Number)
    .filter(Boolean);
  return raw.filter((mins) => startAt - mins * 60_000 > Date.now());
}

async function starterContent(thread) {
  const name = thread.name || thread.topic || 'Event';
  let body = '';
  let baseMs = null;
  try {
    if (thread.messages?.fetch) {
      const fetched = await thread.messages.fetch({limit: 5});
      const list = fetched?.values ? [...fetched.values()] : Array.isArray(fetched) ? fetched : [];
      list.sort((a, b) => Number(a.createdTimestamp || 0) - Number(b.createdTimestamp || 0));
      if (list[0]?.content) body = String(list[0].content);
      if (list[0]?.createdTimestamp != null) baseMs = Number(list[0].createdTimestamp);
    }
  } catch (err) {
    console.error('forum starter fetch failed', thread.id, err?.message || err);
  }
  if (baseMs == null && thread.createdTimestamp != null) {
    baseMs = Number(thread.createdTimestamp);
  }
  return {title: name, body, baseMs};
}

/**
 * Create local event + Gather + reply for one thread.
 * @returns {'imported'|'already'|'past'|'unparseable'|'error'}
 */
export async function importForumThread(client, thread, {askIfUnparseable = true} = {}) {
  if (!thread?.id) return 'error';
  if (findEventByThread(thread.id)) return 'already';

  const parentId = thread.parentId || thread.parent_id;
  const watched = watchedForumIds();
  if (watched.length && parentId && !watched.includes(String(parentId))) {
    return 'error';
  }

  const {title, body, baseMs} = await starterContent(thread);
  const when = extractWhenFromText(title, body, {baseMs});
  if (!when) {
    if (askIfUnparseable && thread.send) {
      const asked = listEvents().some(
        (e) => String(e.sourceThreadId) === String(thread.id) && e.unparseableAsked,
      );
      // Track ask via a stub? Simpler: react/check last bot messages is hard.
      // Use a side file flag on a phantom — skip if we already replied recently.
      try {
        const marker = findEventByThread(`ask:${thread.id}`);
        if (!marker) {
          await thread.send({
            content:
              'I could not find a clear date/time for a calendar event in this thread title or first message. ' +
              'Include something like `Saturday 8pm` or `December 20 7 PM` and a manager can run `!event forums backfill`.',
            allowedMentions: NO_PING_MENTIONS,
          });
          addEvent({
            id: `ask-${newId()}`,
            sourceThreadId: `ask:${thread.id}`,
            status: 'cancelled',
            unparseableAsked: true,
            createdAt: Date.now(),
          });
        }
      } catch (err) {
        console.error('unparseable ask failed', err);
      }
    }
    return 'unparseable';
  }
  if (when.ms <= Date.now()) return 'past';

  const meta = parseForumMeta(body);
  const guildId = thread.guildId || thread.guild_id;
  let ping = {
    pingRoleIds: [],
    pingLabels: [],
    pingEveryone: false,
    pingHere: false,
    pingUserIds: [],
  };
  if (guildId && meta.pingRoleNames.length) {
    const guild = await client.guilds.fetch(guildId).catch(() => null);
    if (guild) {
      const resolved = await resolvePingRoles(guild, {pingRoleNames: meta.pingRoleNames});
      ping = resolved;
    }
  }

  const instance = (process.env.FLUXER_INSTANCE_URL || '').replace(/\/$/, '');
  const threadLink = instance && guildId
    ? `${instance}/channels/${guildId}/${thread.id}`
    : '';
  const description = [meta.description, threadLink ? `Fluxer thread: ${threadLink}` : '']
    .filter(Boolean)
    .join('\n\n');

  const event = addEvent({
    id: newId(),
    title: String(title).slice(0, 200),
    description,
    startAt: when.ms,
    guildId,
    channelId: String(thread.id),
    announceChannelId: String(thread.id),
    voiceChannelId: null,
    pingRoleIds: ping.pingRoleIds || [],
    pingLabels: ping.pingLabels || [],
    pingEveryone: !!ping.pingEveryone,
    pingHere: !!ping.pingHere,
    pingUserIds: ping.pingUserIds || [],
    createdBy: thread.ownerId || thread.owner_id || null,
    status: 'scheduled',
    remindMinutes: defaultRemindMinutes(when.ms),
    remindAtStart: true,
    sentReminders: {},
    sourceThreadId: String(thread.id),
    sourceForumId: parentId ? String(parentId) : null,
    createdAt: Date.now(),
  });

  let gatherNote = '';
  if (gatherConfigured()) {
    const sync = await syncEventToGather(event);
    if (sync.ok) {
      updateEvent(event.id, {gatherEventId: sync.gatherEventId, gatherUrl: sync.gatherUrl});
      event.gatherEventId = sync.gatherEventId;
      event.gatherUrl = sync.gatherUrl;
      const calUrl = await calendarUrlForDisplay(sync.gatherUrl);
      gatherNote = calUrl ? `\nCalendar: ${calUrl}` : '';
    } else if (!sync.skipped) {
      gatherNote = `\n_(Calendar sync failed: ${sync.error || 'unknown'})_`;
    }
  }

  let msg;
  try {
    msg = await thread.send({
      content:
        `📅 Added **${event.title}** to the community calendar for **${formatWhen(event.startAt)}**.` +
        gatherNote +
        `\nReact ✅ / ❌ to RSVP · \`#${event.id}\``,
      allowedMentions: NO_PING_MENTIONS,
    });
  } catch (err) {
    console.error('forum event reply failed', err);
    // Roll back only when the confirmation never posted. Keep the local event if
    // Gather cancel fails so the calendar id is not orphaned and backfill won't
    // create a duplicate for this thread.
    if (event.gatherEventId) {
      if (!gatherConfigured()) {
        console.error('gather unavailable; keeping local event after forum reply fail', event.id);
        return 'error';
      }
      try {
        await cancelGatherEvent(event.gatherEventId);
      } catch (cancelErr) {
        console.error('gather cancel after forum reply fail', cancelErr);
        return 'error';
      }
    }
    removeEvent(event.id);
    return 'error';
  }
  try {
    await seedRsvpReactions(msg);
    updateEvent(event.id, {rsvpMessageId: msg?.id || null});
  } catch (err) {
    console.error('forum event rsvp seed failed', err);
    // Confirmation already posted; keep the event so backfill stays linked.
  }
  return 'imported';
}

export async function onThreadCreate(client, thread) {
  const watched = watchedForumIds();
  if (!watched.length) return;
  if (!isThreadChannel(thread.type) && thread.type !== ChannelType.PublicThread) {
    // still try if parent is watched forum
  }
  const parentId = thread.parentId || thread.parent_id;
  if (!parentId || !watched.includes(String(parentId))) return;

  // Parent should be a forum
  const parent = await client.channels.fetch(parentId).catch(() => null);
  if (parent && !isForumChannel(parent.type)) return;

  // Allow starter message to land
  await new Promise((r) => setTimeout(r, 1500));
  const result = await importForumThread(client, thread, {askIfUnparseable: true});
  console.log('forum thread import', thread.id, result);
}

export async function backfillWatchedForums(client, {guildId = null} = {}) {
  const watched = watchedForumIds();
  const summary = {imported: 0, past: 0, unparseable: 0, already: 0, error: 0, forums: 0, skippedOtherGuild: 0};
  if (!watched.length) return summary;

  for (const forumId of watched) {
    const forum = await client.channels.fetch(forumId).catch(() => null);
    if (!forum || !isForumChannel(forum.type)) {
      summary.error += 1;
      continue;
    }
    if (guildId && !channelBelongsToGuild(forum, guildId)) {
      summary.skippedOtherGuild += 1;
      continue;
    }
    summary.forums += 1;
    let threads = [];
    try {
      if (forum.threads?.fetchActive) {
        const active = await forum.threads.fetchActive();
        const list = active?.threads?.values
          ? [...active.threads.values()]
          : active?.values
            ? [...active.values()]
            : Array.isArray(active)
              ? active
              : [];
        threads = list;
      } else if (client.rest) {
        const data = await client.rest.get(`/channels/${forumId}/threads/active`);
        threads = (data?.threads || []).map((t) => ({
          ...t,
          id: t.id,
          name: t.name,
          guildId: t.guild_id,
          parentId: t.parent_id || forumId,
          send: async (payload) => {
            const ch = await client.channels.fetch(t.id);
            return ch.send(payload);
          },
          messages: {
            fetch: async (opts) => {
              const ch = await client.channels.fetch(t.id);
              return ch.messages.fetch(opts);
            },
          },
        }));
      }
    } catch (err) {
      console.error('backfill list threads failed', forumId, err);
      summary.error += 1;
      continue;
    }

    for (const thread of threads) {
      // Skip archived if flagged
      if (thread.archived || thread.locked) continue;
      const result = await importForumThread(client, thread, {askIfUnparseable: false});
      if (summary[result] != null) summary[result] += 1;
      else summary.error += 1;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  console.log('forum backfill summary', summary);
  return summary;
}
