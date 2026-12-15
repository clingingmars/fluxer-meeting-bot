import {listMeetings, updateMeeting} from './store.js';
import {getActive} from './recorder.js';
import {formatWhen} from './time.js';
import {formatPings} from './mentions.js';
import {postToAnnounceChannel} from './channelPost.js';
import {maybeAutoStart} from './autostart.js';
import {checkAutoStops} from './autostop.js';
import {tickEvents} from './eventScheduler.js';
import {calendarUrlForDisplay, gatherPublicUrl} from './gather.js';

// 7d, 24h, 12h, 60m, 15m (minutes)
const DEFAULT_REMINDS = (process.env.DEFAULT_REMIND_MINUTES || '10080,1440,720,60,15')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0)
  .sort((a, b) => b - a);

async function meetingCalendarLine(meeting) {
  const url = await calendarUrlForDisplay(meeting.gatherUrl);
  return url ? `\nCalendar: ${url}` : '';
}

export function startScheduler(client) {
  const tick = async () => {
    await checkAutoStops(client);
    try {
      await tickEvents(client);
    } catch (err) {
      console.error('event scheduler tick failed', err);
    }

    const now = Date.now();
    const meetings = listMeetings();
    for (const meeting of meetings) {
      if (!['scheduled', 'notified'].includes(meeting.status)) continue;
      const startAt = meeting.startAt;
      if (!startAt) continue;

      // Recording already underway for this meeting — no more reminders / start pings
      const active = meeting.guildId ? getActive(meeting.guildId) : null;
      const recordingThis =
        meeting.status === 'recording' ||
        meeting.suppressAlerts ||
        (active?.meetingId && String(active.meetingId) === String(meeting.id));
      if (recordingThis) {
        if (!meeting.suppressAlerts || meeting.status === 'scheduled') {
          updateMeeting(meeting.id, {
            status: 'recording',
            suppressAlerts: true,
            sentStart: meeting.sentStart || now,
          });
        }
        continue;
      }

      if (await maybeAutoStart(client, meeting)) continue;

      if (now > startAt + 24 * 3600_000) {
        updateMeeting(meeting.id, {status: 'past'});
        continue;
      }
      if (meeting.status !== 'scheduled') continue;

      for (const minutes of meeting.remindMinutes || DEFAULT_REMINDS) {
        const key = `r${minutes}`;
        if (meeting.sentReminders?.[key]) continue;
        const remindAt = startAt - minutes * 60_000;
        // If the meeting was scheduled after this alert time already passed, skip it
        const createdAt = meeting.createdAt || meeting.updatedAt || 0;
        if (createdAt && remindAt <= createdAt) continue;
        if (now < remindAt) continue;
        if (now > startAt) continue;
        try {
          await sendReminder(client, meeting, minutes);
          updateMeeting(meeting.id, {
            sentReminders: {...(meeting.sentReminders || {}), [key]: now},
          });
        } catch (err) {
          console.error('reminder failed', meeting.id, err);
        }
      }

      if (meeting.remindAtStart !== false && !meeting.sentStart && now >= startAt && now < startAt + 5 * 60_000) {
        try {
          await sendStart(client, meeting);
          updateMeeting(meeting.id, {sentStart: now, status: 'notified'});
        } catch (err) {
          console.error('start ping failed', meeting.id, err);
        }
      }
    }
  };

  tick().catch(console.error);
  return setInterval(() => tick().catch(console.error), 20_000);
}

function formatAlertList(meeting) {
  const mins = [...(meeting.remindMinutes || [])].sort((a, b) => b - a);
  const bits = mins.map((n) => {
    if (n % (24 * 60) === 0) return `${n / (24 * 60)}d`;
    if (n % 60 === 0) return `${n / 60}h`;
    return `${n}m`;
  });
  if (meeting.remindAtStart !== false) bits.push('start');
  return bits.length ? bits.join(', ') : 'start';
}


