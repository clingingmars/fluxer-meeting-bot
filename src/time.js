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

function pad(n) {
  return String(n).padStart(2, '0');
}

function wallNow() {
  return new Date(new Date().toLocaleString('en-US', {timeZone: TZ}));
}

/** Normalize American time phrases for easier matching. */
function normalize(raw) {
  return String(raw || '')
    .trim()
    .replace(/[.,]/g, (ch) => (ch === ',' ? ' ' : '')) // drop periods (p.m. -> pm), commas to spaces
    .replace(/\bp\s*m\b/gi, 'pm')
    .replace(/\ba\s*m\b/gi, 'am')
    .replace(/\bnoon\b/gi, '12:00pm')
    .replace(/\bmidnight\b/gi, '12:00am')
    .replace(/\bat\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse a time fragment: 8pm, 8 pm, 8:30pm, 8:30 PM, 20:00, 8
 * Bare hour 1-12 without am/pm is treated as ambiguous -> prefer pm for meeting hours 1-11? 
 * Better: require am/pm for 1-12 unless 24h (>=13) or exactly with minutes in 24h form.
 * For bare "8" assume pm (club meetings). For "8:00" without ampm also assume pm if hour<=12.
 */
function parseTimeFragment(text) {
  const s = normalize(text);
  if (!s) return null;

  let m = s.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/i);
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
      // American meetings: bare 1-12:mm defaults to PM
      if (hour < 12) hour += 12;
      // 12:mm bare => noon (12), already correct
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
      // bare hour: 13-23 = 24h; 1-12 default PM for meetings; 0 = midnight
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

/** Parse flexible American local times in America/New_York. */
export function parseWhen(parts) {
  const original = Array.isArray(parts) ? parts.join(' ') : String(parts || '');
  const raw = normalize(original);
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
    return Date.now() + n * mult;
  }

  const base = wallNow();

  // Split date-ish prefix and trailing time
  // Try month-name forms first
  let m = raw.match(
    /^(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?\s+(.+)$/i,
  );
  if (m) {
    const month = MONTHS[m[1].toLowerCase().replace(/\.$/, '')];
    const day = Number(m[2]);
    const yearExplicit = Boolean(m[3]);
    let year = yearExplicit ? Number(m[3]) : base.getFullYear();
    const time = parseTimeFragment(m[4]);
    if (time == null || month == null || day < 1 || day > 31) return null;
    year = chooseYear(base, year, month, day, time.hour, time.minute, yearExplicit);
    return buildUtc(year, month, day, time.hour, time.minute);
  }

  // Month day, year time with comma already normalized away: "December 6 2026 8pm"
  m = raw.match(
    /^(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s+(\d{4})\s+(.+)$/i,
  );
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = Number(m[3]);
    const time = parseTimeFragment(m[4]);
    if (time == null || month == null) return null;
    return buildUtc(year, month, day, time.hour, time.minute);
  }

  // Numeric US date: 12/6/2026 8pm, 12/6 8pm, 12-6-26 8:30pm
  m = raw.match(/^(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?\s+(.+)$/);
  if (m) {
    let month = Number(m[1]) - 1;
    let day = Number(m[2]);
    // only swap if clearly D/M (first > 12)
    if (Number(m[1]) > 12 && Number(m[2]) <= 12) {
      day = Number(m[1]);
      month = Number(m[2]) - 1;
    }
    const yearExplicit = Boolean(m[3]);
    let year = yearExplicit ? Number(m[3]) : base.getFullYear();
    if (yearExplicit && year < 100) year += 2000;
    const time = parseTimeFragment(m[4]);
    if (time == null || month < 0 || month > 11 || day < 1 || day > 31) return null;
    year = chooseYear(base, year, month, day, time.hour, time.minute, yearExplicit);
    return buildUtc(year, month, day, time.hour, time.minute);
  }

  // next <weekday> <time>
  m = raw.match(/^next\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat)\s+(.+)$/i);
  if (m) {
    const want = WEEKDAYS[m[1].toLowerCase()];
    const time = parseTimeFragment(m[2]);
    if (time == null || want == null) return null;
    let target = new Date(base);
    target.setHours(time.hour, time.minute, 0, 0);
    let add = (want - target.getDay() + 7) % 7;
    if (add === 0) add = 7; // next always future week if same day
    target.setDate(target.getDate() + add);
    return buildUtc(target.getFullYear(), target.getMonth(), target.getDate(), time.hour, time.minute);
  }

  // today/tomorrow/weekday <time>
  m = raw.match(/^(today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat)\s+(.+)$/i);
  if (m) {
    const dayToken = m[1].toLowerCase();
    const time = parseTimeFragment(m[2]);
    if (time == null) return null;
    let target = new Date(base);
    target.setHours(time.hour, time.minute, 0, 0);
    if (dayToken === 'tomorrow') {
      target.setDate(target.getDate() + 1);
    } else if (dayToken !== 'today') {
      const want = WEEKDAYS[dayToken];
      const cur = target.getDay();
      let add = (want - cur + 7) % 7;
      if (add === 0 && target.getTime() <= base.getTime()) add = 7;
      target.setDate(target.getDate() + add);
    } else if (target.getTime() <= base.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return buildUtc(target.getFullYear(), target.getMonth(), target.getDate(), time.hour, time.minute);
  }

  // Bare time only => today (or tomorrow if past)
  const bare = parseTimeFragment(raw);
  if (bare) {
    let target = new Date(base);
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
export function debugParse(raw) {
  const ms = parseWhen(String(raw).split(/\s+/));
  return ms == null ? null : {ms, label: formatWhen(ms), iso: new Date(ms).toISOString()};
}
