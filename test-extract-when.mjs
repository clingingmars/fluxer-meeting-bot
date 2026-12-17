import {extractWhenFromText} from './src/extractWhen.js';
import {formatWhen, parseWhen} from './src/time.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function etParts(ms) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(new Date(ms)).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]),
  );
  return {
    y: Number(parts.year),
    mo: Number(parts.month),
    d: Number(parts.day),
    h: Number(parts.hour),
    mi: Number(parts.minute),
  };
}

function assertEt(ms, y, mo, d, h, mi, label) {
  assert(ms != null, `${label}: expected parse, got null`);
  const p = etParts(ms);
  assert(
    p.y === y && p.mo === mo && p.d === d && p.h === h && p.mi === mi,
    `${label}: expected ${y}-${mo}-${d} ${h}:${mi} ET, got ${p.y}-${p.mo}-${p.d} ${p.h}:${p.mi} (${formatWhen(ms)})`,
  );
}

// --- existing smoke ---
const future = extractWhenFromText('Raid Night — Saturday 8pm', '');
assert(future && future.ms > Date.now(), 'title with em dash when should parse future');

const bodyWhen = extractWhenFromText('Community Meetup', 'When: December 20 2026 7pm\nBring snacks');
assert(bodyWhen && bodyWhen.ms > Date.now(), 'body when: line should parse');

const past = extractWhenFromText('Old thing', 'January 1 2020 8pm');
assert(past && past.ms < Date.now(), 'past date still parses (backfill filters later)');

const nope = extractWhenFromText('Just chatting', 'Hello world');
assert(nope == null, 'unparseable should be null');

// --- real #irl-meetups fixtures ---
const christmas = extractWhenFromText(
  'Christmas at the Castle',
  'Join us for a festive evening. On Saturday December the 12th starting at 4 pm we gather at the castle. Bring a dish.',
  {baseMs: Date.parse('2026-12-01T15:00:00-05:00')},
);
assertEt(christmas?.ms, 2026, 12, 12, 16, 0, 'Christmas at the Castle');

const richmond = extractWhenFromText(
  'Richmond Monthly Meetup',
  'Wednesday Dec 9, Capital Ale House, Glen Allen, 6PM. All welcome.',
  {baseMs: Date.parse('2026-12-01T12:00:00-05:00')},
);
assertEt(richmond?.ms, 2026, 12, 9, 18, 0, 'Richmond Monthly Meetup');

const openHouse = extractWhenFromText(
  'Ordinance Facility Open House 12/5',
  'Come by the ordinance facility on 12/5 for an open house.',
  {baseMs: Date.parse('2026-12-01T12:00:00-05:00')},
);
assertEt(openHouse?.ms, 2026, 12, 5, 12, 0, 'Open House 12/5 noon');
assert(openHouse?.uncertain === true, 'Open House 12/5 date-only should be uncertain');

const dateOnlyDec = extractWhenFromText('Meetup', 'December 20', {
  baseMs: Date.parse('2026-12-01T12:00:00-05:00'),
});
assertEt(dateOnlyDec?.ms, 2026, 12, 20, 12, 0, 'December 20 noon');
assert(dateOnlyDec?.uncertain === true, 'December 20 date-only should be uncertain');

assert(future?.uncertain !== true, 'Saturday 8pm should not be uncertain');

const thisSatBare = extractWhenFromText('Hangout', 'this Saturday', {
  baseMs: Date.parse('2026-12-01T12:00:00-05:00'),
});
assert(thisSatBare?.uncertain === true, 'this Saturday without clock should be uncertain');
assertEt(thisSatBare?.ms, 2026, 12, 5, 12, 0, 'this Saturday noon');

const lynchburg = extractWhenFromText(
  'Lynchburg 12/03 Meetup',
  'Meeting tonight at 7pm at the usual spot.',
  {baseMs: Date.parse('2026-12-03T15:00:00-05:00')},
);
assertEt(lynchburg?.ms, 2026, 12, 3, 19, 0, 'Lynchburg tonight at 7pm');

// this Saturday from Tue Dec 1 2026 → Sat Dec 5; range start 6:30
const smokeBase = Date.parse('2026-12-01T12:00:00-05:00'); // Tuesday
const smoke = extractWhenFromText(
  'Smoke and Pray',
  'Join us this Saturday around 6:30-7 for fellowship.',
  {baseMs: smokeBase},
);
assertEt(smoke?.ms, 2026, 12, 5, 18, 30, 'Smoke and Pray this Saturday 6:30');

const norfolk = extractWhenFromText(
  'Norfolk for lunch',
  'Anyone free around 2ish?',
  {baseMs: Date.parse('2026-12-01T12:00:00-05:00')},
);
assert(norfolk == null, 'Norfolk 2ish without a day should stay null');

const youngReps = extractWhenFromText(
  'Young Republicans December Meeting',
  'Monthly chapter meeting. Details TBA.',
  {baseMs: Date.parse('2026-12-01T12:00:00-05:00')},
);
assert(youngReps == null, 'month-only title should stay null');

// synthetic still works
const syn = extractWhenFromText('Meetup 12/5 12pm', '', {baseMs: Date.parse('2026-12-01T12:00:00-05:00')});
assertEt(syn?.ms, 2026, 12, 5, 12, 0, 'synthetic 12/5 12pm');

// Date without year past the base wall clock must roll forward (combineDateAndTime).
const yearRoll = extractWhenFromText(
  'New Year Party',
  'January 2 at 8pm',
  {baseMs: Date.parse('2026-12-17T12:00:00-05:00')},
);
assertEt(yearRoll?.ms, 2027, 1, 2, 20, 0, 'Jan 2 without year rolls to next year');

// Explicit year must not roll even if that date is already past.
const yearPinned = extractWhenFromText(
  'Past pinned',
  'January 2 2026 at 8pm',
  {baseMs: Date.parse('2026-12-17T12:00:00-05:00')},
);
assertEt(yearPinned?.ms, 2026, 1, 2, 20, 0, 'explicit year 2026 stays past');

// time.js helpers used by plan
assert(parseWhen('December the 12th starting at 4 pm'.split(/\s+/), {baseMs: smokeBase}) != null, 'parseWhen December the 12th');
assert(parseWhen('6:30-7pm'.split(/\s+/)) != null, 'parseWhen range');
assert(parseWhen('2ish'.split(/\s+/)) != null, 'parseWhen ish');

console.log('test-extract-when: ok');
