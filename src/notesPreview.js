/**
 * Pull the summary paragraph from LLM meeting-notes markdown.
 * Key points / decisions / etc. stay in the Word attachment only.
 */

import {formatNotesDate} from './time.js';

/** Forum post title: meeting name plus month, day, and year. */
export function notesForumPostName(title, startedAt = Date.now(), maxLen = 100) {
  const date = formatNotesDate(startedAt);
  const suffix = ` — ${date}`;
  const room = Math.max(1, maxLen - suffix.length);
  let base = String(title || 'Meeting notes').trim() || 'Meeting notes';
  if (base.length > room) base = base.slice(0, room).trimEnd();
  return `${base}${suffix}`;
}

/**
 * @param {string|null|undefined} markdown
 * @returns {string} summary body only (no heading, no later sections)
 */
export function extractSummaryBlurb(markdown) {
  const text = String(markdown || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  const heading = /^(#{1,3})\s+(.+?)\s*$/;
  const lines = text.split('\n');
  let summaryStart = -1;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(heading);
    if (!m) continue;
    if (/^summary$/i.test(m[2])) {
      summaryStart = i + 1;
      break;
    }
  }

  if (summaryStart < 0) {
    // No Summary heading: use text before the first ## section, or all of it
    const firstHeading = lines.findIndex((line, idx) => idx > 0 && heading.test(line));
    const slice = firstHeading >= 0 ? lines.slice(0, firstHeading) : lines;
    // If the doc starts with a non-summary heading, there is no blurb
    if (heading.test(lines[0]) && !/^summary$/i.test(lines[0].replace(/^#+\s+/, '').trim())) {
      return '';
    }
    return slice.join('\n').trim();
  }

  let summaryEnd = lines.length;
  for (let i = summaryStart; i < lines.length; i++) {
    if (heading.test(lines[i])) {
      summaryEnd = i;
      break;
    }
  }
  return lines.slice(summaryStart, summaryEnd).join('\n').trim();
}

/**
 * Short Fluxer post body: Notes + Summary labels, summary paragraph only.
 */
export function formatNotesPostPreview(summary, {maxLen = 900} = {}) {
  const blurb = extractSummaryBlurb(summary);
  if (!blurb) return '';
  const short = blurb.length > maxLen ? `${blurb.slice(0, maxLen)}…` : blurb;
  return `**Notes**\n**Summary**\n${short}`;
}
