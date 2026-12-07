import {formatNotesDate} from './src/time.js';
import {notesForumPostName} from './src/notesPreview.js';

// Dec 6, 2026 7:52 PM America/New_York
const ms = Date.UTC(2026, 11, 7, 0, 52, 0);
const date = formatNotesDate(ms);
if (date !== 'December 6, 2026') {
  throw new Error(`unexpected notes date: ${date}`);
}

const name = notesForumPostName('Club Meeting', ms);
if (name !== 'Club Meeting — December 6, 2026') {
  throw new Error(`unexpected forum title: ${name}`);
}

const fallback = notesForumPostName('', ms);
if (!fallback.startsWith('Meeting notes — ')) {
  throw new Error(`empty title fallback wrong: ${fallback}`);
}

const long = notesForumPostName('x'.repeat(120), ms);
if (long.length > 100) throw new Error(`forum title too long: ${long.length}`);
if (!long.endsWith(' — December 6, 2026')) {
  throw new Error(`long title must keep the date: ${long}`);
}

console.log('notes forum title tests ok');
