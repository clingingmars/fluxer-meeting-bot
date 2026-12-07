/** Stop recording when the meeting voice channel stays empty of humans. */

import {getActive, listActive, stopRecording} from './recorder.js';
import {usersInChannel} from './voicePresence.js';
import {AUTO_STOP_EMPTY_MS, humansPresent, shouldAutoStop} from './autostopRules.js';
import {finalizeRecordingSession} from './finishRecording.js';
import {getMeeting} from './store.js';
import {NO_PING_MENTIONS} from './mentions.js';

export {AUTO_STOP_EMPTY_MS, humansPresent, shouldAutoStop} from './autostopRules.js';

/** @type {Map<string, number>} */
const emptySinceByGuild = new Map();
/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const timers = new Map();
/** @type {Set<string>} */
const stopping = new Set();

function botId(client) {
  return client?.user?.id ? String(client.user.id) : null;
}

function emptyMinutesLabel(ms = AUTO_STOP_EMPTY_MS) {
  const minutes = Math.round(Number(ms) / 60_000);
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

export function clearAutoStop(guildId) {
  if (guildId == null) return;
  const id = String(guildId);
  emptySinceByGuild.delete(id);
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
}

function isRecordingChannelEmpty(client, session) {
  if (!session?.guildId || !session.channelId) return false;
  const present = usersInChannel(session.guildId, session.channelId);
  return !humansPresent(present, botId(client));
}

function armAutoStop(client, guildId) {
  const id = String(guildId);
  if (stopping.has(id)) return;
  if (!emptySinceByGuild.has(id)) emptySinceByGuild.set(id, Date.now());
  if (timers.has(id)) return;
  const since = emptySinceByGuild.get(id);
  const wait = Math.max(0, AUTO_STOP_EMPTY_MS - (Date.now() - since));
  const timer = setTimeout(() => {
    timers.delete(id);
    maybeAutoStop(client, id).catch((err) => console.error('auto-stop timer', err));
  }, wait);
  timers.set(id, timer);
}

/** Arm or clear the empty-channel timer for one active recording. */
export function syncAutoStopForSession(client, session) {
  if (!session?.guildId) return;
  const id = String(session.guildId);
  if (stopping.has(id) || session.stopRequested) return;
  if (isRecordingChannelEmpty(client, session)) armAutoStop(client, id);
  else clearAutoStop(id);
}

/** Re-check active recordings after a voice join/leave/sync. */
export function onVoicePresenceChange(client, {guildId} = {}) {
  if (guildId) {
    const session = getActive(guildId);
    if (session) syncAutoStopForSession(client, session);
    return;
  }
  for (const session of listActive()) syncAutoStopForSession(client, session);
}

async function notifyChannel(client, channelId, content) {
  if (!channelId) return false;
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.send) return false;
  await channel.send({content, allowedMentions: NO_PING_MENTIONS});
  return true;
}

/**
 * Prefer the existing meeting thread or notes/text channel.
 * Never create a new forum post for stop status (that would steal announceThreadId).
 */
async function makeNotifier(client, session) {
  return async (content) => {
    const meeting = session.meetingId ? getMeeting(session.meetingId) : null;
    if (meeting?.announceThreadId) {
      const thread = await client.channels.fetch(meeting.announceThreadId).catch(() => null);
      if (thread?.send) {
        await thread.send({content, allowedMentions: NO_PING_MENTIONS});
        return;
      }
    }
    const fallbackIds = [
      session.notesChannelId,
      session.textChannelId,
      meeting?.announceChannelId,
      meeting?.notesChannelId,
      meeting?.channelId,
    ].filter(Boolean);
    for (const channelId of fallbackIds) {
      if (await notifyChannel(client, channelId, content)) return;
    }
    console.error('auto-stop notify failed: no channel', session.guildId);
  };
}

/**
 * Stop an active recording after the empty-channel grace period.
 * Returns true when a stop was performed.
 */
export async function maybeAutoStop(client, guildId) {
  const id = String(guildId);
  if (stopping.has(id)) return false;
  const session = getActive(id);
  if (!session) {
    clearAutoStop(id);
    return false;
  }
  if (session.rejoining) {
    // Let rejoin finish; scheduler/timer can retry while emptySince stays set.
    return false;
  }
  if (!isRecordingChannelEmpty(client, session)) {
    clearAutoStop(id);
    return false;
  }
  const emptySince = emptySinceByGuild.get(id);
  if (!shouldAutoStop({emptySince})) return false;

  stopping.add(id);
  clearAutoStop(id);
  try {
    const stopped = await stopRecording(id);
    if (!stopped) return false;

    const notify = await makeNotifier(client, stopped);
    try {
      await notify(
        `⏹️ **Recording stopped:** “${stopped.title || 'Voice meeting'}”\n` +
          `No one was in <#${stopped.channelId}> for **${emptyMinutesLabel()}**, so recording ended. Processing notes…`,
      );
    } catch (err) {
      console.error('auto-stop announce failed', id, err);
    }
    await finalizeRecordingSession(client, stopped, {notify});
    console.log('auto-stopped', id, 'empty voice channel');
    return true;
  } catch (err) {
    console.error('auto-stop failed', id, err);
    return false;
  } finally {
    stopping.delete(id);
  }
}

/** Scheduler safety net: arm timers and stop any sessions past the grace period. */
export async function checkAutoStops(client) {
  for (const session of listActive()) {
    syncAutoStopForSession(client, session);
    const id = String(session.guildId);
    if (shouldAutoStop({emptySince: emptySinceByGuild.get(id)})) {
      await maybeAutoStop(client, id);
    }
  }
}
