/** Helpers for Fluxer voice and stage (type 13) channels. */

import {ChannelType} from '@fluxerjs/core';

export function isStageChannel(channel) {
  if (!channel) return false;
  if (typeof channel.isStage === 'function') return channel.isStage();
  return channel.type === ChannelType.GuildStageVoice || channel.type === 13;
}

export function isVoiceOrStageChannel(channel) {
  if (!channel) return false;
  if (typeof channel.isVoiceBased === 'function') return channel.isVoiceBased();
  return (
    channel.type === ChannelType.GuildVoice ||
    channel.type === 2 ||
    channel.type === ChannelType.GuildStageVoice ||
    channel.type === 13
  );
}

/** True when the channel belongs to this community (blocks cross-guild snowflakes). */
export function channelBelongsToGuild(channel, guildId) {
  if (!channel || guildId == null) return false;
  const channelGuild = channel.guildId ?? channel.guild_id ?? channel.guild?.id;
  return channelGuild != null && String(channelGuild) === String(guildId);
}

/** Voice/stage channel that is usable for a meeting in this guild. */
export function isGuildVoiceOrStageChannel(channel, guildId) {
  return isVoiceOrStageChannel(channel) && channelBelongsToGuild(channel, guildId);
}

/** Stage topics are 1–120 characters after trim. */
export function stageTopicFromTitle(title, fallback = 'Meeting') {
  const text = String(title || fallback).trim() || fallback;
  return text.slice(0, 120);
}

/**
 * Ensure a stage channel has a live stage instance before recording.
 * Returns true when this call created the instance.
 */
export async function ensureLiveStage(channel, title) {
  if (!isStageChannel(channel)) return false;
  if (channel.isLive) return false;

  try {
    const existing = await channel.fetchStageInstance();
    if (existing) return false;
  } catch {
    // Not live yet.
  }

  await channel.createStageInstance({
    topic: stageTopicFromTitle(title),
    sendStartNotification: false,
  });
  return true;
}
