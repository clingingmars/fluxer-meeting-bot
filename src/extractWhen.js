/** Pull a parseable when-phrase from forum title / starter body. */

import {
  parseWhen,
  parseDateOnly,
  parseTimeFragment,
  combineDateAndTime,
  normalize,
} from './time.js';

const MONTH_ALT = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
const WEEKDAY_ALT = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat';

function tryParse(text, opts) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return null;
  const ms = parseWhen(raw.split(/\s+/), opts);
  if (ms == null) return null;
  return {ms, matched: raw};
}

function candidatesFromTitle(title) {
  const t = String(title || '').trim();
  if (!t) return [];
  const out = [t];
  for (const part of t.split(/\s*[—–|·•]\s*/)) {
    const p = part.trim();
    if (p && p !== t) out.push(p);
  }
  for (const part of t.split(/\s+-\s+/)) {
    const p = part.trim();
    if (p && !out.includes(p)) out.push(p);
  }
  const colon = t.split(':').slice(1).join(':').trim();
  if (colon) out.push(colon);

  for (const m of t.matchAll(/(?<![:\d])\b(\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?)\b/g)) {
    out.push(m[1]);
  }
  return out;
}

/** Regex-extract promising phrases from free text (full body). */
function extractPhrases(text) {
  const s = String(text || '');
  const out = [];
  if (!s.trim()) return out;

  const push = (x) => {
    const t = String(x || '').replace(/\s+/g, ' ').trim();
    if (t && !out.includes(t)) out.push(t);
  };

  for (const line of s.split(/\r?\n/)) {
    const t = line.trim();
    if (t) push(t);
    const whenLine = t.match(/\bwhen\s*:\s*(.+)$/i);
    if (whenLine) push(whenLine[1]);
  }

  const monthDayTime = new RegExp(
    `\\b(?:(?:${WEEKDAY_ALT})\\s+)?(?:${MONTH_ALT})\\.?\\s+(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?(?:\\s+\\d{4})?\\s+(?:starting\\s+)?(?:at\\s+)?\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?\\b`,
    'gi',
  );
  for (const m of s.matchAll(monthDayTime)) push(m[0]);

  const monthDay = new RegExp(
    `\\b(?:(?:${WEEKDAY_ALT})\\s+)?(?:${MONTH_ALT})\\.?\\s+(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?(?:\\s+\\d{4})?\\b`,
    'gi',
  );
  for (const m of s.matchAll(monthDay)) push(m[0]);

  // Avoid matching "30-7" inside times like "6:30-7"
  for (const m of s.matchAll(/(?<![:\d])\b(\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?)\b/g)) push(m[1]);

  for (const m of s.matchAll(
    new RegExp(
      `\\b(?:tonight|today|tomorrow|this\\s+(?:${WEEKDAY_ALT}))(?:\\s+(?:at\\s+)?\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?(?:\\s*[-–—]\\s*\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?)?)?\\b`,
      'gi',
    ),
  )) {
    push(m[0]);
  }

  // Standalone clocks: require am/pm, :mm, range, ish, or at/around/starting (avoid "Dec 9" → 9)
  for (const m of s.matchAll(
    /\b(?:(?:starting\s+)?(?:at|around)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?(?:\s*[-–—~to]+\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?)|(\d{1,2}:\d{2}\s*(?:am|pm)?(?:\s*[-–—~to]+\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?)|(\d{1,2}\s*(?:am|pm)(?:\s*[-–—~to]+\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?)|(\d{1,2}\s*-?ish)|(\d{1,2}(?::\d{2})?\s*[-–—~to]+\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)?))\b/gi,
  )) {
    push(m[0]);
  }

  for (const m of s.matchAll(/,\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/gi)) {
    push(m[1]);
  }

  return out;
}

function isTimeOnlyPhrase(text) {
  const raw = String(text || '').trim();
  const n = normalize(raw).replace(/^(starting|around)\s+/i, '');
  if (parseDateOnly(n)) return false;
  if (new RegExp(`\\b(?:${MONTH_ALT})\\b`, 'i').test(n)) return false;
  // Numeric calendar dates only (not time ranges like 6:30-7)
  if (/^\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?$/.test(n)) return false;
  if (/^(tonight|today|tomorrow|this)\b/i.test(n)) return false;
  // Bare hour with no am/pm/:mm/ish/range is not a merge clock (avoids day-of-month)
  if (/^\d{1,2}$/.test(n)) return false;
  return parseTimeFragment(n) != null;
}

function isRelativeDayPhrase(text) {
  return /^(tonight|today|tomorrow|this\s+)/i.test(String(text || '').trim());
}

function findDateAndTime(candidates, body, opts) {
  let datePhrase = null;
  let dateParts = null;
  let timePhrase = null;
  let relativePhrase = null;

  for (const c of candidates) {
    const d = parseDateOnly(c, opts);
    if (d && !dateParts) {
      dateParts = d;
      datePhrase = c;
    }
    if (isTimeOnlyPhrase(c) && !timePhrase) {
      timePhrase = c;
    }
    if (isRelativeDayPhrase(c) && !relativePhrase) {
      relativePhrase = c;
    }
  }

  if (!timePhrase) {
    const m = String(body).match(/,\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i);
    if (m) timePhrase = m[1];
  }

  return {datePhrase, dateParts, timePhrase, relativePhrase};
}

/**
 * @param {string} title
 * @param {string} [body]
 * @param {{baseMs?: number}} [opts]
 * @returns {{ms: number, matched: string, uncertain?: boolean}|null}
 *   `uncertain` is set when only a date was found (noon default) — callers may ask to confirm time.
 */
export function extractWhenFromText(title, body = '', opts = {}) {
  const parseOpts = {baseMs: opts.baseMs};

  const candidates = [
    ...candidatesFromTitle(title),
    ...extractPhrases(body),
    ...extractPhrases(title),
  ];

  const {datePhrase, dateParts, timePhrase, relativePhrase} = findDateAndTime(
    candidates,
    body,
    parseOpts,
  );

  // Prefer fully-specified phrases (date+time in one hit)
  const scored = [];
  for (const c of candidates) {
    if (isTimeOnlyPhrase(c)) continue;
    const onlyDate = parseDateOnly(c, parseOpts) != null && !/\d{1,2}\s*(am|pm)\b/i.test(c) && !/\d{1,2}:\d{2}/.test(c)
      && !/tonight|today|tomorrow|this\s+/i.test(c);
    if (onlyDate && timePhrase) continue; // defer to merge
    if (onlyDate && relativePhrase && /tonight|today|tomorrow/i.test(relativePhrase)) continue;

    // Defer bare "this Saturday" / "tonight" when a separate clock exists — merge later
    if (isRelativeDayPhrase(c) && timePhrase) {
      const rest = c.replace(/^(tonight|today|tomorrow|this\s+\w+)\s*/i, '').trim();
      if (!rest || !parseTimeFragment(rest)) continue;
    }

    const hit = tryParse(c, parseOpts);
    if (!hit) continue;
    let score = 0;
    if (/\d{1,2}:\d{2}|\bam\b|\bpm\b|\d\s*pm|\d\s*am/i.test(c)) score += 3;
    if (new RegExp(`\\b(?:${MONTH_ALT})\\b`, 'i').test(c) || /\d{1,2}[\/\-]\d{1,2}/.test(c)) score += 2;
    if (/tonight|today|tomorrow|this\s+/i.test(c)) score += 2;
    if (/\d{1,2}\s*(am|pm)\b/i.test(c) || /\d{1,2}:\d{2}/.test(c)) score += 2;
    if (c.length < 80) score += 1;
    scored.push({hit, score, c, onlyDate});
  }
  scored.sort((a, b) => b.score - a.score);
  for (const row of scored) {
    if (row.onlyDate) continue; // date-only last resort after merge
    // Relative weekday / today / tomorrow without a clock → noon assumed → ask to confirm.
    const hasClock =
      /\d{1,2}\s*(am|pm)\b/i.test(row.c) ||
      /\d{1,2}:\d{2}/.test(row.c) ||
      /^tonight\b/i.test(row.c.trim());
    if (!hasClock && isRelativeDayPhrase(row.c)) {
      return {...row.hit, uncertain: true};
    }
    return row.hit;
  }

  // Merge calendar date + separate clock (Richmond, Lynchburg title+body)
  if (dateParts) {
    // Prefer explicit clock; else if body says tonight/today with time, use that time on the date
    let clock = timePhrase;
    if (!clock && relativePhrase) {
      const relTime = relativePhrase.replace(/^(tonight|today|tomorrow|this\s+\w+)\s*/i, '').trim();
      if (relTime && parseTimeFragment(relTime)) clock = relTime;
      else if (/^tonight\b/i.test(relativePhrase) && !relTime) clock = '7pm';
    }
    const ms = combineDateAndTime(dateParts, clock || null, parseOpts);
    if (ms != null) {
      return {
        ms,
        matched: clock ? `${datePhrase} ${clock}` : datePhrase,
        ...(clock ? {} : {uncertain: true}),
      };
    }
  }

  // Relative day + separate time: "this Saturday" + "6:30-7"
  if (relativePhrase) {
    const hasOwnTime = parseTimeFragment(
      relativePhrase.replace(/^(tonight|today|tomorrow|this\s+\w+)\s*/i, '').trim(),
    );
    const withTime = !hasOwnTime && timePhrase
      ? `${relativePhrase.trim()} ${timePhrase}`
      : relativePhrase;
    const hit = tryParse(withTime, parseOpts);
    if (hit) {
      const assumedNoon =
        !hasOwnTime && !timePhrase && !/^tonight\b/i.test(relativePhrase.trim());
      return assumedNoon ? {...hit, uncertain: true} : hit;
    }
  }

  // Date-only noon fallback — mark uncertain so the bot can ask for a clock time.
  for (const row of scored) {
    if (row.onlyDate) return {...row.hit, uncertain: true};
  }
  if (dateParts) {
    const ms = combineDateAndTime(dateParts, null, parseOpts);
    if (ms != null) return {ms, matched: datePhrase, uncertain: true};
  }

  // Last resort: phrases from truncated body blob
  const blob = String(body || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (blob) {
    for (const phrase of extractPhrases(blob)) {
      if (isTimeOnlyPhrase(phrase)) continue;
      const hit = tryParse(phrase, parseOpts);
      if (hit) return hit;
    }
  }

  return null;
}
