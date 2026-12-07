/** Shared post-stop pipeline: transcribe, summarize, deliver notes, mark complete. */

import fs from 'node:fs';
import {summarizeTranscript} from './summarize.js';
import {buildSpeakerTranscript} from './transcript.js';
import {deliverNotes} from './deliverNotes.js';
import {getMeeting, updateMeeting} from './store.js';

/**
 * Finish a session returned by stopRecording.
 * @param {object} client
 * @param {object} session
 * @param {{notify?: (content: string) => Promise<unknown>}} [opts]
 */
export async function finalizeRecordingSession(client, session, {notify} = {}) {
  const say = async (content) => {
    if (!notify) return;
    try {
      await notify(content);
    } catch (err) {
      console.error('recording notify failed', err);
    }
  };

  try {
    const tr = await buildSpeakerTranscript(client, session);
    const transcript = tr.text || '';
    const title = session.title || 'Voice meeting';
    if (tr.reason === 'empty_audio') {
      await say(
        'No usable audio was captured for this session (empty recording). Saving notes with that note — if the bot dropped mid-meeting, rejoin/start earlier next time.',
      );
    }
    const summary = await summarizeTranscript(transcript, title);
    const notesChannelId = session.notesChannelId || session.textChannelId;
    const linkedMeeting = session.meetingId ? getMeeting(session.meetingId) : null;
    const delivered = await deliverNotes(client, {
      notesChannelId,
      title,
      summary,
      transcript: transcript.trim() || '_No speech detected._',
      startedAt: session.startedAt,
      threadId: linkedMeeting?.announceThreadId || null,
    });
    let where;
    if (delivered.reusedAnnounceThread && delivered.threadId) {
      where = `the meeting post in <#${delivered.channelId}>`;
    } else if (delivered.threadId) {
      where = `forum post in <#${delivered.channelId}>`;
    } else {
      where = `<#${delivered.channelId}>`;
    }
    await say(`Notes saved as a Word document in ${where}.`);
    if (session.meetingId) {
      updateMeeting(session.meetingId, {
        status: 'completed',
        notesChannelId,
        notesThreadId: delivered.threadId || null,
        completedAt: Date.now(),
      });
    }
    return {ok: true, delivered};
  } catch (err) {
    console.error(err);
    await say(`Could not finish notes: ${err.message || err}`);
    if (session.meetingId) {
      updateMeeting(session.meetingId, {
        status: 'completed',
        notesError: String(err.message || err).slice(0, 500),
        completedAt: Date.now(),
      });
    }
    return {ok: false, error: err};
  } finally {
    for (const wavPath of session.wavPaths || []) {
      try {
        if (wavPath) fs.unlinkSync(wavPath);
      } catch (err) {
        console.error('wav cleanup failed', wavPath, err);
      }
    }
  }
}
