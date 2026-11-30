import {ChannelType, AttachmentBuilder} from '@fluxerjs/core';
import {buildMeetingDocx, notesFileName} from './docxNotes.js';
import {formatWhen} from './time.js';
import {isForumChannel, isThreadChannel, meetingForumTagIds} from './channelPost.js';

function channelType(ch) {
  return Number(ch?.type);
}

function postName(title) {
  const base = String(title || 'Meeting notes').slice(0, 90);
  return base || 'Meeting notes';
}

function isTextLike(type) {
  const t = Number(type);
  return (
    t === ChannelType.GuildText ||
    t === ChannelType.GuildAnnouncement ||
    t === ChannelType.PublicThread ||
    t === ChannelType.PrivateThread ||
    t === ChannelType.AnnouncementThread ||
    t === 0 ||
    t === 5 ||
    t === 10 ||
    t === 11 ||
    t === 12
  );
}

/**
 * Prefer the schedule/reminder forum thread when notes target that same forum.
 */
async function resolveNotesThread(client, {notesChannelId, threadId}) {
  if (!threadId) return null;
  const thread = await client.channels.fetch(threadId).catch(() => null);
  if (!thread?.send) return null;
  if (String(thread.id) === String(notesChannelId)) return thread;
  const parentId = thread.parentId || thread.parent?.id;
  if (parentId && String(parentId) === String(notesChannelId)) return thread;
  return null;
}

/**
 * Post meeting notes as a Word document to a text channel or forum.
 * When `threadId` is the meeting's announce/reminder forum post and notes
 * target that same forum, notes are appended there instead of createPost.
 * New forum posts use the `meetings` tag when that forum has it.
 */
export async function deliverNotes(client, {
  notesChannelId,
  title,
  summary,
  transcript,
  startedAt,
  threadId = null,
}) {
  if (!notesChannelId) throw new Error('No notes channel specified');
  const channel = await client.channels.fetch(notesChannelId);
  if (!channel) throw new Error('Notes channel not found');

  const whenLabel = startedAt ? formatWhen(startedAt) : formatWhen(Date.now());
  const buffer = await buildMeetingDocx({title, whenLabel, summary, transcript});
  const filename = notesFileName(title, startedAt ? new Date(startedAt) : new Date());
  const file = new AttachmentBuilder(buffer, {
    name: filename,
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });

  const preview = String(summary || '').trim();
  const short = preview.length > 900 ? `${preview.slice(0, 900)}…` : preview;
  const content =
    `📝 **Meeting notes:** ${title || 'Voice meeting'}\n` +
    `When: ${whenLabel}\n\n` +
    (short ? `**Summary**\n${short}\n\n` : '') +
    `_Full summary + transcript attached as Word document._`;

  const existing = await resolveNotesThread(client, {notesChannelId, threadId});
  if (existing) {
    await existing.send({content, files: [file]});
    const parentId = existing.parentId || existing.parent?.id || notesChannelId;
    return {
      channelId: String(parentId),
      threadId: String(existing.id),
      kind: 'thread',
      reusedAnnounceThread: true,
    };
  }

  if (isThreadChannel(channelType(channel)) && channel.send) {
    await channel.send({content, files: [file]});
    return {
      channelId: String(channel.parentId || channel.parent?.id || channel.id),
      threadId: String(channel.id),
      kind: 'thread',
    };
  }

  if (isForumChannel(channelType(channel))) {
    if (!channel.threads?.createPost) {
      throw new Error('Forum createPost unavailable for notes channel');
    }
    const appliedTags = meetingForumTagIds(channel);
    const createOpts = {
      name: postName(title),
      message: {content, files: [file]},
    };
    if (appliedTags) createOpts.appliedTags = appliedTags;
    const thread = await channel.threads.createPost(createOpts);
    return {
      channelId: String(channel.id),
      threadId: thread?.id ? String(thread.id) : null,
      kind: 'forum',
      appliedTags: appliedTags || [],
    };
  }

  if (!isTextLike(channelType(channel)) && !channel.send) {
    throw new Error(`Channel type ${channel.type} cannot receive notes`);
  }

  await channel.send({content, files: [file]});
  return {channelId: String(channel.id), threadId: null, kind: 'text'};
}
