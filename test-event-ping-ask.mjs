import {
  buildPingAskContent,
  needsWhen,
  parseWhenFromAskReply,
  resolvePingAskReply,
  stripWhenTokens,
} from './src/eventPingAsk.js';
import {extractWhenFromText} from './src/extractWhen.js';
import {formatWhen} from './src/time.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// --- copy ---
const missingWhen = {
  id: 'abc',
  title: 'Meetup',
  awaitingWhen: true,
  startAt: null,
};
const askMissing = buildPingAskContent(missingWhen);
assert(askMissing.includes('date/time'), 'missing when ask mentions date/time');
assert(askMissing.includes('role') || askMissing.includes('ping'), 'missing when ask still mentions ping');
assert(needsWhen(missingWhen), 'needsWhen for awaitingWhen');

const uncertain = {
  id: 'def',
  title: 'Open House',
  startAt: Date.parse('2026-12-05T12:00:00-05:00'),
  timeUncertain: true,
};
const askUncertain = buildPingAskContent(uncertain);
assert(askUncertain.includes('unsure') || askUncertain.includes('noon'), 'uncertain ask mentions noon/unsure');
assert(askUncertain.includes('8pm') || askUncertain.includes('clock'), 'uncertain ask hints at clock time');

const normal = {
  id: 'ghi',
  title: 'Raid',
  startAt: Date.parse('2026-12-20T20:00:00-05:00'),
  pingLabels: ['Raiders'],
  pingRoleIds: ['1'],
};
const askNormal = buildPingAskContent(normal);
assert(askNormal.includes('suggested ping') || askNormal.includes('Raiders'), 'normal ask mentions suggested ping');
assert(!askNormal.includes('date/time'), 'normal ask does not ask for when');

// --- parse when from reply ---
// Use a future absolute date so tests stay valid regardless of "today".
const futureWhen = 'December 20 2026 8pm';
const sat8 = parseWhenFromAskReply(futureWhen, {baseMs: Date.now()});
assert(sat8 != null && sat8 > Date.now(), 'December 20 2026 8pm parses');

const withNone = parseWhenFromAskReply('December 20 2026 8pm none', {baseMs: Date.now()});
assert(withNone != null, 'December 20 2026 8pm none still parses when');

const preferDate = Date.parse('2026-12-20T12:00:00-05:00');
const clockOnDate = parseWhenFromAskReply('8pm', {
  baseMs: Date.now(),
  preferDateMs: preferDate,
});
assert(clockOnDate != null, '8pm anchors to preferDateMs');
assert(Math.abs(clockOnDate - Date.parse('2026-12-20T20:00:00-05:00')) < 60_000, 'anchored 8pm is Dec 20 8pm ET');

assert(parseWhenFromAskReply('none') == null, 'bare none is not a when');
assert(parseWhenFromAskReply('yes') == null, 'bare yes is not a when');

const withRole = parseWhenFromAskReply('December 20 2026 8pm Raiders', {baseMs: Date.now()});
assert(withRole != null, 'when + role name still parses when');
assert(Math.abs(withRole - sat8) < 60_000, 'when + role matches plain when');

const morningOnDate = parseWhenFromAskReply('10am', {
  baseMs: Date.now(),
  preferDateMs: preferDate,
});
assert(morningOnDate != null, '10am anchors to preferDateMs');
assert(
  Math.abs(morningOnDate - Date.parse('2026-12-20T10:00:00-05:00')) < 60_000,
  '10am stays on Dec 20 (does not roll to next day from noon base)',
);

assert(stripWhenTokens('Saturday 8pm Raiders').toLowerCase().includes('raiders'), 'strip keeps role');
assert(!/\d/.test(stripWhenTokens('Saturday 8pm')), 'strip removes clock from Saturday 8pm');

// Relative weekday without clock is uncertain
const thisSat = extractWhenFromText('Meetup', 'this Saturday', {
  baseMs: Date.parse('2026-12-01T12:00:00-05:00'),
});
assert(thisSat?.uncertain === true, 'this Saturday without clock should be uncertain');

// --- resolve replies ---
const guildStub = null;

{
  const r = await resolvePingAskReply(guildStub, missingWhen, 'December 20 2026 8pm none');
  assert(r.ok, `missing when + none should ok: ${r.error}`);
  assert(r.patch.startAt != null, 'sets startAt');
  assert(r.patch.awaitingWhen === false, 'clears awaitingWhen');
  assert(r.pingLabel === 'none', 'ping none');
  assert(r.whenLabel, 'has whenLabel');
}

{
  const r = await resolvePingAskReply(guildStub, missingWhen, 'none');
  assert(!r.ok, 'none alone while awaiting when should fail');
}

{
  const uncertainFuture = {
    ...uncertain,
    startAt: preferDate,
  };
  const r = await resolvePingAskReply(guildStub, uncertainFuture, '8pm none');
  assert(r.ok, `uncertain 8pm none: ${r.error}`);
  assert(r.patch.startAt != null, 'updates startAt from 8pm');
  assert(r.patch.timeUncertain === false, 'clears timeUncertain');
  assert(r.pingLabel === 'none', 'ping none after 8pm');
}

{
  const r = await resolvePingAskReply(guildStub, uncertain, 'yes');
  assert(r.ok, `uncertain yes accepts noon: ${r.error}`);
  assert(r.patch.timeUncertain === false, 'clears uncertain on yes');
  assert(r.patch.startAt == null, 'keeps existing startAt (no patch)');
}

{
  const r = await resolvePingAskReply(guildStub, normal, 'none');
  assert(r.ok, `normal none: ${r.error}`);
  assert(r.pingLabel === 'none', 'clears ping');
  assert(!r.whenLabel, 'no when change');
}

console.log('test-event-ping-ask: ok');