function allowedMentionsFor(meeting) {
  const parse = [];
  if (meeting.pingEveryone || meeting.pingHere) parse.push('everyone');
  const everyoneId = meeting.guildId ? String(meeting.guildId) : null;
  const roles = (meeting.pingRoleIds || []).filter((id) => !everyoneId || String(id) !== everyoneId);
  const hasRoleOrMass = roles.length || meeting.pingEveryone || meeting.pingHere;
  return {
    parse,
    roles,
    users: meeting.pingUserIds?.length
      ? meeting.pingUserIds
      : (meeting.createdBy && !hasRoleOrMass ? [meeting.createdBy] : meeting.pingUserIds || []),
  };
}

async function sendReminder(client, meeting, minutes) {
  const who = formatPings(meeting);
  const vc = meeting.voiceChannelId ? ` Voice: <#${meeting.voiceChannelId}>.` : '';
  const content =
    `⏰ **Reminder:** “${meeting.title}” starts in **${minutes} min** (${formatWhen(meeting.startAt)}). ${who}${vc}` +
    (await meetingCalendarLine(meeting)) +
    `\nRecording starts on its own if the creator or a pinged role is in that voice channel (from 30 minutes before). Otherwise join and run \`!meeting start\`.`;
  const result = await postToAnnounceChannel(client, meeting, {
    content,
    allowedMentions: allowedMentionsFor(meeting),
    postName: `Reminder: ${meeting.title}`,
    pin: true,
  });
  if (!result.ok) throw new Error(result.error || 'reminder post failed');
  if (result.threadId && result.threadId !== meeting.announceThreadId) {
    updateMeeting(meeting.id, {announceThreadId: result.threadId});
    meeting.announceThreadId = result.threadId;
  }
}

async function sendStart(client, meeting) {
  const who = formatPings(meeting);
  const vc = meeting.voiceChannelId ? ` → <#${meeting.voiceChannelId}>` : '';
  const content =
    `🟢 **Meeting now:** “${meeting.title}”${vc}\n${who}` +
    (await meetingCalendarLine(meeting)) +
    `\nIf you created this meeting or have a pinged role, join the voice channel and recording starts on its own. Otherwise run \`!meeting start\` from that channel.`;
  const result = await postToAnnounceChannel(client, meeting, {
    content,
    allowedMentions: allowedMentionsFor(meeting),
    postName: `Now: ${meeting.title}`,
    pin: true,
  });
  if (!result.ok) throw new Error(result.error || 'start post failed');
  if (result.threadId && result.threadId !== meeting.announceThreadId) {
    updateMeeting(meeting.id, {announceThreadId: result.threadId});
    meeting.announceThreadId = result.threadId;
  }
}

export async function announceScheduled(client, meeting) {
  const who = formatPings(meeting);
  const vc = meeting.voiceChannelId ? `\nVoice: <#${meeting.voiceChannelId}>` : '';
  const notes = meeting.notesChannelId ? `\nNotes: <#${meeting.notesChannelId}>` : '';
  const [calLine, communityUrl] = await Promise.all([
    meetingCalendarLine(meeting),
    calendarUrlForDisplay(gatherPublicUrl()),
  ]);
  const content =
    `📅 **Meeting scheduled:** “${meeting.title}”\n` +
    `When: **${formatWhen(meeting.startAt)}**${vc}${notes}\n` +
    `${who}` +
    calLine +
    `\n_Alerts: ${formatAlertList(meeting)}._ · \`#${meeting.id}\`\n` +
    `_Recording starts on its own if the creator or a pinged role is in the voice channel, from 30 minutes before the start time._` +
    (calLine ? '' : (communityUrl ? `\n_Community calendar: ${communityUrl}_` : ''));
  const result = await postToAnnounceChannel(client, meeting, {
    content,
    allowedMentions: allowedMentionsFor(meeting),
    postName: meeting.title || 'Meeting scheduled',
    pin: true,
  });
  if (!result.ok) {
    console.error('announce failed', meeting.id, result.error);
    return false;
  }
  if (result.threadId) {
    updateMeeting(meeting.id, {announceThreadId: result.threadId});
    meeting.announceThreadId = result.threadId;
  }
  return true;
}
