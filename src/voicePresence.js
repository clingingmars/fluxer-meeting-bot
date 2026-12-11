/** Guild voice presence learned from Fluxer snapshots and later join/leave events. */

import {stageVoiceRole} from '@fluxerjs/types';

/** @typedef {{channelId: string, suppress: boolean|null, requestToSpeak: string|null}} Presence */

/** @type {Map<string, Presence>} */
const byUser = new Map();

function key(guildId, userId) {
  return `${guildId}:${userId}`;
}

function readSuppress(state) {
  if (!state || typeof state !== 'object') return null;
  if ('suppress' in state) return Boolean(state.suppress);
  return null;
}

function readRequestToSpeak(state) {
  if (!state || typeof state !== 'object') return null;
  const raw = state.request_to_speak_timestamp ?? state.requestToSpeakTimestamp;
  if (raw == null || raw === '') return null;
  return String(raw);
}

/**
 * @returns {Presence|null}
 */
export function noteVoiceState(guildId, userId, channelId, state = null) {
  if (!guildId || !userId) return null;
  const id = key(guildId, userId);
  if (!channelId) {
    byUser.delete(id);
    return null;
  }
  const presence = {
    channelId: String(channelId),
    suppress: readSuppress(state),
    requestToSpeak: readRequestToSpeak(state),
  };
  byUser.set(id, presence);
  return presence;
}

/** True when this presence is a stage speaker (or a normal VC participant). */
export function isSpeakingPresence(presence) {
  if (!presence?.channelId) return false;
  // Regular voice: suppress is usually false/absent — count as present.
  if (presence.suppress == null && presence.requestToSpeak == null) return true;
  const role = stageVoiceRole({
    suppress: presence.suppress == null ? false : presence.suppress,
    request_to_speak_timestamp: presence.requestToSpeak,
  });
  return role === 'speaker';
}

/** Replace one community's presence with a gateway snapshot. */
export function replaceGuildVoiceStates(guildId, states = []) {
  if (!guildId) return;
  const prefix = `${guildId}:`;
  for (const id of [...byUser.keys()]) {
    if (id.startsWith(prefix)) byUser.delete(id);
  }
  for (const state of states) {
    const userId = state.user_id || state.userId || state.member?.user?.id;
    const channelId = state.channel_id || state.channelId || null;
    noteVoiceState(guildId, userId, channelId, state);
  }
}

/**
 * Replace presence for one stage channel from STAGE_VOICE_STATES_SYNC,
 * keeping users in other channels of the same guild.
 */
export function replaceStageChannelVoiceStates(guildId, channelId, states = []) {
  if (!guildId || !channelId) return;
  const prefix = `${guildId}:`;
  const want = String(channelId);
  for (const [id, presence] of [...byUser.entries()]) {
    if (id.startsWith(prefix) && presence.channelId === want) byUser.delete(id);
  }
  for (const state of states) {
    const userId = state.user_id || state.userId || state.member?.user?.id;
    const ch = state.channel_id || state.channelId || channelId;
    noteVoiceState(guildId, userId, ch, state);
  }
}

export function voiceChannelFor(guildId, userId) {
  if (!guildId || !userId) return null;
  return byUser.get(key(guildId, userId))?.channelId || null;
}

export function usersInChannel(guildId, channelId) {
  if (!guildId || !channelId) return [];
  const prefix = `${guildId}:`;
  const want = String(channelId);
  const ids = [];
  for (const [id, presence] of byUser) {
    if (id.startsWith(prefix) && presence.channelId === want) ids.push(id.slice(prefix.length));
  }
  return ids;
}

/** User ids who count as speakers for empty-channel autostop (VC members or stage speakers). */
export function speakersInChannel(guildId, channelId) {
  if (!guildId || !channelId) return [];
  const prefix = `${guildId}:`;
  const want = String(channelId);
  const ids = [];
  for (const [id, presence] of byUser) {
    if (!id.startsWith(prefix) || presence.channelId !== want) continue;
    if (isSpeakingPresence(presence)) ids.push(id.slice(prefix.length));
  }
  return ids;
}
