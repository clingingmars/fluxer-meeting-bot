/** Join and start recording when a qualified person is in the meeting voice channel. */

import {startRecording, getActive} from './recorder.js';
import {getMeeting, listMeetings, updateMeeting} from './store.js';
import {postToAnnounceChannel} from './channelPost.js';
import {NO_PING_MENTIONS} from './mentions.js';
import {usersInChannel} from './voicePresence.js';
import {isGuildVoiceOrStageChannel} from './voiceChannels.js';
import {inAutoStartWindow, userTriggersAutoStart} from './autostartRules.js';
import {syncAutoStopForSession} from './autostop.js';

export {inAutoStartWindow, userTriggersAutoStart, AUTO_START_EARLY_MS} from './autostartRules.js';

const starting = new Set();

async function memberRoleIds(client, guildId, userId) {
  const guild = await client.guilds.fetch(guildId).catch(() => null);
  if (!guild?.members?.resolve) return {roleIds: [], bot: false};
  const member = await guild.members.resolve(String(userId)).catch(() => null);
  if (!member) return {roleIds: [], bot: false};
  return {
    roleIds: member.roles?.roleIds ? [...member.roles.roleIds] : [],
    bot: Boolean(member.user?.bot),
  };
}

async function qualifiedUserInChannel(client, meeting, preferredUserId = null) {
  const botId = client.user?.id ? String(client.user.id) : null;
  const present = usersInChannel(meeting.guildId, meeting.voiceChannelId)
    .map(String)
    .filter((id) => id && id !== botId);
  const ordered = [];
  if (preferredUserId && present.includes(String(preferredUserId))) ordered.push(String(preferredUserId));
  for (const id of present) {
    if (!ordered.includes(id)) ordered.push(id);
  }
  for (const id of ordered) {
    const member = await memberRoleIds(client, meeting.guildId, id);
    if (member.bot) continue;
    if (userTriggersAutoStart(meeting, id, member.roleIds)) return id;
  }
  return null;
}

async function announceAutoStart(client, meeting, userId) {
  const notes = meeting.notesChannelId ? ` Notes → <#${meeting.notesChannelId}>.` : '';
  const content =
    `🎙️ **Recording started:** “${meeting.title}”\n` +
    `<@${userId}> is in <#${meeting.voiceChannelId}>, so this meeting is being recorded.` +
    `${notes}\n` +
    `Run \`!meeting stop\` when it is over (or leave the voice channel empty for 5 minutes).`;
  const result = await postToAnnounceChannel(client, meeting, {
    content,
    allowedMentions: {...NO_PING_MENTIONS, users: [String(userId)]},
    postName: `Recording: ${meeting.title}`,
    pin: true,
  });
  if (!result.ok) console.error('auto-start announce failed', meeting.id, result.error);
  else if (result.threadId && result.threadId !== meeting.announceThreadId) {
    updateMeeting(meeting.id, {announceThreadId: result.threadId});
  }
}

/**
 * Start recording when a qualified person is already in the meeting voice channel
 * during the early window. Returns true when recording begins.
 */
export async function maybeAutoStart(client, meeting, preferredUserId = null) {
  if (!inAutoStartWindow(meeting)) return false;
  if (getActive(meeting.guildId)) return false;
  if (starting.has(meeting.id)) return false;

  const userId = await qualifiedUserInChannel(client, meeting, preferredUserId);
  if (!userId) return false;

  starting.add(meeting.id);
  try {
    const fresh = getMeeting(meeting.id);
    if (!fresh || !inAutoStartWindow(fresh) || getActive(fresh.guildId)) return false;
    const channel = await client.channels.fetch(fresh.voiceChannelId).catch(() => null);
    if (!channel) {
      console.error('auto-start voice channel missing', fresh.id, fresh.voiceChannelId);
      return false;
    }
    if (!isGuildVoiceOrStageChannel(channel, fresh.guildId)) {
      console.error('auto-start channel is not voice/stage in guild', fresh.id, fresh.voiceChannelId);
      return false;
    }
    const session = await startRecording({
      client,
      message: {
        guildId: fresh.guildId,
        channelId: fresh.announceChannelId || fresh.channelId || fresh.notesChannelId,
        author: {id: userId},
      },
      channel,
      notesChannelId: fresh.notesChannelId || fresh.announceChannelId || fresh.channelId,
      title: fresh.title || 'Voice meeting',
      meetingId: fresh.id,
    });
    updateMeeting(fresh.id, {
      status: 'recording',
      suppressAlerts: true,
      sentStart: Date.now(),
      recordingStartedAt: Date.now(),
      recordingStartedBy: userId,
    });
    await syncAutoStopForSession(client, session);
    await announceAutoStart(client, fresh, userId);
    console.log('auto-started', fresh.id, 'because', userId);
    return true;
  } catch (err) {
    console.error('auto-start failed', meeting.id, err);
    return false;
  } finally {
    starting.delete(meeting.id);
  }
}

/** Someone joined or moved into a channel. Start a matching meeting if they qualify. */
export async function maybeAutoStartFromVoice(client, {guildId, userId, channelId}) {
  if (!guildId || !userId || !channelId) return false;
  if (client.user?.id && String(userId) === String(client.user.id)) return false;
  const matches = listMeetings()
    .filter((meeting) => meeting.guildId === guildId && String(meeting.voiceChannelId) === String(channelId))
    .filter((meeting) => inAutoStartWindow(meeting))
    .sort((a, b) => a.startAt - b.startAt);
  for (const meeting of matches) {
    const started = await maybeAutoStart(client, meeting, userId);
    if (started) return true;
  }
  return false;
}
