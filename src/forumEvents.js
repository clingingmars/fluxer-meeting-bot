/** Watch forums → create Gather-backed calendar events (no recording). */

import {randomBytes} from 'node:crypto';
import {ChannelType} from '@fluxerjs/core';
import {extractWhenFromText} from './extractWhen.js';
import {parseForumMeta} from './eventOptions.js';
import {addEvent, findEventByThread, listEvents, removeEvent, updateEvent} from './eventStore.js';
import {cancelGatherEvent, syncEventToGather, gatherConfigured} from './gather.js';
import {resolvePingRoles, NO_PING_MENTIONS, REPLY_NOTIFY_MENTIONS} from './mentions.js';
import {isForumChannel, isThreadChannel} from './channelPost.js';
import {channelBelongsToGuild} from './voiceChannels.js';
import {eventsEnabledForGuild} from './eventSettings.js';
import {buildPingAskContent, PING_ASK_MS} from './eventPingAsk.js';
import {finalizeEventAnnounce} from './eventScheduler.js';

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
  let starterMessage = null;
  try {
    if (thread.messages?.fetch) {
      const fetched = await thread.messages.fetch({limit: 5});
      const list = fetched?.values ? [...fetched.values()] : Array.isArray(fetched) ? fetched : [];
      list.sort((a, b) => Number(a.createdTimestamp || 0) - Number(b.createdTimestamp || 0));
      if (list[0]) {
        starterMessage = list[0];
        if (list[0].content) body = String(list[0].content);
        if (list[0].createdTimestamp != null) baseMs = Number(list[0].createdTimestamp);
      }
    }
  } catch (err) {
    console.error('forum starter fetch failed', thread.id, err?.message || err);
  }
  if (baseMs == null && thread.createdTimestamp != null) {
    baseMs = Number(thread.createdTimestamp);
  }
  return {title: name, body, baseMs, starterMessage};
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

  const guildIdEarly = thread.guildId || thread.guild_id;
  if (guildIdEarly && !eventsEnabledForGuild(guildIdEarly)) {
    return 'error';
  }

  const {title, body, baseMs, starterMessage} = await starterContent(thread);
  const when = extractWhenFromText(title, body, {baseMs});

  // Backfill skips threads with no parseable when (no live OP to answer).
  if (!when && !askIfUnparseable) return 'unparseable';
  if (when && when.ms <= Date.now()) return 'past';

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

  const ownerId = thread.ownerId || thread.owner_id || null;
  const now = Date.now();
  const awaitingWhen = !when;
  const timeUncertain = Boolean(when?.uncertain);

  // Unparseable + no one to ask → leave a one-shot stub (legacy) and bail.
  if (awaitingWhen && (!askIfUnparseable || !ownerId || !(starterMessage?.reply || thread.send))) {
    if (askIfUnparseable && (starterMessage?.reply || thread.send)) {
      try {
        const marker = findEventByThread(`ask:${thread.id}`);
        if (!marker) {
          const unparseableContent =
            'I could not find a clear date/time for a calendar event in this thread title or first message. ' +
            'Include something like `Saturday 8pm` or `December 20 7 PM` and a manager can run `!event forums backfill`.';
          if (starterMessage?.reply) {
            await starterMessage.reply({
              content: unparseableContent,
              allowedMentions: REPLY_NOTIFY_MENTIONS,
              ping: true,
            });
          } else {
            await thread.send({content: unparseableContent, allowedMentions: NO_PING_MENTIONS});
          }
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

  const event = addEvent({
    id: newId(),
    title: String(title).slice(0, 200),
    description,
    startAt: when ? when.ms : null,
    awaitingWhen,
    timeUncertain,
    guildId,
    channelId: String(thread.id),
    announceChannelId: String(thread.id),
    voiceChannelId: null,
    pingRoleIds: ping.pingRoleIds || [],
    pingLabels: ping.pingLabels || [],
    pingEveryone: !!ping.pingEveryone,
    pingHere: !!ping.pingHere,
    pingUserIds: ping.pingUserIds || [],
    createdBy: ownerId,
    status: 'pending_announce',
    awaitingPingFrom: ownerId,
    awaitingPingUntil: now + PING_ASK_MS,
    awaitingPingChannelId: String(thread.id),
    remindMinutes: when ? defaultRemindMinutes(when.ms) : [],
    remindAtStart: true,
    sentReminders: {},
    sourceThreadId: String(thread.id),
    sourceForumId: parentId ? String(parentId) : null,
    createdAt: now,
  });

  // Gather needs a start time — wait until the OP confirms when if missing/uncertain is OK with noon.
  if (gatherConfigured() && event.startAt && !awaitingWhen) {
    const sync = await syncEventToGather(event);
    if (sync.ok) {
      updateEvent(event.id, {gatherEventId: sync.gatherEventId, gatherUrl: sync.gatherUrl});
      event.gatherEventId = sync.gatherEventId;
      event.gatherUrl = sync.gatherUrl;
    } else if (!sync.skipped) {
      console.error('forum gather sync failed', event.id, sync.error);
    }
  }

  // Backfill has no live OP to answer — finalize immediately with body ping (if any).
  // (Uncertain noon is accepted for backfill; unparseable already returned above.)
  if (!askIfUnparseable) {
    const result = await finalizeEventAnnounce(client, event);
    return result.ok ? 'imported' : 'error';
  }

  if (!ownerId || !(starterMessage?.reply || thread.send)) {
    if (awaitingWhen) {
      removeEvent(event.id);
      return 'unparseable';
    }
    const result = await finalizeEventAnnounce(client, event);
    return result.ok ? 'imported' : 'error';
  }

  try {
    // Reply to the forum starter so Fluxer notifies the OP about the when/ping ask.
    const askContent = buildPingAskContent(event);
    let askMsg = null;
    if (starterMessage?.reply) {
      askMsg = await starterMessage.reply({
        content: askContent,
        allowedMentions: REPLY_NOTIFY_MENTIONS,
        ping: true,
      });
    } else {
      askMsg = await thread.send({
        content: `<@${ownerId}> ${askContent}`,
        allowedMentions: {parse: [], roles: [], users: [String(ownerId)], repliedUser: false},
      });
    }
    if (askMsg?.id) {
      updateEvent(event.id, {awaitingPingAskMessageId: String(askMsg.id)});
    }
  } catch (err) {
    console.error('forum ping ask failed', err);
    if (event.gatherEventId) {
      if (!gatherConfigured()) {
        console.error('gather unavailable; keeping local event after forum ask fail', event.id);
        return 'error';
      }
      try {
        await cancelGatherEvent(event.gatherEventId);
      } catch (cancelErr) {
        console.error('gather cancel after forum ask fail', cancelErr);
        return 'error';
      }
    }
    removeEvent(event.id);
    return 'error';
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

  const guildId = thread.guildId || thread.guild_id;
  if (guildId && !eventsEnabledForGuild(guildId)) return;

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
