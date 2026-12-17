/** !event command family (calendar-only; no recording). */

import {randomBytes} from 'node:crypto';
import {addEvent, getEvent, listEvents, updateEvent} from './eventStore.js';
import {parseEventOptions} from './eventOptions.js';
import {formatWhen, parseDateOnly, parseTimeFragment, parseWhen} from './time.js';
import {extractWhenFromText} from './extractWhen.js';
import {
  formatPingLabelsSafe,
  NO_PING_MENTIONS,
  REPLY_NOTIFY_MENTIONS,
  resolveChannelRef,
  resolvePingRoles,
} from './mentions.js';
import {canManageMeeting, memberHasManagerRole} from './permissions.js';
import {
  calendarSubscribeHelp,
  calendarUrlForDisplay,
  calendarUrlVerified,
  cancelGatherEvent,
  gatherConfigured,
  gatherPublicUrl,
  syncEventToGather,
} from './gather.js';
import {backfillWatchedForums, watchedForumIds} from './forumEvents.js';
import {channelBelongsToGuild, isGuildVoiceOrStageChannel} from './voiceChannels.js';
import {
  eventsEnabledForGuild,
  eventsEnabledGlobally,
  eventStatusSummary,
  setGuildEventsEnabled,
} from './eventSettings.js';
import {buildPingAskContent, PING_ASK_MS} from './eventPingAsk.js';

async function requireGuildChannel(client, channelId, guildId, label) {
  if (!channelId) return {ok: true, id: null};
  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!channelBelongsToGuild(ch, guildId)) {
    return {ok: false, error: `\`${label}:\` must be a channel in this community.`};
  }
  return {ok: true, id: String(channelId)};
}

const PREFIX = process.env.BOT_PREFIX || '!';

function newId() {
  return randomBytes(3).toString('hex');
}

export async function formatEventHelp() {
  const [verified, helpText] = await Promise.all([calendarUrlVerified(), calendarSubscribeHelp()]);
  return `**Fluxer Event Bot — events**
Calendar events (no recording). Synced to Gather.

**Schedule**
\`${PREFIX}event schedule <when> | title:Name | desc:Details | ping:Role1,Role2 [| reminders:#ch] [| voice:#optional] [| alerts:1h,15m]\`

**Other**
• \`${PREFIX}event list\` / \`${PREFIX}event edit <id> | …\` / \`${PREFIX}event cancel <id>\`
• \`${PREFIX}event calendar\` — Fluxer-gated calendar + personal ICS feed instructions
• \`${PREFIX}event forums\` / \`${PREFIX}event forums backfill\` — watched forums + import future threads
• \`${PREFIX}event off\` / \`${PREFIX}event on\` / \`${PREFIX}event status\` — managers: disable/enable events in this community

Reminders and “event now” ping ✅ RSVPs plus the original poster (not role pings). Before the RSVP announce, the bot asks you to confirm a role ping — and the start time too if it was missing or unclear.

**Subscribe**
${verified ? `• Site: ${gatherPublicUrl()} (Fluxer login; guild membership required)\n` : ''}• ${helpText}
Members of multiple bot communities see a **combined** calendar.

Meetings (recording): \`${PREFIX}meeting help\``;
}

const ALWAYS_ALLOWED_WHEN_DISABLED = new Set(['help', 'on', 'off', 'status', 'calendar']);

function defaultRemindMinutes(startAt, opts) {
  const raw = opts.remindMinutesOpt?.length
    ? opts.remindMinutesOpt
    : (process.env.DEFAULT_REMIND_MINUTES || '10080,1440,720,60,15').split(',').map(Number).filter(Boolean);
  return raw.filter((mins) => startAt - mins * 60_000 > Date.now());
}

