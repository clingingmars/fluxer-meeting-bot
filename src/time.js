const TZ = process.env.TZ || 'America/New_York';

export function formatWhen(ms) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(ms));
}

/** Calendar date for notes forum post titles (month, day, year). */
export function formatNotesDate(ms = Date.now()) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(ms));
}

const MONTHS = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

const WEEKDAYS = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

const MONTH_ALT = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
const WEEKDAY_ALT = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat';

function pad(n) {
  return String(n).padStart(2, '0');
}

function wallNow() {
  return new Date(new Date().toLocaleString('en-US', {timeZone: TZ}));
}

function wallAt(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return wallNow();
  return new Date(new Date(Number(ms)).toLocaleString('en-US', {timeZone: TZ}));
}

/** Normalize American time phrases for easier matching. */
export function normalize(raw) {
  return String(raw || '')
    .trim()
    .replace(/[.,]/g, (ch) => (ch === ',' ? ' ' : '')) // drop periods (p.m. -> pm), commas to spaces
    .replace(/\bp\s*m\b/gi, 'pm')
    .replace(/\ba\s*m\b/gi, 'am')
    .replace(/\bnoon\b/gi, '12:00pm')
    .replace(/\bmidnight\b/gi, '12:00am')
    .replace(/\bstarting\s+at\b/gi, 'at')
    .replace(/\baround\b/gi, ' ')
    .replace(/\bat\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse a time fragment: 8pm, 8:30pm, 20:00, 6:30-7, 2ish, bare 8
 */
export function parseTimeFragment(text) {
  let s = normalize(text);
  if (!s) return null;

  // Strip leading filler left after normalize
  s = s.replace(/^(the|a|an)\s+/i, '').trim();

  // Ranges: take the start — 6:30-7, 6:30-7pm, 6-7pm, 6:30–7
  let m = s.match(/^(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*[-–—~to]+\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/i);
  if (m) {
    let left = m[1].trim();
    const right = m[2].trim();
    // If only the right side has am/pm, copy it to the left
    const rightAmpm = right.match(/(am|pm)$/i)?.[1];
    if (rightAmpm && !/(am|pm)$/i.test(left)) left = `${left}${rightAmpm}`;
    return parseTimeFragment(left);
  }

  // Fuzzy: 2ish / 2-ish
  m = s.match(/^(\d{1,2})(?:\s*)-?ish$/i);
  if (m) {
    let hour = Number(m[1]);
    if (hour < 0 || hour > 23) return null;
    if (hour >= 1 && hour <= 11) hour += 12; // meetings default PM
    if (hour === 12) {/* noon */}
    return {hour, minute: 0};
  }

  m = s.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/i);
  if (m) {
    let hour = Number(m[1]);
    const minute = Number(m[2]);
    const ampm = m[3]?.toLowerCase();
    if (minute > 59) return null;
    if (ampm) {
      if (hour < 1 || hour > 12) return null;
      if (ampm === 'pm' && hour < 12) hour += 12;
      if (ampm === 'am' && hour === 12) hour = 0;
    } else if (hour <= 12) {
      if (hour < 12) hour += 12;
    } else if (hour > 23) {
      return null;
    }
    return {hour, minute};
  }

  m = s.match(/^(\d{1,2})\s*(am|pm)$/i);
  if (m) {
    let hour = Number(m[1]);
    if (hour < 1 || hour > 12) return null;
    if (m[2].toLowerCase() === 'pm' && hour < 12) hour += 12;
    if (m[2].toLowerCase() === 'am' && hour === 12) hour = 0;
    return {hour, minute: 0};
  }

  m = s.match(/^(\d{1,2})$/);
  if (m) {
    let hour = Number(m[1]);
    if (hour >= 0 && hour <= 23) {
      if (hour >= 1 && hour <= 11) hour += 12;
      return {hour, minute: 0};
    }
  }
  return null;
}

function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function buildUtc(year, monthIndex, day, hour, minute) {
  if (monthIndex < 0 || monthIndex > 11) return null;
  if (day < 1 || day > daysInMonth(year, monthIndex)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const wall = `${year}-${pad(monthIndex + 1)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00`;
  return zonedTimeToUtc(wall, TZ);
}

function chooseYear(base, year, monthIndex, day, hour, minute, yearExplicit) {
  if (yearExplicit) return year;
  const y = base.getFullYear();
  const trial = new Date(y, monthIndex, day, hour, minute, 0, 0);
  if (trial.getTime() < base.getTime() - 60_000) return y + 1;
  return y;
}

/**
 * Parse a date-only token (no clock). Returns {year, monthIndex, day} in wall calendar.
 * Defaults time will be applied by caller (noon).
 */
export function parseDateOnly(text, {baseMs} = {}) {
  const base = wallAt(baseMs);
  const raw = normalize(text);
  if (!raw) return null;

  // Month [the] D(st)? [YYYY]
  let m = raw.match(
    new RegExp(
      `^(?:(${WEEKDAY_ALT})\\s+)?(${MONTH_ALT})\\.?\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+(\\d{4}))?$`,
      'i',
    ),
  );
  if (m) {
    const month = MONTHS[m[2].toLowerCase().replace(/\.$/, '')];
    const day = Number(m[3]);
    const yearExplicit = Boolean(m[4]);
    let year = yearExplicit ? Number(m[4]) : base.getFullYear();
    if (month == null || day < 1 || day > 31) return null;
    year = chooseYear(base, year, month, day, 12, 0, yearExplicit);
    return {year, monthIndex: month, day, yearExplicit};
  }

  // Numeric M/D[/YY]
  m = raw.match(/^(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?$/);
  if (m) {
    let month = Number(m[1]) - 1;
    let day = Number(m[2]);
    if (Number(m[1]) > 12 && Number(m[2]) <= 12) {
      day = Number(m[1]);
      month = Number(m[2]) - 1;
    }
    const yearExplicit = Boolean(m[3]);
    let year = yearExplicit ? Number(m[3]) : base.getFullYear();
    if (yearExplicit && year < 100) year += 2000;
    if (month < 0 || month > 11 || day < 1 || day > 31) return null;
    year = chooseYear(base, year, month, day, 12, 0, yearExplicit);
    return {year, monthIndex: month, day, yearExplicit};
  }

  return null;
}

/** Combine a parsed date-only with a time fragment (or noon). */
export function combineDateAndTime(dateParts, timeText, {baseMs} = {}) {
  if (!dateParts) return null;
  const time = timeText ? parseTimeFragment(timeText) : {hour: 12, minute: 0};
  if (!time) return null;
  const base = wallAt(baseMs);
  let {year, monthIndex, day, yearExplicit = false} = dateParts;
  // Re-evaluate the year against the real clock unless YYYY was explicit.
  year = chooseYear(base, year, monthIndex, day, time.hour, time.minute, yearExplicit);
  return buildUtc(year, monthIndex, day, time.hour, time.minute);
}

/** Wall-calendar parts for an instant in TZ (year pinned — no roll). */
export function wallDateParts(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return null;
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(new Date(Number(ms))).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]),
  );
  return {
    year: Number(parts.year),
    monthIndex: Number(parts.month) - 1,
    day: Number(parts.day),
    yearExplicit: true,
  };
}

/** Apply a clock fragment to an existing date instant (same wall day in TZ). */
export function applyTimeToDateMs(dateMs, timeText, {baseMs} = {}) {
  const parts = wallDateParts(dateMs);
  if (!parts) return null;
  return combineDateAndTime(parts, timeText, {baseMs: baseMs ?? dateMs});
}

function advanceToWeekday(base, want, {forceNextWeekIfSame = false} = {}) {
  const target = new Date(base);
  let add = (want - target.getDay() + 7) % 7;
  if (add === 0 && forceNextWeekIfSame) add = 7;
  if (add === 0 && target.getTime() <= base.getTime()) add = 7;
  target.setDate(target.getDate() + add);
  return target;
}

/**
 * Parse flexible American local times in America/New_York.
 * @param {string|string[]} parts
 * @param {{baseMs?: number}} [opts] — wall-clock reference for relative phrases
 */
export function parseWhen(parts, opts = {}) {
  const original = Array.isArray(parts) ? parts.join(' ') : String(parts || '');
  let raw = normalize(original);
  if (!raw) return null;

  // Absolute ISO / epoch
  if (/^\d{13}$/.test(raw)) return Number(raw);
  if (/^\d{10}$/.test(raw)) return Number(raw) * 1000;
  if (/^\d{4}-\d{2}-\d{2}/.test(original.trim()) || /T\d{2}:\d{2}/.test(original)) {
    const iso = Date.parse(original.trim());
    if (!Number.isNaN(iso)) return iso;
  }

  // Relative: in 30m / in 2h / in 1d
  const rel = raw.match(/^in\s+(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i);
  if (rel) {
    const n = Number(rel[1]);
    const u = rel[2].toLowerCase();
    const mult = u.startsWith('d') ? 86400000 : u.startsWith('h') ? 3600000 : 60000;
    const from = opts.baseMs != null ? Number(opts.baseMs) : Date.now();
    return from + n * mult;
  }

  const base = wallAt(opts.baseMs);

  // Strip optional leading "on "
  raw = raw.replace(/^on\s+/i, '');

  // tonight / today / tomorrow [time]
  let m = raw.match(/^(tonight|today|tomorrow)(?:\s+(.+))?$/i);
  if (m) {
    const kind = m[1].toLowerCase();
    const time = m[2] ? parseTimeFragment(m[2]) : (kind === 'tonight' ? {hour: 19, minute: 0} : {hour: 12, minute: 0});
    if (!time) return null;
    const target = new Date(base);
    if (kind === 'tomorrow') target.setDate(target.getDate() + 1);
    // tonight/today: same wall day as base
    return buildUtc(target.getFullYear(), target.getMonth(), target.getDate(), time.hour, time.minute);
  }

  // this Saturday [time]
  m = raw.match(new RegExp(`^this\\s+(${WEEKDAY_ALT})(?:\\s+(.+))?$`, 'i'));
  if (m) {
    const want = WEEKDAYS[m[1].toLowerCase()];
    const time = m[2] ? parseTimeFragment(m[2]) : {hour: 12, minute: 0};
    if (want == null || !time) return null;
    const target = advanceToWeekday(base, want, {forceNextWeekIfSame: false});
    // If same weekday and time already past, jump a week
    target.setHours(time.hour, time.minute, 0, 0);
    if (target.getTime() <= base.getTime()) {
      target.setDate(target.getDate() + 7);
    }
    return buildUtc(target.getFullYear(), target.getMonth(), target.getDate(), time.hour, time.minute);
  }

  // Weekday + Month [the] D + time  — "Saturday December the 12th 4 pm" / "Wednesday Dec 9 6PM"
  m = raw.match(
    new RegExp(
      `^(?:(${WEEKDAY_ALT})\\s+)?(${MONTH_ALT})\\.?\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+(\\d{4}))?\\s+(.+)$`,
      'i',
    ),
  );
  if (m) {
    const month = MONTHS[m[2].toLowerCase().replace(/\.$/, '')];
    const day = Number(m[3]);
    const yearExplicit = Boolean(m[4]);
    let year = yearExplicit ? Number(m[4]) : base.getFullYear();
    const time = parseTimeFragment(m[5]);
    if (time != null && month != null && day >= 1 && day <= 31) {
      year = chooseYear(base, year, month, day, time.hour, time.minute, yearExplicit);
      return buildUtc(year, month, day, time.hour, time.minute);
    }
  }

  // Month [the] D [year] time — without requiring time in first pattern when "the" present
  // (covered above). Date-only month form:
  const dateOnly = parseDateOnly(raw, {baseMs: opts.baseMs});
  if (dateOnly) {
    return buildUtc(dateOnly.year, dateOnly.monthIndex, dateOnly.day, 12, 0);
  }

  // Month day year time (legacy explicit)
  m = raw.match(
    new RegExp(
      `^(${MONTH_ALT})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s+(\\d{4})\\s+(.+)$`,
      'i',
    ),
  );
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = Number(m[3]);
    const time = parseTimeFragment(m[4]);
    if (time != null && month != null) {
      return buildUtc(year, month, day, time.hour, time.minute);
    }
  }

  // Numeric US date + time: 12/6/2026 8pm
  m = raw.match(/^(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?\s+(.+)$/);
  if (m) {
    let month = Number(m[1]) - 1;
    let day = Number(m[2]);
    if (Number(m[1]) > 12 && Number(m[2]) <= 12) {
      day = Number(m[1]);
      month = Number(m[2]) - 1;
    }
    const yearExplicit = Boolean(m[3]);
    let year = yearExplicit ? Number(m[3]) : base.getFullYear();
    if (yearExplicit && year < 100) year += 2000;
    const time = parseTimeFragment(m[4]);
    if (time != null && month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      year = chooseYear(base, year, month, day, time.hour, time.minute, yearExplicit);
      return buildUtc(year, month, day, time.hour, time.minute);
    }
  }

  // next <weekday> <time>
  m = raw.match(new RegExp(`^next\\s+(${WEEKDAY_ALT})\\s+(.+)$`, 'i'));
  if (m) {
    const want = WEEKDAYS[m[1].toLowerCase()];
    const time = parseTimeFragment(m[2]);
    if (time != null && want != null) {
      const target = advanceToWeekday(base, want, {forceNextWeekIfSame: true});
      return buildUtc(target.getFullYear(), target.getMonth(), target.getDate(), time.hour, time.minute);
    }
  }

  // today/tomorrow already handled. Weekday <time> (no month)
  m = raw.match(new RegExp(`^(${WEEKDAY_ALT})\\s+(.+)$`, 'i'));
  if (m) {
    const dayToken = m[1].toLowerCase();
    // If the rest looks like a month date, skip — handled above
    if (!new RegExp(`^(${MONTH_ALT})\\b`, 'i').test(m[2])) {
      const time = parseTimeFragment(m[2]);
      if (time != null) {
        const want = WEEKDAYS[dayToken];
        const target = new Date(base);
        target.setHours(time.hour, time.minute, 0, 0);
        let add = (want - target.getDay() + 7) % 7;
        if (add === 0 && target.getTime() <= base.getTime()) add = 7;
        target.setDate(target.getDate() + add);
        return buildUtc(target.getFullYear(), target.getMonth(), target.getDate(), time.hour, time.minute);
      }
    }
  }

  // Bare time only => today (or tomorrow if past) — but NOT for extract merge (caller decides)
  const bare = parseTimeFragment(raw);
  if (bare) {
    const target = new Date(base);
    target.setHours(bare.hour, bare.minute, 0, 0);
    if (target.getTime() <= base.getTime()) target.setDate(target.getDate() + 1);
    return buildUtc(target.getFullYear(), target.getMonth(), target.getDate(), bare.hour, bare.minute);
  }

  return null;
}

function zonedTimeToUtc(localIso, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const [y, mo, d, h, mi] = localIso.match(/\d+/g).map(Number);
  let lo = Date.UTC(y, mo - 1, d, h, mi) - 36 * 3600 * 1000;
  let hi = Date.UTC(y, mo - 1, d, h, mi) + 36 * 3600 * 1000;
  for (let i = 0; i < 40; i++) {
    const mid = Math.floor((lo + hi) / 2);
    const parts = Object.fromEntries(
      formatter
        .formatToParts(new Date(mid))
        .filter((p) => p.type !== 'literal')
        .map((p) => [p.type, p.value]),
    );
    const got = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    const want = Date.UTC(y, mo - 1, d, h, mi, 0);
    if (got === want) return mid;
    if (got < want) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.floor((lo + hi) / 2);
}

/** Test helper: format parsed result in TZ. */
export function debugParse(raw, opts = {}) {
  const ms = parseWhen(String(raw).split(/\s+/), opts);
  return ms == null ? null : {ms, label: formatWhen(ms), iso: new Date(ms).toISOString()};
}
