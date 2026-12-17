import {Client, Events, parsePrefixCommand} from '@fluxerjs/core';
import {randomBytes} from 'node:crypto';
import {startRecording, stopRecording, rejoinRecording, getActive} from './recorder.js';
import {addMeeting, getMeeting, listMeetings, removeMeeting, updateMeeting} from './store.js';
import {formatWhen, parseWhen} from './time.js';
import {startScheduler, announceScheduled} from './scheduler.js';
import {parseScheduleOptions, parseStartOptions, parseRemindOffsets, resolvePingRoles, resolveChannelRef, formatMeetingOptions, formatPingLabelsSafe, NO_PING_MENTIONS} from './mentions.js';
import {canManageMeeting, canStopRecording} from './permissions.js';
import {applyTemplate, listTemplates, resolveTemplateKey, formatTemplateSummary, getTemplate} from './templates.js';
import {
  noteVoiceState,
  replaceGuildVoiceStates,
  replaceStageChannelVoiceStates,
  voiceChannelFor,
} from './voicePresence.js';
import {isGuildVoiceOrStageChannel} from './voiceChannels.js';
import {maybeAutoStartFromVoice} from './autostart.js';
import {clearAutoStop, onVoicePresenceChange, syncAutoStopForSession} from './autostop.js';
import {finalizeRecordingSession} from './finishRecording.js';
import {handleEventCommand} from './eventCommands.js';
import {calendarUrlForDisplay, calendarUrlVerified, cancelGatherEvent, gatherConfigured, syncMeetingToGather} from './gather.js';
import {onThreadCreate, backfillWatchedForums, watchedForumIds} from './forumEvents.js';
import {eventsEnabledGlobally} from './eventSettings.js';
import {handlePendingPingReply} from './eventPingAsk.js';

const PREFIX = process.env.BOT_PREFIX || '!';
const CMD = (process.env.COMMAND_NAME || 'meeting').toLowerCase();
const INSTANCE = process.env.FLUXER_INSTANCE_URL;
const TOKEN = process.env.FLUXER_BOT_TOKEN;

if (!INSTANCE) {
  console.error('FLUXER_INSTANCE_URL is required');
  process.exit(1);
}
if (!TOKEN) {
  console.error('FLUXER_BOT_TOKEN is required');
  process.exit(1);
}

const HELP = `**Fluxer Event Bot — meetings**
Records voice meetings (and **stage** channels), saves **Word (.docx)** notes, schedules reminders, and syncs **title + time** to the community calendar (Gather).

Calendar-only events (description, role pings, RSVP, no recording): \`${PREFIX}event help\`

**Record a meeting**
1. Join a voice or stage channel.
2. Run \`${PREFIX}${CMD} start\` (optional: \`voice:#channel\` \`notes:#channel-or-forum\` \`title:Name\`).
3. Talk as usual (on a stage, speak as a **speaker** — audience audio is not recorded).
4. Run \`${PREFIX}${CMD} stop\` — notes go to the notes channel/forum as a Word doc. The transcript and summary name each speaker by their Fluxer account.
On a stage, the bot joins as a speaker when it can (\`MUTE_MEMBERS\` / stage moderator). If the stage is not live yet, it starts one using the meeting title.
Recording also stops on its own after **5 minutes** with no human speakers left (audience-only on a stage does not keep it going; the bot alone does not count).
If the bot leaves mid-meeting: \`${PREFIX}${CMD} rejoin\` (or run \`start\` again).
A scheduled meeting starts on its own when its creator, or someone with a role that meeting pings, is in its voice/stage channel. That begins up to **30 minutes** before the start time. \`!meeting stop\` still ends it.

**Schedule a meeting**
\`${PREFIX}${CMD} schedule <when> | title:Name | voice:#channel [| reminders:#text] [| notes:#notes] [| ping:Staff]\`

**Required:** time, \`title:Name\`, and \`voice:#channel\` (voice or stage)

Optional (any order):
• \`reminders:#text\` — schedule announcement + reminders channel (default: here)
• \`alerts:1h,15m\` — override alert offsets (default: \`7d,24h,12h,60m,15m\` + start; past offsets skipped; add \`nostart\` to skip start)
• \`notes:#text-or-forum\` — where the Word notes are posted after \`stop\` (channel mention or name; default: start/stop channel)
• \`ping:Staff\` — roles to ping on announce/reminders (plain role name, no @, so scheduling does not ping)
• \`template:name\` — apply a preset from \`data/templates.json\` (overrides still win)

Default alerts: **7d**, **24h**, **12h**, **60m**, **15m**, and **at start** (skipped if already past when scheduled).
**When examples:** \`in 30m\`, \`tomorrow 8pm\`, \`Saturday 8pm\`, \`December 6th 8 PM\`, \`12/6 8pm\`, \`Dec. 6 at 8 p.m.\`

**Example**
\`${PREFIX}${CMD} schedule tomorrow 3pm | title:Staff sync | reminders:#announcements | notes:#meeting-notes | ping:Staff | voice:#General\`
\`${PREFIX}${CMD} start notes:#meeting-notes title:Budget Review\`

**Templates**
• \`${PREFIX}${CMD} templates\` — list presets from \`data/templates.json\`
• \`${PREFIX}${CMD} schedule staff | December 6th 8 PM\` (if you defined a \`staff\` template)
• Or \`template:general\` mixed with other options

**Edit a meeting** (only include fields you want to change)
\`${PREFIX}${CMD} edit <id> | title:Name | voice:#channel | notes:#notes | reminders:#text | ping:Staff | when:tomorrow 3pm\`
Edit/cancel: meeting creator or a **manager role** (see \`MANAGER_ROLE_NAMES\`). Stop: who started recording, meeting creator, or a manager role.

**Other**
• \`${PREFIX}${CMD} list\` / \`${PREFIX}${CMD} status\` / \`${PREFIX}${CMD} rejoin\` / \`${PREFIX}${CMD} templates\` / \`${PREFIX}${CMD} cancel <id>\` / \`${PREFIX}${CMD} help\`
Alias: \`${PREFIX}meet …\` · Events: \`${PREFIX}event …\``;