export async function handleEventCommand(client, message, sub, rest) {
  if (sub === 'help' || !sub) {
    await message.reply({content: await formatEventHelp(), allowedMentions: NO_PING_MENTIONS});
    return;
  }

  if (sub === 'status') {
    if (!message.guildId) {
      await message.reply('Check event status inside a community channel.');
      return;
    }
    const s = eventStatusSummary(message.guildId);
    await message.reply({
      content:
        `**Events status**\n` +
        `· Global (\`EVENTS_ENABLED\`): **${s.globalOn ? 'on' : 'off'}**\n` +
        `· This community: **${s.guildOn ? 'on' : 'off'}**\n` +
        `· Effective: **${s.effective ? 'on' : 'off'}**`,
      allowedMentions: NO_PING_MENTIONS,
    });
    return;
  }

  if (sub === 'off' || sub === 'on' || sub === 'disable' || sub === 'enable') {
    if (!message.guildId) {
      await message.reply('Toggle events inside a community channel.');
      return;
    }
    const guild = await client.guilds.fetch(message.guildId).catch(() => null);
    if (!(await memberHasManagerRole(guild, message.author.id))) {
      await message.reply('Only a manager can turn events on or off.');
      return;
    }
    if (!eventsEnabledGlobally()) {
      await message.reply(
        'Events are disabled globally (`EVENTS_ENABLED`). A community toggle cannot override that until the env is turned back on.',
      );
      return;
    }
    const enable = sub === 'on' || sub === 'enable';
    setGuildEventsEnabled(message.guildId, enable);
    await message.reply({
      content: enable
        ? 'Events are **on** for this community (`!event schedule`, forum import, and reminders).'
        : 'Events are **off** for this community. Meetings are unchanged. Managers can run `!event on` to re-enable.',
      allowedMentions: NO_PING_MENTIONS,
    });
    return;
  }

  if (!ALWAYS_ALLOWED_WHEN_DISABLED.has(sub)) {
    if (!eventsEnabledGlobally()) {
      await message.reply('Events are disabled globally (`EVENTS_ENABLED`).');
      return;
    }
    if (message.guildId && !eventsEnabledForGuild(message.guildId)) {
      await message.reply('Events are turned off in this community. A manager can run `!event on`.');
      return;
    }
  }

  if (sub === 'calendar') {
    const [verified, helpText] = await Promise.all([calendarUrlVerified(), calendarSubscribeHelp()]);
    await message.reply({
      content:
        `**Community calendar** (Fluxer login required)\n` +
        `${verified ? `• Site: ${gatherPublicUrl()}\n` : ''}` +
        `• ${helpText}\n` +
        `_Events are scoped per community; if you are in more than one bot community you see a combined view._`,
      allowedMentions: NO_PING_MENTIONS,
    });
    return;
  }

  if (sub === 'forums') {
    const ids = watchedForumIds();
    const action = (rest[0] || '').toLowerCase();
    if (action === 'backfill') {
      if (!message.guildId) {
        await message.reply('Run backfill inside a community.');
        return;
      }
      const guild = await client.guilds.fetch(message.guildId).catch(() => null);
      if (!(await canManageMeeting(guild, message.author.id, {createdBy: null}))) {
        await message.reply('Only a manager can run forum backfill.');
        return;
      }
      await message.reply('Scanning this community’s watched forums for future events…');
      const summary = await backfillWatchedForums(client, {guildId: message.guildId});
      await message.reply({
        content:
          `Backfill done — imported **${summary.imported}**, already linked **${summary.already}**, ` +
          `past **${summary.past}**, unparseable **${summary.unparseable}**, errors **${summary.error}** ` +
          `(${summary.forums} forum(s) in this community).`,
        allowedMentions: NO_PING_MENTIONS,
      });
      return;
    }
    await message.reply({
      content: ids.length
        ? `Watching forums: ${ids.map((id) => `\`${id}\``).join(', ')}\nManagers: \`${PREFIX}event forums backfill\``
        : `No forums configured. Set \`FORUM_EVENT_CHANNEL_IDS\` in the bot env.`,
      allowedMentions: NO_PING_MENTIONS,
    });
    return;
  }

  if (sub === 'list') {
    if (!message.guildId) {
      await message.reply('List events inside a community channel.');
      return;
    }
    const rows = listEvents()
      .filter((e) => ['scheduled', 'notified', 'pending_announce'].includes(e.status))
      .filter((e) => !e.startAt || e.startAt > Date.now() - 60_000 || e.awaitingWhen)
      .filter((e) => e.guildId === message.guildId)
      .filter((e) => !String(e.id).startsWith('ask-') && !String(e.sourceThreadId || '').startsWith('ask:'))
      .sort((a, b) => (a.startAt || Number.MAX_SAFE_INTEGER) - (b.startAt || Number.MAX_SAFE_INTEGER))
      .slice(0, 15);
    if (!rows.length) {
      await message.reply('No upcoming events.');
      return;
    }
    const lines = await Promise.all(
      rows.map(async (e) => {
        const calUrl = await calendarUrlForDisplay(e.gatherUrl);
        const cal = calUrl ? ` · [calendar](${calUrl})` : '';
        let pending = '';
        if (e.status === 'pending_announce') {
          if (e.awaitingWhen || !e.startAt) pending = ' · _awaiting when + ping_';
          else if (e.timeUncertain) pending = ' · _awaiting time confirm + ping_';
          else pending = ' · _awaiting ping confirm_';
        }
        const whenLabel = e.startAt ? formatWhen(e.startAt) : '_time TBD_';
        return `• \`#${e.id}\` **${e.title}** — ${whenLabel}${cal}${pending}`;
      }),
    );
    const body = lines.join('\n');
    await message.reply({content: `**Upcoming events**\n${body}`, allowedMentions: NO_PING_MENTIONS});
    return;
  }

  if (sub === 'cancel') {
    const id = (rest[0] || '').replace(/^#/, '');
    const event = getEvent(id);
    if (!event || !['scheduled', 'notified', 'pending_announce'].includes(event.status)) {
      await message.reply(`No cancellable event \`#${id}\`.`);
      return;
    }
    if (event.guildId && message.guildId && event.guildId !== message.guildId) {
      await message.reply('That event belongs to a different community.');
      return;
    }
    const guild = message.guildId ? await client.guilds.fetch(message.guildId).catch(() => null) : null;
    if (!(await canManageMeeting(guild, message.author.id, event))) {
      await message.reply('Only the event creator or a manager can cancel this event.');
      return;
    }
    updateEvent(id, {status: 'cancelled', updatedAt: Date.now()});
    if (event.gatherEventId) {
      try {
        await cancelGatherEvent(event.gatherEventId);
      } catch (err) {
        console.error('gather cancel event failed', err);
      }
    }
    await message.reply(`Cancelled event \`#${id}\`.`);
    return;
  }

  if (sub === 'edit') {
    if (!message.guildId) {
      await message.reply('Edit events inside a community channel.');
      return;
    }
    const joined = rest.join(' ');
    const pieces = joined.split('|').map((s) => s.trim()).filter(Boolean);
    const id = (pieces[0] || '').replace(/^#/, '');
    if (!id || pieces.length < 2) {
      await message.reply(
        `Usage: \`${PREFIX}event edit <id> | title:Name | desc:… | ping:Role | when:tomorrow 3pm\``,
      );
      return;
    }
    const existing = getEvent(id);
    if (!existing || !['scheduled', 'notified'].includes(existing.status)) {
      await message.reply(`No editable event \`#${id}\`.`);
      return;
    }
    if (existing.guildId && existing.guildId !== message.guildId) {
      await message.reply('That event belongs to a different community.');
      return;
    }
    const guild = await client.guilds.fetch(existing.guildId || message.guildId).catch(() => null);
    if (!(await canManageMeeting(guild, message.author.id, existing))) {
      await message.reply('Only the event creator or a manager can edit this event.');
      return;
    }
    const opts = parseEventOptions(pieces.slice(1));
    if (!opts.whenText) {
      for (const piece of pieces.slice(1)) {
        if (/^(title|desc|description|voice|vc|reminders|alerts?|ping|roles?|when|time)\b/i.test(piece)) continue;
        const trial = parseWhen(piece.split(/\s+/));
        if (trial && trial > Date.now() - 60_000) {
          opts.whenText = piece;
          break;
        }
      }
    }
    const patch = {};
    const changed = [];
    if (opts.title) {
      patch.title = opts.title;
      changed.push(`title: **${opts.title}**`);
    }
    if (opts.description != null && opts.description !== '') {
      patch.description = opts.description;
      changed.push('description updated');
    }
    if (opts.whenText) {
      const when = parseWhen(opts.whenText.split(/\s+/));
      if (!when || when < Date.now() - 60_000) {
        await message.reply('Could not parse that time.');
        return;
      }
      patch.startAt = when;
      patch.sentReminders = {};
      patch.sentStart = null;
      patch.status = 'scheduled';
      changed.push(`when: **${formatWhen(when)}**`);
    }
    if (opts.voiceChannelId || opts.voiceChannelName) {
      let voiceId = opts.voiceChannelId;
      if (!voiceId && opts.voiceChannelName) {
        voiceId = await resolveChannelRef(guild, {name: opts.voiceChannelName});
      }
      if (voiceId) {
        const check = await requireGuildChannel(client, voiceId, message.guildId, 'voice');
        if (!check.ok) {
          await message.reply(check.error);
          return;
        }
        const voiceCh = await client.channels.fetch(voiceId).catch(() => null);
        if (!isGuildVoiceOrStageChannel(voiceCh, message.guildId)) {
          await message.reply('`voice:` must be a voice or stage channel in this community.');
          return;
        }
        patch.voiceChannelId = voiceId;
        changed.push(`voice: <#${voiceId}>`);
      }
    }
    if (opts.announceChannelId || opts.announceChannelName) {
      let announceId = opts.announceChannelId;
      if (!announceId && opts.announceChannelName) {
        announceId = await resolveChannelRef(guild, {name: opts.announceChannelName});
      }
      if (announceId) {
        const check = await requireGuildChannel(client, announceId, message.guildId, 'reminders');
        if (!check.ok) {
          await message.reply(check.error);
          return;
        }
        patch.announceChannelId = announceId;
        changed.push(`reminders: <#${announceId}>`);
      }
    }
    if (opts.remindMinutesOpt || opts.remindAtStartOpt != null) {
      if (opts.remindMinutesOpt) {
        const startMs = patch.startAt || existing.startAt;
        patch.remindMinutes = opts.remindMinutesOpt.filter((mins) => startMs - mins * 60_000 > Date.now());
        changed.push('alerts updated');
      }
      if (opts.remindAtStartOpt != null) {
        patch.remindAtStart = !!opts.remindAtStartOpt;
      }
      patch.sentReminders = {};
      patch.sentStart = null;
    }
    const pingProvided = opts.pingRoleNames?.length || opts.pingRoleIds?.length || opts.pingUserIds?.length;
    if (pingProvided) {
      const resolved = await resolvePingRoles(guild, opts);
      if (resolved.missing.length) {
        await message.reply(`Could not find role(s): ${resolved.missing.map((n) => `**${n}**`).join(', ')}.`);
        return;
      }
      patch.pingRoleIds = resolved.pingRoleIds;
      patch.pingLabels = resolved.pingLabels;
      patch.pingEveryone = !!resolved.pingEveryone;
      patch.pingHere = !!resolved.pingHere;
      patch.pingUserIds = resolved.pingUserIds;
      changed.push(`ping: ${formatPingLabelsSafe(resolved) || '_(none)_'}`);
    }
    if (!changed.length) {
      await message.reply('No changes detected.');
      return;
    }
    const updated = updateEvent(id, {...patch, updatedAt: Date.now(), updatedBy: message.author.id});
    let gatherNote = '';
    if (gatherConfigured()) {
      const sync = await syncEventToGather(updated);
      if (sync.ok) {
        updateEvent(id, {gatherEventId: sync.gatherEventId, gatherUrl: sync.gatherUrl});
        const calUrl = await calendarUrlForDisplay(sync.gatherUrl);
        gatherNote = calUrl ? `\nCalendar: ${calUrl}` : '';
      } else if (!sync.skipped) {
        gatherNote = `\n_(Calendar sync failed: ${sync.error})_`;
      }
    }
    await message.reply({
      content: `Updated event \`#${id}\`.\n${changed.map((c) => `· ${c}`).join('\n')}${gatherNote}`,
      allowedMentions: NO_PING_MENTIONS,
    });
    return;
  }

  if (sub === 'schedule') {
    if (!message.guildId) {
      await message.reply('Schedule events inside a community channel.');
      return;
    }
    const joined = rest.join(' ');
    const pieces = joined.split('|').map((s) => s.trim()).filter(Boolean);
    if (!pieces.length) {
      await message.reply(
        `Usage: \`${PREFIX}event schedule <when> | title:Name | desc:Details | ping:Role\``,
      );
      return;
    }
    const firstIsWhen = !/^(title|desc|description|voice|vc|reminders|alerts?|ping|roles?|mention|when|time)\b/i.test(pieces[0]);
    let opts = parseEventOptions(firstIsWhen ? pieces.slice(1) : pieces);
    let whenText = opts.whenText || (firstIsWhen ? pieces[0] : '');
    let when = null;
    let timeUncertain = false;
    if (whenText) {
      const extracted = extractWhenFromText(whenText, '', {baseMs: Date.now()});
      if (extracted?.ms && extracted.ms > Date.now() - 60_000) {
        when = extracted.ms;
        timeUncertain = Boolean(extracted.uncertain);
      } else {
        when = parseWhen(whenText.split(/\s+/));
        if (when && when > Date.now() - 60_000) {
          // Date-only phrases parse as noon — treat as uncertain so we ask in the ping reply.
          const dateOnly = parseDateOnly(whenText);
          const hasClock =
            parseTimeFragment(whenText) != null ||
            /\b\d{1,2}\s*(am|pm)\b/i.test(whenText) ||
            /\b\d{1,2}:\d{2}\b/.test(whenText) ||
            /\b(tonight|today|tomorrow)\b/i.test(whenText);
          if (dateOnly && !hasClock) timeUncertain = true;
        } else {
          when = null;
        }
      }
    }
    // Missing/unparseable when is OK — ask in the same reply as the ping confirm.
    const awaitingWhen = !when;
    if (!opts.title) {
      await message.reply('Please include `title:Name`.');
      return;
    }
    const guild = await client.guilds.fetch(message.guildId).catch(() => null);
    if (!guild) {
      await message.reply('Could not load this community.');
      return;
    }
    if (!opts.announceChannelId && opts.announceChannelName) {
      opts.announceChannelId = await resolveChannelRef(guild, {name: opts.announceChannelName});
    }
    if (!opts.voiceChannelId && opts.voiceChannelName) {
      opts.voiceChannelId = await resolveChannelRef(guild, {name: opts.voiceChannelName});
    }
    if (opts.voiceChannelId) {
      const voiceCh = await client.channels.fetch(opts.voiceChannelId).catch(() => null);
      if (!isGuildVoiceOrStageChannel(voiceCh, message.guildId)) {
        await message.reply('`voice:` must be a voice or stage channel (location only — events are not recorded).');
        return;
      }
    }
    if (opts.announceChannelName && !opts.announceChannelId) {
      await message.reply(`Could not find reminders channel **#${opts.announceChannelName}**.`);
      return;
    }
    const announceId = opts.announceChannelId || message.channelId;
    {
      const check = await requireGuildChannel(client, announceId, message.guildId, 'reminders');
      if (!check.ok) {
        await message.reply(check.error);
        return;
      }
    }
    const resolved = await resolvePingRoles(guild, opts);
    if (resolved.missing.length) {
      await message.reply(
        `Could not find role(s): ${resolved.missing.map((n) => `**${n}**`).join(', ')}.`,
      );
      return;
    }
    const now = Date.now();
    const event = addEvent({
      id: newId(),
      title: opts.title,
      description: opts.description || '',
      startAt: when,
      awaitingWhen,
      timeUncertain,
      guildId: message.guildId,
      channelId: message.channelId,
      announceChannelId: announceId,
      voiceChannelId: opts.voiceChannelId || null,
      pingRoleIds: resolved.pingRoleIds,
      pingLabels: resolved.pingLabels,
      pingEveryone: !!resolved.pingEveryone,
      pingHere: !!resolved.pingHere,
      pingUserIds: resolved.pingUserIds,
      createdBy: message.author.id,
      mention: `<@${message.author.id}>`,
      status: 'pending_announce',
      awaitingPingFrom: message.author.id,
      awaitingPingUntil: now + PING_ASK_MS,
      awaitingPingChannelId: message.channelId,
      remindMinutes: when ? defaultRemindMinutes(when, opts) : [],
      // Preserve custom alerts: until startAt is known, remindMinutes may be empty.
      remindMinutesOpt: opts.remindMinutesOpt?.length ? opts.remindMinutesOpt : null,
      remindAtStart: opts.remindAtStartOpt == null ? true : !!opts.remindAtStartOpt,
      sentReminders: {},
      createdAt: now,
    });

    let gatherNote = '';
    if (gatherConfigured() && when && !awaitingWhen) {
      const sync = await syncEventToGather(event);
      if (sync.ok) {
        updateEvent(event.id, {gatherEventId: sync.gatherEventId, gatherUrl: sync.gatherUrl});
        event.gatherEventId = sync.gatherEventId;
        event.gatherUrl = sync.gatherUrl;
        const calUrl = await calendarUrlForDisplay(sync.gatherUrl);
        gatherNote = calUrl ? ` Calendar: ${calUrl}.` : '';
      } else if (!sync.skipped) {
        gatherNote = ` _(Calendar sync failed: ${sync.error})_`;
      }
    }

    // Reply to the schedule command so Fluxer notifies the creator about the when/ping ask.
    const whenLine = awaitingWhen
      ? `Scheduled event \`#${event.id}\` **${event.title}** (start time TBD).`
      : `Scheduled event \`#${event.id}\` **${event.title}** for **${formatWhen(event.startAt)}**.`;
    const askMsg = await message.reply({
      content:
        whenLine +
        (opts.voiceChannelId ? ` Voice (location): <#${opts.voiceChannelId}>.` : '') +
        gatherNote +
        `\n\n${buildPingAskContent(event)}`,
      allowedMentions: REPLY_NOTIFY_MENTIONS,
      ping: true,
    });
    if (askMsg?.id) {
      updateEvent(event.id, {awaitingPingAskMessageId: String(askMsg.id)});
    }
    return;
  }

  await message.reply(`Unknown event command. Try \`${PREFIX}event help\`.`);
}
