/** Guild voice presence learned from Fluxer snapshots and later join/leave events. */

const byUser = new Map();

function key(guildId, userId) {
  return `${guildId}:${userId}`;
}

export function noteVoiceState(guildId, userId, channelId) {
  if (!guildId || !userId) return;
  const id = key(guildId, userId);
  if (channelId) byUser.set(id, String(channelId));
  else byUser.delete(id);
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
    noteVoiceState(guildId, userId, channelId);
  }
}

export function voiceChannelFor(guildId, userId) {
  if (!guildId || !userId) return null;
  return byUser.get(key(guildId, userId)) || null;
}

export function usersInChannel(guildId, channelId) {
  if (!guildId || !channelId) return [];
  const prefix = `${guildId}:`;
  const want = String(channelId);
  const ids = [];
  for (const [id, channel] of byUser) {
    if (id.startsWith(prefix) && channel === want) ids.push(id.slice(prefix.length));
  }
  return ids;
}