function newId() {
  return randomBytes(3).toString('hex');
}

async function findUserVoiceChannel(client, guildId, userId, explicitChannelId = null) {
  if (explicitChannelId) {
    const ch = await client.channels.fetch(explicitChannelId).catch(() => null);
    if (isGuildVoiceOrStageChannel(ch, guildId)) return ch;
  }
  const tracked = voiceChannelFor(guildId, userId);
  if (tracked) {
    const ch = await client.channels.fetch(tracked).catch(() => null);
    if (isGuildVoiceOrStageChannel(ch, guildId)) return ch;
  }
  const guild = await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return null;
  const channels = guild.channels?.cache ? [...guild.channels.cache.values()] : [];
  for (const ch of channels) {
    if (!isGuildVoiceOrStageChannel(ch, guildId)) continue;
    const members = ch.members;
    if (members?.has?.(userId) || members?.cache?.has?.(userId)) return ch;
  }
  return null;
}

function extractChannelId(args) {
  for (const a of args) {
    const m = String(a).match(/(\d{16,22})/);
    if (m) return m[1];
  }
  return null;
}

const client = await Client.fromDiscovery(INSTANCE);
client.on('error', (err) => console.error('client error', err?.message || err));

function applyVoiceState(data) {
  const guildId = data.guild_id || data.guildId;
  const userId = data.user_id || data.userId || data.member?.user?.id;
  const channelId = data.channel_id || data.channelId || null;
  if (!guildId || !userId) return null;
  noteVoiceState(guildId, userId, channelId, data);
  return {guildId: String(guildId), userId: String(userId), channelId: channelId ? String(channelId) : null};
}

client.on(Events.VoiceStateUpdate, (data) => {
  try {
    const state = applyVoiceState(data);
    if (state?.channelId) {
      maybeAutoStartFromVoice(client, state).catch((err) => console.error('auto-start voice', err));
    }
    if (state?.guildId) {
      onVoicePresenceChange(client, {guildId: state.guildId}).catch((err) =>
        console.error('auto-stop voice', err),
      );
    }
  } catch (err) {
    console.error('voice state track error', err);
  }
});

client.on(Events.VoiceStatesSync, (data) => {
  try {
    const guildId = data.guildId || data.guild_id;
    replaceGuildVoiceStates(guildId, data.voiceStates || data.voice_states || []);
    if (guildId) {
      onVoicePresenceChange(client, {guildId: String(guildId)}).catch((err) =>
        console.error('auto-stop voice sync', err),
      );
    }
  } catch (err) {
    console.error('voice state sync error', err);
  }
});

client.on(Events.StageVoiceStatesSync, (data) => {
  try {
    const guildId = data.guildId || data.guild_id;
    const channelId = data.channelId || data.channel_id;
    replaceStageChannelVoiceStates(
      guildId,
      channelId,
      data.voiceStates || data.voice_states || [],
    );
    if (guildId) {
      onVoicePresenceChange(client, {guildId: String(guildId)}).catch((err) =>
        console.error('auto-stop stage sync', err),
      );
    }
  } catch (err) {
    console.error('stage voice sync error', err);
  }
});

function profileBio() {
  return `Meetings, calendar events, and notes. Try \`${PREFIX}event help\` or \`${PREFIX}${CMD} help\``;
}

/** Server profile line, same shape as the retention bot's bio. */
async function publishProfileBio() {
  const bio = profileBio();
  let guilds = client.guilds?.cache ? [...client.guilds.cache.values()] : [];
  if (!guilds.length && client.guilds?.fetch) {
    const fetched = await client.guilds.fetch().catch(() => null);
    if (fetched?.values) guilds = [...fetched.values()];
    else if (Array.isArray(fetched)) guilds = fetched;
  }
  for (const guild of guilds) {
    try {
      const me = await guild.members.fetchMe();
      if (me?.bio === bio) continue;
      await me.edit({bio});
      console.log('set member bio', guild.id);
    } catch (err) {
      console.error('member bio failed', guild?.id, err?.message || err);
    }
  }
}

