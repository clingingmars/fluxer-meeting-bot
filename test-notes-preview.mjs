import {extractSummaryBlurb, formatNotesPostPreview} from './src/notesPreview.js';

const sample = `## Summary
The club held its first voice meeting on Fluxer.

## Key points
- **Fluxer onboarding/test:** John explained features.
- **Note-taking bot:** John demoed the bot.

## Decisions
- Move off Telegram later.

## Action items
- Write the handbook.

## Open questions
- When is the Christmas party?`;

const blurb = extractSummaryBlurb(sample);
if (blurb !== 'The club held its first voice meeting on Fluxer.') {
  throw new Error(`unexpected blurb:\n${blurb}`);
}
if (blurb.includes('Key points') || blurb.includes('John explained')) {
  throw new Error('blurb leaked later sections');
}

const preview = formatNotesPostPreview(sample);
if (!preview.startsWith('**Notes**\n**Summary**\n')) {
  throw new Error(`preview labels wrong:\n${preview}`);
}
if (preview.includes('Key points') || preview.includes('## Summary')) {
  throw new Error(`preview should be summary paragraph only:\n${preview}`);
}
if (!preview.includes('The club held its first voice meeting on Fluxer.')) {
  throw new Error('preview missing summary paragraph');
}

if (extractSummaryBlurb('') !== '') throw new Error('empty input');
if (extractSummaryBlurb('Just a plain summary paragraph.') !== 'Just a plain summary paragraph.') {
  throw new Error('plain text should pass through');
}
if (extractSummaryBlurb('## Key points\n- only bullets') !== '') {
  throw new Error('non-summary heading-only notes should yield empty blurb');
}

const long = `## Summary\n${'x'.repeat(950)}\n\n## Key points\n- y`;
const truncated = formatNotesPostPreview(long);
if (!truncated.endsWith('…')) throw new Error('long blurb should truncate');
if (truncated.includes('Key points')) throw new Error('truncated leaked key points');

console.log('notes preview tests ok');
