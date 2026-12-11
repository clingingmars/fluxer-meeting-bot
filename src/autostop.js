/** Stop recording when the meeting voice channel stays empty of humans. */

import {getActive, listActive, stopRecording} from './recorder.js';
import {speakersInChannel} from './voicePresence.js';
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

function botSelfId(client) {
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

function sessionStillRecording(session) {
  if (!session?.guildId) return false;
  if (session.stopRequested || session.rejoining) return false;
  return getActive(session.guildId) === session;
}

/**
 * Resolve bot vs human for present users, re-snapshotting presence after awaits
 * so a join/leave during member lookups cannot arm or stop from a stale view.
 */
async function isRecordingChannelEmpty(client, session) {
  if (!session?.guildId || !session.channelId) return false;

  /** @type {Map<string, boolean>} */
  const classified = new Map();
  const self = botSelfId(client);
  if (self) classified.set(self, true);

  for (let attempt = 0; attempt < 3; attempt++) {
    if (!sessionStillRecording(session)) return false;

    // Stages: only speakers keep recording alive (audience alone does not).
    const present = speakersInChannel(session.guildId, session.channelId).map(String).filter(Boolean);
    const unknown = present.filter((id) => !classified.has(id));
    if (unknown.length) {
      const guild = await client.guilds?.fetch?.(session.guildId).catch(() => null);
      for (const id of unknown) {
        if (!guild?.members?.resolve) {
          // Can't classify — treat as human so we do not false-stop.
          classified.set(id, false);
          continue;
        }
        const member = await guild.members.resolve(String(id)).catch(() => null);
        classified.set(id, Boolean(member?.user?.bot));
      }
      continue; // presence may have changed while we awaited
    }

    const bots = [...classified.entries()].filter(([, isBot]) => isBot).map(([id]) => id);
    return !humansPresent(present, bots);
  }

  // Presence kept changing while classifying — skip this tick; scheduler retries.
  return false;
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
export async function syncAutoStopForSession(client, session) {
  if (!session?.guildId) return;
  const id = String(session.guildId);
  if (stopping.has(id) || session.stopRequested) return;
  const empty = await isRecordingChannelEmpty(client, session);
  // Re-check after awaits: manual stop, rejoin, or a newer session may have won.
  if (stopping.has(id) || !sessionStillRecording(session)) return;
  if (empty) armAutoStop(client, id);
  else clearAutoStop(id);
}

/** Re-check active recordings after a voice join/leave/sync. */
export async function onVoicePresenceChange(client, {guildId} = {}) {
  if (guildId) {
    const session = getActive(guildId);
    if (session) await syncAutoStopForSession(client, session);
    return;
  }
  for (const session of listActive()) {
    await syncAutoStopForSession(client, session);
  }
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

async function finalizeAutoStop(client, stopped) {
  const id = String(stopped.guildId);
  const notify = await makeNotifier(client, stopped);
  try {
    await notify(
      `⏹️ **Recording stopped:** “${stopped.title || 'Voice meeting'}”\n` +
        (stopped.isStage
          ? `No speakers were in <#${stopped.channelId}> for **${emptyMinutesLabel()}**, so recording ended. Processing notes…`
          : `No one was in <#${stopped.channelId}> for **${emptyMinutesLabel()}**, so recording ended. Processing notes…`),
    );
  } catch (err) {
    console.error('auto-stop announce failed', id, err);
  }
  await finalizeRecordingSession(client, stopped, {notify});
  console.log('auto-stopped', id, 'empty voice channel');
}

/**
 * Stop an active recording after the empty-channel grace period.
 * Returns true when a stop was performed.
 * Notes finalize runs in the background so the scheduler is not blocked.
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
  if (!(await isRecordingChannelEmpty(client, session))) {
    // Only clear when the session is still ours and no longer empty.
    if (sessionStillRecording(session)) clearAutoStop(id);
    return false;
  }
  const emptySince = emptySinceByGuild.get(id);
  if (!shouldAutoStop({emptySince})) return false;

  // Final guards after the async empty check — do not stop a busy/replaced session.
  if (stopping.has(id) || !sessionStillRecording(session)) return false;
  if (!(await isRecordingChannelEmpty(client, session))) {
    if (sessionStillRecording(session)) clearAutoStop(id);
    return false;
  }
  if (!shouldAutoStop({emptySince: emptySinceByGuild.get(id)})) return false;

  stopping.add(id);
  clearAutoStop(id);
  let stopped = null;
  try {
    stopped = await stopRecording(id);
    if (!stopped) return false;
  } catch (err) {
    console.error('auto-stop failed', id, err);
    return false;
  } finally {
    // Release before Whisper/notes so a new recording can arm autostop
    // and the scheduler can move on to other guilds.
    stopping.delete(id);
  }

  void finalizeAutoStop(client, stopped).catch((err) => {
    console.error('auto-stop finalize failed', id, err);
  });
  return true;
}

/** Scheduler safety net: arm timers and stop any sessions past the grace period. */
export async function checkAutoStops(client) {
  for (const session of listActive()) {
    await syncAutoStopForSession(client, session);
    const id = String(session.guildId);
    if (shouldAutoStop({emptySince: emptySinceByGuild.get(id)})) {
      await maybeAutoStop(client, id);
    }
  }
}
