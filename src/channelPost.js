/** Send a message to a text channel, or as a forum/media post (or into an existing thread). */

import {ChannelType} from '@fluxerjs/core';

const DEFAULT_MEETING_TAG = 'meetings';

export function isForumChannel(type) {
  return (
    type === ChannelType.GuildForum ||
    type === ChannelType.GuildMedia ||
    Number(type) === 15 ||
    Number(type) === 16
  );
}

export function isThreadChannel(type) {
  return (
    type === ChannelType.PublicThread ||
    type === ChannelType.PrivateThread ||
    type === ChannelType.AnnouncementThread ||
    Number(type) === 10 ||
    Number(type) === 11 ||
    Number(type) === 12
  );
}

function forumPostName(title, kind = 'Meeting') {
  const base = String(title || kind).replace(/\s+/g, ' ').trim().slice(0, 90);
  return base || kind;
}

/**
 * Find a forum tag by name (case-insensitive). Returns tag id or null.
 * Looks at channel.availableTags from fetch, or raw available_tags.
 */
export function findForumTagId(channel, tagName = DEFAULT_MEETING_TAG) {
  if (!channel || !tagName) return null;
  const needle = String(tagName).trim().toLowerCase();
  const tags = channel.availableTags || channel.available_tags || [];
  const list = Array.isArray(tags) ? tags : [...(tags.values?.() || [])];
  for (const tag of list) {
    const name = String(tag?.name || '').trim().toLowerCase();
    if (name === needle) return String(tag.id);
  }
  return null;
}

/** appliedTags array for createPost when the forum has a matching tag. */
export function meetingForumTagIds(channel, tagName = DEFAULT_MEETING_TAG) {
  const id = findForumTagId(channel, tagName);
  return id ? [id] : undefined;
}

async function pinMessageSafe(message) {
  if (!message?.pin) return false;
  try {
    await message.pin();
    return true;
  } catch (err) {
    console.error('pin failed', message?.id, err?.message || err);
    return false;
  }
}

/** Pin the starter (or latest) message in a newly created forum thread. */
async function pinForumThreadMessage(client, thread) {
  if (!thread) return false;

  const lastId = thread.lastMessageId || thread.last_message_id;
  if (lastId && thread.messages?.fetch) {
    try {
      const msg = await thread.messages.fetch(lastId);
      if (msg) return pinMessageSafe(msg);
    } catch (err) {
      console.error('fetch starter for pin failed', err?.message || err);
    }
  }

  try {
    if (thread.messages?.fetch) {
      const fetched = await thread.messages.fetch({limit: 5});
      const list = fetched?.values ? [...fetched.values()] : Array.isArray(fetched) ? fetched : [];
      list.sort((a, b) => Number(a.createdTimestamp || 0) - Number(b.createdTimestamp || 0));
      if (list[0]) return pinMessageSafe(list[0]);
    }
  } catch (err) {
    console.error('list messages for pin failed', err?.message || err);
  }

  try {
    const data = await client.rest.get(`/channels/${thread.id}/messages?limit=5`);
    if (Array.isArray(data) && data.length) {
      const starter = data[data.length - 1];
      await client.rest.put(`/channels/${thread.id}/pins/${starter.id}`);
      return true;
    }
  } catch (err) {
    console.error('rest pin failed', err?.message || err);
  }
  return false;
}

/**
 * Post content to the meeting's announce channel.
 * - Text / announcement / thread: normal send
 * - Forum / media: create a post (with `meetings` tag when available), or send into announceThreadId
 * - When `pin` is true and the destination is a forum thread, pin the message
 */
export async function postToAnnounceChannel(client, meeting, {
  content,
  allowedMentions,
  postName,
  pin = false,
} = {}) {
  const channelId = meeting.announceChannelId || meeting.channelId;
  if (!channelId) return {ok: false, error: 'no announce channel'};

  // Prefer an existing forum thread created by the schedule announcement
  if (meeting.announceThreadId) {
    const thread = await client.channels.fetch(meeting.announceThreadId).catch(() => null);
    if (thread?.send) {
      const msg = await thread.send({content, allowedMentions});
      let pinned = false;
      if (pin) pinned = await pinMessageSafe(msg);
      return {
        ok: true,
        channelId,
        threadId: String(thread.id),
        pinned,
        inForum: true,
        message: msg,
      };
    }
  }

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel) return {ok: false, error: 'channel not found'};

  if (isForumChannel(channel.type)) {
    if (!channel.threads?.createPost) {
      return {ok: false, error: 'forum createPost unavailable'};
    }
    const appliedTags = meetingForumTagIds(channel);
    const createOpts = {
      name: forumPostName(postName || meeting.title, 'Meeting'),
      message: {content, allowedMentions},
    };
    if (appliedTags) createOpts.appliedTags = appliedTags;
    const thread = await channel.threads.createPost(createOpts);
    let pinned = false;
    if (pin) pinned = await pinForumThreadMessage(client, thread);
    return {
      ok: true,
      channelId: String(channel.id),
      threadId: thread?.id ? String(thread.id) : null,
      pinned,
      inForum: true,
      appliedTags: appliedTags || [],
    };
  }

  if (!channel.send) {
    return {ok: false, error: `channel type ${channel.type} cannot receive messages`};
  }

  const msg = await channel.send({content, allowedMentions});
  return {
    ok: true,
    channelId: String(channel.id),
    threadId: meeting.announceThreadId || null,
    pinned: false,
    message: msg,
  };
}