client.on(Events.Ready, async () => {
  console.log(`Logged in as ${client.user?.username} (${client.user?.id})`);
  try {
    client.user?.setPresence?.({
      status: 'online',
      activities: [{ name: `${PREFIX}event help`, type: 0 }],
    });
  } catch (err) {
    console.error('setPresence failed', err);
  }
  try {
    const {publishBotGuildIds} = await import('./calendarGuilds.js');
    publishBotGuildIds(client);
  } catch (err) {
    console.error('calendar guilds publish failed', err);
  }
  publishProfileBio().catch((err) => console.error('profile bio failed', err));
  calendarUrlVerified().catch((err) => console.error('calendar url verify failed', err));
  startScheduler(client);
  if (eventsEnabledGlobally() && watchedForumIds().length) {
    setTimeout(() => {
      backfillWatchedForums(client)
        .then((s) => console.log('startup forum backfill', s))
        .catch((err) => console.error('startup forum backfill failed', err));
    }, 8_000);
  }
});

client.on(Events.ThreadCreate, (thread) => {
  if (!eventsEnabledGlobally()) return;
  onThreadCreate(client, thread).catch((err) => console.error('threadCreate handler', err));
});

client.on(Events.MessageCreate, async (message) => {
  try {
    if (message.author?.bot || !message.content) return;

    // Pending role-ping confirm for event RSVP announce (before command parse).
    try {
      if (await handlePendingPingReply(client, message)) return;
    } catch (err) {
      console.error('pending ping reply failed', err);
    }

    const parsed = parsePrefixCommand(message.content, PREFIX);
    if (!parsed) return;

    if (parsed.command === 'event') {
      const args = parsed.args;
      const sub = (args[0] || 'help').toLowerCase().replace(/:$/, '');
      const rest = args.slice(1);
      await handleEventCommand(client, message, sub, rest);
      return;
    }

    if (parsed.command !== CMD && parsed.command !== 'meet') return;

    const args = parsed.args;
    // Allow `!meeting schedule:` / `title:` glued forms on the subcommand token
    const sub = (args[0] || 'help').toLowerCase().replace(/:$/, '');
    const rest = args.slice(1);

    if (sub === 'help') {
      const parts = splitMessage(HELP);
      await message.reply({content: parts[0], allowedMentions: NO_PING_MENTIONS});
      for (const part of parts.slice(1)) {
        await message.channel.send({content: part, allowedMentions: NO_PING_MENTIONS});
      }
      return;
    }


    if (sub === 'templates' || sub === 'template') {
      const name = rest.join(' ').trim();
      if (name) {
        const tpl = getTemplate(name);
        if (!tpl) {
          await message.reply({
            content: `Unknown template **${name}**. Run \`${PREFIX}${CMD} templates\` to list them.`,
            allowedMentions: NO_PING_MENTIONS,
          });
          return;
        }
        const aliases = (tpl.aliases || []).length ? ` (aliases: ${(tpl.aliases || []).join(', ')})` : '';
        await message.reply({
          content: `**Template \`${tpl.key}\`** — ${tpl.label || tpl.key}${aliases}\n${formatTemplateSummary(tpl)}`,
          allowedMentions: NO_PING_MENTIONS,
        });
        return;
      }
      const rows = listTemplates();
      if (!rows.length) {
        await message.reply('No templates configured.');
        return;
      }
      const body = rows
        .map((tpl) => `• **\`${tpl.key}\`** — ${tpl.label || tpl.key}\n  ${formatTemplateSummary(tpl)}`)
        .join('\n');
      await message.reply({
        content:
          `**Meeting templates**\n${body}\n\n` +
          `Use: \`${PREFIX}${CMD} schedule staff | December 6th 8 PM\`\n` +
          `Overrides: \`${PREFIX}${CMD} schedule general | Dec 6 8pm | title:Town Hall\``,
        allowedMentions: NO_PING_MENTIONS,
      });
      return;
    }

    if (sub === 'status') {
      const rec = message.guildId ? getActive(message.guildId) : null;
      const upcomingMeetings = listMeetings()
        .filter((m) => ['scheduled', 'notified'].includes(m.status) && m.startAt > Date.now() - 60_000)
        .filter((m) => !message.guildId || m.guildId === message.guildId)
        .sort((a, b) => a.startAt - b.startAt)
        .slice(0, 8);
      const upcoming = upcomingMeetings.length
        ? upcomingMeetings.map((m) => {
            const opts = formatMeetingOptions(m, {multiline: true});
            return `• \`#${m.id}\` **${m.title}** — ${formatWhen(m.startAt)}\n${opts}`;
          }).join('\n\n')
        : '_None scheduled._';
      let recLine = 'Not recording.';
      if (rec) {
        const notes = rec.notesChannelId ? `<#${rec.notesChannelId}>` : `<#${rec.textChannelId}>`;
        recLine =
          `Recording **${rec.title || 'Voice meeting'}** in <#${rec.channelId}> since ${formatWhen(rec.startedAt)} (${rec.frames} frames)\n` +
          `  · notes: ${notes}` +
          (rec.meetingId ? `\n  · scheduled: \`#${rec.meetingId}\`` : '') +
          (rec.dropped ? `\n  · **DROPPED from VC** — run \`!meeting rejoin\`` : '');
      }
      await message.reply({
        content: `**Status**\n${recLine}\n\n**Upcoming**\n${upcoming}`,
        allowedMentions: NO_PING_MENTIONS,
      });
      return;
    }

    if (sub === 'list') {
      const upcoming = listMeetings()
        .filter((m) => ['scheduled', 'notified'].includes(m.status))
        .sort((a, b) => a.startAt - b.startAt)
        .slice(0, 15);
      if (!upcoming.length) {
        await message.reply('No upcoming meetings.');
        return;
      }
      const lines = upcoming.map((m) => {
        const opts = formatMeetingOptions(m);
        return `\`#${m.id}\` **${m.title}** — ${formatWhen(m.startAt)}\n  ${opts}`;
      });
      await message.reply({content: lines.join('\n'), allowedMentions: NO_PING_MENTIONS});
      return;
    }

    if (sub === 'cancel') {
      const id = (rest[0] || '').replace(/^#/, '');
      if (!id) {
        await message.reply(`Usage: \`${PREFIX}${CMD} cancel <id>\``);
        return;
      }
      const meeting = getMeeting(id);
      if (!meeting || meeting.status === 'cancelled') {
        await message.reply(`No meeting \`#${id}\`.`);
        return;
      }
      if (meeting.guildId && message.guildId && meeting.guildId !== message.guildId) {
        await message.reply('That meeting belongs to a different community.');
        return;
      }
      const guild = message.guildId ? await client.guilds.fetch(message.guildId).catch(() => null) : null;
      if (!(await canManageMeeting(guild, message.author.id, meeting))) {
        await message.reply('Only the meeting creator or a manager can cancel this meeting.');
        return;
      }
      if (meeting.gatherEventId && gatherConfigured()) {
        try {
          await cancelGatherEvent(meeting.gatherEventId);
        } catch (err) {
          console.error('gather cancel meeting failed', err);
        }
      }
      const ok = updateMeeting(id, {status: 'cancelled', updatedAt: Date.now()}) || removeMeeting(id);
      await message.reply(ok ? `Cancelled \`#${id}\`.` : `No meeting \`#${id}\`.`);
      return;
    }


    if (sub === 'edit') {
      if (!message.guildId) {
        await message.reply('Edit meetings inside a community channel.');
        return;
      }
      const joined = rest.join(' ');
      const pieces = joined.split('|').map((s) => s.trim()).filter(Boolean);
      const id = (pieces[0] || '').replace(/^#/, '');
      if (!id || pieces.length < 2) {
        await message.reply(
          `Usage: \`${PREFIX}${CMD} edit <id> | title:Name | voice:#VC | notes:#notes | reminders:#text | ping:Staff | when:tomorrow 3pm\`\n` +
            `Only include the options you want to change.`,
        );
        return;
      }
      const existing = getMeeting(id);
      if (!existing || !['scheduled', 'notified'].includes(existing.status)) {
        await message.reply(`No editable meeting \`#${id}\`.`);
        return;
      }
      if (existing.guildId && existing.guildId !== message.guildId) {
        await message.reply('That meeting belongs to a different community.');
        return;
      }
      const guildForPerms = await client.guilds.fetch(message.guildId).catch(() => null);
      if (!(await canManageMeeting(guildForPerms, message.author.id, existing))) {
        await message.reply('Only the meeting creator or a manager can edit this meeting.');
        return;
      }

      const opts = parseScheduleOptions(pieces.slice(1));
      // Allow a bare time segment without when: prefix
      if (!opts.whenText) {
        for (const piece of pieces.slice(1)) {
          if (/^(title|voice|vc|notes|note|docs?|minutes|reminders|alerts?|warn|offsets?|remindat|remindtimes|times|channel|announce|text|ping|roles?|mention|when|time)\b/i.test(piece)) continue;
          const trial = parseWhen(piece.split(/\s+/));
          if (trial && trial > Date.now() - 60_000) {
            opts.whenText = piece;
            break;
          }
        }
      }

      const guild = guildForPerms || await client.guilds.fetch(message.guildId).catch(() => null);
      if (!guild) {
        await message.reply('Could not load this community to resolve channels/roles.');
        return;
      }

      const patch = {};
      const changed = [];

      if (opts.title) {
        patch.title = opts.title;
        changed.push(`title: **${opts.title}**`);
      }
      if (opts.whenText) {
        const when = parseWhen(opts.whenText.split(/\s+/));
        if (!when || when < Date.now() - 60_000) {
          await message.reply('Could not parse that time (America/New_York). Try `when:tomorrow 3pm`.');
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
        if (!voiceId) {
          await message.reply(`Could not find voice/stage channel **#${opts.voiceChannelName || ''}**.`);
          return;
        }
        const voiceCh = await client.channels.fetch(voiceId).catch(() => null);
        if (!isGuildVoiceOrStageChannel(voiceCh, message.guildId)) {
          await message.reply('`voice:` must be a voice or **stage** channel in this community.');
          return;
        }
        patch.voiceChannelId = voiceId;
        changed.push(`voice: <#${voiceId}>`);
      }

      if (opts.notesChannelId || opts.notesChannelName) {
        let notesId = opts.notesChannelId;
        if (!notesId && opts.notesChannelName) {
          notesId = await resolveChannelRef(guild, {name: opts.notesChannelName});
        }
        if (!notesId) {
          await message.reply(`Could not find notes channel **#${opts.notesChannelName || ''}**.`);
          return;
        }
        patch.notesChannelId = notesId;
        changed.push(`notes: <#${notesId}>`);
      }

      if (opts.remindMinutesOpt || (opts.remindAtStartOpt !== null && opts.remindAtStartOpt !== undefined)) {
        if (opts.remindMinutesOpt) {
          const startMs = patch.startAt || existing.startAt;
          const filtered = opts.remindMinutesOpt.filter((mins) => startMs - mins * 60_000 > Date.now());
          patch.remindMinutes = filtered;
          changed.push(`alerts: ${filtered.map((n) => (n % 60 === 0 ? `${n/60}h` : `${n}m`)).join(', ') || '_(none left before start)_'}`);
        }
        if (opts.remindAtStartOpt !== null && opts.remindAtStartOpt !== undefined) {
          patch.remindAtStart = !!opts.remindAtStartOpt;
          changed.push(opts.remindAtStartOpt ? 'alerts include start' : 'alerts skip start');
        }
        patch.sentReminders = {};
        patch.sentStart = null;
        if (existing.status === 'notified') patch.status = 'scheduled';
      }

      if (opts.announceChannelId || opts.announceChannelName) {
        let announceId = opts.announceChannelId;
        if (!announceId && opts.announceChannelName) {
          announceId = await resolveChannelRef(guild, {name: opts.announceChannelName});
        }
        if (!announceId) {
          await message.reply(`Could not find reminders channel **#${opts.announceChannelName || ''}**.`);
          return;
        }
        patch.announceChannelId = announceId;
        changed.push(`reminders: <#${announceId}>`);
      }

      const pingProvided = (opts.pingRoleNames?.length || opts.pingRoleIds?.length || opts.pingUserIds?.length);
      if (pingProvided) {
        const resolved = await resolvePingRoles(guild, opts);
        if (resolved.missing.length) {
          await message.reply(
            `Could not find role(s): ${resolved.missing.map((n) => `**${n}**`).join(', ')}.`,
          );
          return;
        }
        patch.pingRoleIds = resolved.pingRoleIds;
        patch.pingLabels = resolved.pingLabels;
        patch.pingEveryone = !!resolved.pingEveryone;
        patch.pingHere = !!resolved.pingHere;
        patch.pingUserIds = resolved.pingUserIds;
        const safe = formatPingLabelsSafe({...resolved, pingLabels: resolved.pingLabels});
        changed.push(safe ? `ping: ${safe}` : 'ping: _(cleared)_');
      }

      if (!changed.length) {
        await message.reply('No changes detected. Include options like `title:`, `voice:`, `notes:`, `reminders:`, `alerts:`, `ping:`, or `when:`.');
        return;
      }

      const updated = updateMeeting(id, {...patch, updatedAt: Date.now(), updatedBy: message.author.id});
      let gatherNote = '';
      if (gatherConfigured()) {
        const sync = await syncMeetingToGather(updated);
        if (sync.ok) {
          updateMeeting(id, {gatherEventId: sync.gatherEventId, gatherUrl: sync.gatherUrl});
          const calUrl = await calendarUrlForDisplay(sync.gatherUrl);
          gatherNote = calUrl ? `\n  · calendar: ${calUrl}` : '';
        } else if (!sync.skipped) {
          gatherNote = `\n  · calendar sync failed: ${sync.error}`;
        }
      }
      const optsLine = formatMeetingOptions(updated, {multiline: true});
      await message.reply({
        content:
          `Updated \`#${updated.id}\` **${updated.title}**.\n` +
          `Changed:\n${changed.map((c) => `  · ${c}`).join('\n')}${gatherNote}\n` +
          `Current:\n${optsLine}`,
        allowedMentions: NO_PING_MENTIONS,
      });
      return;
    }

    if (sub === 'schedule') {
      if (!message.guildId) {
        await message.reply('Schedule meetings inside a community channel.');
        return;
      }
      const joined = rest.join(' ');
      let pieces = joined.split('|').map((s) => s.trim()).filter(Boolean);
      let templateHint = null;

      // Shorthand: !meeting schedule staff | Dec 6 8pm
      // or: !meeting schedule template:club | Dec 6 8pm
      if (pieces.length) {
        const firstTok = pieces[0].split(/\s+/)[0];
        const maybeTpl = resolveTemplateKey(firstTok) || resolveTemplateKey(pieces[0]);
        if (maybeTpl && !/^(title|voice|vc|notes|when|time|ping|reminders|alerts?|template|tpl)\b/i.test(pieces[0])) {
          templateHint = maybeTpl;
          const afterName = pieces[0].replace(/^\S+\s*/, '').trim();
          pieces = [...(afterName ? [afterName] : []), ...pieces.slice(1)];
        } else if (/^(template|tpl)\s*:/i.test(pieces[0])) {
          templateHint = pieces[0].replace(/^(template|tpl)\s*:\s*/i, '').trim();
          const after = pieces[0].replace(/^(template|tpl)\s*:\s*\S+\s*/i, '').trim();
          // if whole first piece was just template:name
          if (/^(template|tpl)\s*:\s*\S+$/i.test(pieces[0])) {
            pieces = pieces.slice(1);
          } else if (after && after !== pieces[0]) {
            pieces = [after, ...pieces.slice(1)];
          } else {
            pieces = pieces.slice(1);
          }
        }
      }

      if (pieces.length < 1) {
        await message.reply(
          `Usage: \`${PREFIX}${CMD} schedule <when> | title:Name | voice:#VC\`\n` +
            `Or with a template: \`${PREFIX}${CMD} schedule staff | December 6th 8 PM\`\n` +
            `List templates: \`${PREFIX}${CMD} templates\``,
        );
        return;
      }

      let opts = parseScheduleOptions(pieces);
      // When first piece is a bare time (no option keys), parseScheduleOptions ignores it —
      // keep classic "when | options..." shape as well.
      const firstIsWhen = !/^(title|voice|vc|notes|note|docs?|minutes|reminders|alerts?|warn|offsets?|remindat|remindtimes|times|channel|announce|text|ping|roles?|mention|when|time|template|tpl)\b/i.test(pieces[0]);
      if (firstIsWhen) {
        opts = parseScheduleOptions(pieces.slice(1));
      }
      if (templateHint && !opts.templateName) opts.templateName = templateHint;

      const tplName = opts.templateName || templateHint;
      let usedTemplate = null;
      if (tplName) {
        const applied = applyTemplate(opts, tplName);
        if (applied.missing && !applied.template) {
          await message.reply({
            content: `Unknown template **${tplName}**. Run \`${PREFIX}${CMD} templates\` to list them.`,
            allowedMentions: NO_PING_MENTIONS,
          });
          return;
        }
        opts = applied.opts;
        usedTemplate = applied.template;
      }

      let when = null;
      if (opts.whenText) {
        when = parseWhen(opts.whenText.split(/\s+/));
      }
      if (!when && firstIsWhen) {
        when = parseWhen(pieces[0].split(/\s+/));
      }
      // Template-first with when as second bare piece already handled via firstIsWhen on remaining pieces
      if (!when || when < Date.now() - 60_000) {
        await message.reply('Could not parse that time (America/New_York). Try `in 30m`, `today 4pm`, `Wed 2:30pm`, or `December 6th 8 PM`.');
        return;
      }

      let title = opts.title;
      if (!title) {
        const second = firstIsWhen ? (pieces[1] || '') : '';
        const looksNamed = /^(title|voice|vc|notes|note|docs?|minutes|reminders|alerts?|warn|offsets?|remindat|remindtimes|times|channel|announce|text|ping|roles?|mention|when|time|template|tpl)\b/i.test(second);
        if (second && !looksNamed) title = second;
      }
      if (!title) {
        await message.reply(`Please include a title, e.g. \`title:Staff sync\`, or use a template like \`${PREFIX}${CMD} schedule staff | Dec 6 8pm\`.`);
        return;
      }
      const guild = await client.guilds.fetch(message.guildId).catch(() => null);
      if (!guild) {
        await message.reply('Could not load this community to resolve channels/roles.');
        return;
      }
      if (!opts.voiceChannelId && opts.voiceChannelName) {
        opts.voiceChannelId = await resolveChannelRef(guild, {name: opts.voiceChannelName});
      }
      if (!opts.notesChannelId && opts.notesChannelName) {
        opts.notesChannelId = await resolveChannelRef(guild, {name: opts.notesChannelName});
      }
      if (!opts.announceChannelId && opts.announceChannelName) {
        opts.announceChannelId = await resolveChannelRef(guild, {name: opts.announceChannelName});
      }
      if (!opts.voiceChannelId) {
        const hint = opts.voiceChannelName
          ? `Could not find voice/stage channel **#${opts.voiceChannelName}**.`
          : 'Please include a voice or stage channel, e.g. voice:#General.';
        await message.reply(hint);
        return;
      }
      {
        const voiceCh = await client.channels.fetch(opts.voiceChannelId).catch(() => null);
        if (!isGuildVoiceOrStageChannel(voiceCh, message.guildId)) {
          await message.reply('`voice:` must be a voice or **stage** channel in this community.');
          return;
        }
      }
      if (opts.notesChannelName && !opts.notesChannelId) {
        await message.reply(`Could not find notes channel **#${opts.notesChannelName}**. Check the name and try again.`);
        return;
      }
      if (opts.announceChannelName && !opts.announceChannelId) {
        await message.reply(`Could not find reminders channel **#${opts.announceChannelName}**. Check the name and try again.`);
        return;
      }
      const announceId = opts.announceChannelId || message.channelId;
      const resolved = await resolvePingRoles(guild, opts);
      if (resolved.missing.length) {
        await message.reply(
          `Could not find role(s): ${resolved.missing.map((n) => `**${n}**`).join(', ')}. ` +
            `Try the exact role name (e.g. \`ping:Staff\`) — no \`@\` needed.`,
        );
        return;
      }
      const meeting = addMeeting({
        id: newId(),
        title,
        startAt: when,
        guildId: message.guildId,
        channelId: message.channelId,
        announceChannelId: announceId,
        notesChannelId: opts.notesChannelId || null,
        voiceChannelId: opts.voiceChannelId,
        pingRoleIds: resolved.pingRoleIds,
        pingLabels: resolved.pingLabels,
        pingEveryone: !!resolved.pingEveryone,
        pingHere: !!resolved.pingHere,
        pingUserIds: resolved.pingUserIds,
        createdBy: message.author.id,
        mention: `<@${message.author.id}>`,
        status: 'scheduled',
        remindMinutes: (() => {
          const raw = opts.remindMinutesOpt?.length
            ? opts.remindMinutesOpt
            : (process.env.DEFAULT_REMIND_MINUTES || '10080,1440,720,60,15').split(',').map(Number).filter(Boolean);
          // Drop alerts whose fire time is already past (or now) when scheduling
          return raw.filter((mins) => when - mins * 60_000 > Date.now());
        })(),
        remindAtStart: opts.remindAtStartOpt === null || opts.remindAtStartOpt === undefined
          ? true
          : !!opts.remindAtStartOpt,
        sentReminders: {},
        createdAt: Date.now(),
      });

      let gatherNote = '';
      if (gatherConfigured()) {
        const sync = await syncMeetingToGather(meeting);
        if (sync.ok) {
          updateMeeting(meeting.id, {gatherEventId: sync.gatherEventId, gatherUrl: sync.gatherUrl});
          meeting.gatherEventId = sync.gatherEventId;
          meeting.gatherUrl = sync.gatherUrl;
          const calUrl = await calendarUrlForDisplay(sync.gatherUrl);
          gatherNote = calUrl ? ` Calendar: ${calUrl}.` : '';
        } else if (!sync.skipped) {
          gatherNote = ` _(Calendar sync failed: ${sync.error})_`;
        }
      }

      let announced = false;
      try {
        announced = await announceScheduled(client, meeting);
      } catch (err) {
        console.error('announce failed', err);
      }

      const safePing = formatPingLabelsSafe({
        pingLabels: resolved.pingLabels,
        pingEveryone: resolved.pingEveryone,
        pingHere: resolved.pingHere,
      });
      const pingNote = safePing ? ` Ping: ${safePing} (notified on reminders only).` : '';
      const chNote = announceId !== message.channelId
        ? ` Reminders/announcements in <#${announceId}>.`
        : ' Reminders/announcements in this channel.';
      const notesNote = meeting.notesChannelId
        ? ` Notes: <#${meeting.notesChannelId}>.`
        : ' Notes go to the channel where you run start/stop (or pass `notes:#channel`).';
      const alertBits = (meeting.remindMinutes || []).map((n) => (n % 60 === 0 ? `${n/60}h` : `${n}m`));
      if (meeting.remindAtStart !== false) alertBits.push('start');
      const alertsNote = alertBits.length ? ` Alerts: ${alertBits.join(', ')}.` : '';
      const tplNote = usedTemplate ? ` Template: **${usedTemplate.key}**.` : '';
      await message.reply({
        content:
          `Scheduled \`#${meeting.id}\` **${meeting.title}** for **${formatWhen(meeting.startAt)}**.` +
          ` Voice: <#${opts.voiceChannelId}>.` +
          chNote +
          notesNote +
          alertsNote +
          pingNote +
          tplNote +
          gatherNote +
          ' Recording starts on its own if you, or someone with a pinged role, are in that voice channel from 30 minutes before the start time.' +
          (announced ? '' : '\n_(Could not post the schedule announcement — check bot permissions in that channel.)_'),
        allowedMentions: NO_PING_MENTIONS,
      });
      return;
    }

    if (sub === 'rejoin' || sub === 'reconnect' || sub === 'resume') {
      if (!message.guildId) {
        await message.reply('Use this in a community.');
        return;
      }
      const active = getActive(message.guildId);
      if (!active) {
        await message.reply('No active recording to rejoin. Use `!meeting start` first.');
        return;
      }
      const linked = active.meetingId ? getMeeting(active.meetingId) : null;
      const guild = await client.guilds.fetch(message.guildId).catch(() => null);
      if (!(await canStopRecording(guild, message.author.id, active, linked))) {
        await message.reply('Only the person who started recording, the meeting creator, or a manager can rejoin this meeting.');
        return;
      }
      const explicit = extractChannelId(rest);
      let voice = null;
      if (explicit) {
        voice = await client.channels.fetch(explicit).catch(() => null);
      }
      if (!voice) {
        voice = await findUserVoiceChannel(client, message.guildId, message.author.id, active.channelId);
      }
      await message.reply(`Rejoining <#${(voice || {id: active.channelId}).id}> for **${active.title || 'Voice meeting'}**…`);
      try {
        const session = await rejoinRecording(client, {guildId: message.guildId, channel: voice});
        await syncAutoStopForSession(client, session);
        await message.reply(`Back in <#${session.channelId}>. Recording continues — \`!meeting stop\` when done.`);
      } catch (err) {
        console.error(err);
        await message.reply(`Could not rejoin: ${err.message || err}`);
      }
      return;
    }

    if (sub === 'start') {
      if (!message.guildId) {
        await message.reply('Use this in a community.');
        return;
      }
      // Allow pipe-separated options too: start | notes:#x | title:Foo
      const startPieces = rest.join(' ').split('|').map((s) => s.trim()).filter(Boolean);
      const startArgs = startPieces.length > 1 ? startPieces : rest;
      let startOpts = parseStartOptions(startArgs);
      if (startOpts.templateName) {
        const applied = applyTemplate(startOpts, startOpts.templateName);
        if (applied.missing && !applied.template) {
          await message.reply({
            content: `Unknown template **${startOpts.templateName}**. Run \`${PREFIX}${CMD} templates\`.`,
            allowedMentions: NO_PING_MENTIONS,
          });
          return;
        }
        startOpts = applied.opts;
      }
      // Resolve template channel names for start
      if (startOpts.notesChannelName && !startOpts.notesChannelId && message.guildId) {
        const g = await client.guilds.fetch(message.guildId).catch(() => null);
        if (g) startOpts.notesChannelId = await resolveChannelRef(g, {name: startOpts.notesChannelName});
      }
      if (startOpts.voiceChannelName && !startOpts.voiceChannelId && message.guildId) {
        const g = await client.guilds.fetch(message.guildId).catch(() => null);
        if (g) startOpts.voiceChannelId = await resolveChannelRef(g, {name: startOpts.voiceChannelName});
      }
      const explicit = startOpts.voiceChannelId || extractChannelId(rest);
      const voice = await findUserVoiceChannel(client, message.guildId, message.author.id, explicit);
      if (!voice) {
        await message.reply('Join a voice or stage channel first (or pass `voice:#General`), then run `!meeting start`.');
        return;
      }

      // Prefer explicit notes; else inherit from a due/upcoming scheduled meeting in this guild
      let notesChannelId = startOpts.notesChannelId;
      let title = startOpts.title;
      let meetingId = null;
      const due = listMeetings()
        .filter((m) => m.guildId === message.guildId && ['scheduled', 'notified'].includes(m.status))
        .sort((a, b) => Math.abs(a.startAt - Date.now()) - Math.abs(b.startAt - Date.now()))[0];
      if (due && Math.abs(due.startAt - Date.now()) < 3 * 3600_000) {
        meetingId = due.id;
        if (!notesChannelId && due.notesChannelId) notesChannelId = due.notesChannelId;
        if (!title) title = due.title;
      }
      notesChannelId = notesChannelId || message.channelId;
      title = title || 'Voice meeting';

      await message.reply(
        `Joining <#${voice.id}> and recording **${title}**… notes → <#${notesChannelId}>. Say \`!meeting stop\` when done.`,
      );
      try {
        const session = await startRecording({client, message, channel: voice, notesChannelId, title, meetingId});
        if (meetingId) {
          // Stop schedule alerts — the meeting is already in progress
          updateMeeting(meetingId, {
            status: 'recording',
            suppressAlerts: true,
            sentStart: Date.now(),
            recordingStartedAt: Date.now(),
            recordingStartedBy: message.author.id,
          });
        }
        await syncAutoStopForSession(client, session);
      } catch (err) {
        console.error(err);
        await message.reply(`Could not start: ${err.message || err}`);
      }
      return;
    }

    if (sub === 'stop') {
      if (!message.guildId) return;
      const active = getActive(message.guildId);
      if (!active) {
        await message.reply('No active recording here.');
        return;
      }
      const linked = active.meetingId ? getMeeting(active.meetingId) : null;
      const guild = await client.guilds.fetch(message.guildId).catch(() => null);
      if (!(await canStopRecording(guild, message.author.id, active, linked))) {
        await message.reply('Only the person who started recording, the meeting creator, or a manager can stop this meeting.');
        return;
      }
      clearAutoStop(message.guildId);
      const session = await stopRecording(message.guildId);
      if (!session) {
        await message.reply('Recording is already stopping.');
        return;
      }
      await message.reply('Processing audio (transcribe → summarize)…');
      await finalizeRecordingSession(client, session, {
        notify: (content) => message.reply(content),
      });
      return;
    }

    await message.reply({content: HELP, allowedMentions: NO_PING_MENTIONS});
  } catch (err) {
    console.error('handler error', err);
    try { await message.reply('Something went wrong running that command.'); } catch {}
  }
});

function splitMessage(text, max = 1800) {
  if (text.length <= max) return [text];
  const parts = [];
  let rest = text;
  while (rest.length) {
    if (rest.length <= max) { parts.push(rest); break; }
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return parts;
}

await client.login(TOKEN);
