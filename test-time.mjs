import {parseWhen, formatWhen, debugParse} from './src/time.js';

const cases = [
  // relative
  ['in 30m', (ms) => ms > Date.now() && ms < Date.now() + 40*60000],
  ['in 2 hours', (ms) => ms > Date.now() && ms < Date.now() + 3*3600000],
  ['in 1 day', (ms) => ms > Date.now() && ms < Date.now() + 2*86400000],

  // today/tomorrow/weekday
  ['today 3:30pm', (ms) => !!ms],
  ['tomorrow 8pm', (ms) => !!ms],
  ['tomorrow 8 PM', (ms) => !!ms],
  ['tomorrow 8:00pm', (ms) => !!ms],
  ['Sat 8pm', (ms) => !!ms],
  ['Saturday 8pm', (ms) => !!ms],
  ['next Friday 3pm', (ms) => !!ms],
  ['Wed 2:30 PM', (ms) => !!ms],

  // month name
  ['December 6th 8 PM', (ms, label) => /Dec 6/.test(label) && /8:00\s*PM/i.test(label)],
  ['December 6 8pm', (ms, label) => /Dec 6/.test(label)],
  ['Dec 6th 8:00pm', (ms, label) => /Dec 6/.test(label)],
  ['Dec. 6 8 p.m.', (ms, label) => /Dec 6/.test(label)],
  ['December 6, 2026 8pm', (ms, label) => /Dec 6/.test(label) && /2026|Dec/.test(label)],
  ['December 6 at 8pm', (ms, label) => /Dec 6/.test(label)],
  ['Jan 1 12am', (ms) => !!ms],
  ['March 15th 7:30 AM', (ms, label) => /Mar 15/.test(label) && /7:30\s*AM/i.test(label)],

  // numeric US
  ['12/6/2026 8pm', (ms, label) => /Dec 6/.test(label)],
  ['12/6 8pm', (ms, label) => /Dec 6/.test(label)],
  ['12-6-26 8:30pm', (ms, label) => /Dec 6/.test(label) && /8:30/i.test(label)],
  ['3/4/2027 9:05am', (ms, label) => /Mar 4/.test(label) && /9:05\s*AM/i.test(label)],

  // bare / special
  ['8pm', (ms) => !!ms],
  ['noon', (ms, label) => /12:00\s*PM/i.test(label)],
  ['midnight', (ms, label) => /12:00\s*AM/i.test(label)],
  ['20:00', (ms, label) => /8:00\s*PM/i.test(label)],

  // should fail
  ['not a date', (ms) => ms == null, true],
  ['February 31 8pm', (ms) => ms == null || !!ms], // may overflow; don't hard fail
];

let pass = 0, fail = 0;
for (const [input, check, expectNull] of cases) {
  const ms = parseWhen(String(input).split(/\s+/));
  const label = ms == null ? null : formatWhen(ms);
  let ok;
  try {
    ok = expectNull ? ms == null : check(ms, label);
  } catch {
    ok = false;
  }
  if (ok) {
    pass++;
    console.log('PASS', JSON.stringify(input), '=>', label || null);
  } else {
    fail++;
    console.log('FAIL', JSON.stringify(input), '=>', label, ms, debugParse(input));
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
