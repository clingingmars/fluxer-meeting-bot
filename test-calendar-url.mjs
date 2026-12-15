import assert from 'node:assert/strict';
import {
  calendarSubscribeHelp,
  calendarUrlForDisplay,
  calendarUrlVerified,
  gatherPublicUrl,
  resetCalendarVerificationCache,
  setCalendarVerifyFetch,
} from './src/gather.js';

const PUBLIC = gatherPublicUrl();
const origEnv = process.env.CALENDAR_URL_VERIFIED;
delete process.env.CALENDAR_URL_VERIFIED;

try {
  // 1. Network / DNS error -> hidden
  resetCalendarVerificationCache();
  setCalendarVerifyFetch(async () => {
    throw new Error('ENOTFOUND');
  });
  assert.equal(await calendarUrlVerified(), false, 'network error should be unverified');
  assert.equal(await calendarUrlForDisplay(PUBLIC), '', 'network error should hide PUBLIC');
  assert.equal(
    await calendarUrlForDisplay(`${PUBLIC}/event/abc`),
    '',
    'network error should hide event url',
  );
  assert.equal(
    (await calendarSubscribeHelp()).includes(PUBLIC),
    false,
    'subscribe help should hide PUBLIC when unverified',
  );

  // 2. 503 error -> hidden
  resetCalendarVerificationCache();
  setCalendarVerifyFetch(async () => ({ok: false, status: 503}));
  assert.equal(await calendarUrlVerified(), false, '503 should be unverified');
  assert.equal(await calendarUrlForDisplay(PUBLIC), '', '503 should hide PUBLIC');

  // 3. 200 OK on HEAD -> shown
  resetCalendarVerificationCache();
  let calls = 0;
  setCalendarVerifyFetch(async (url, opts) => {
    calls += 1;
    assert.equal(opts.method, 'HEAD');
    return {ok: true, status: 200};
  });
  assert.equal(await calendarUrlVerified(), true, '200 HEAD should be verified');
  assert.equal(await calendarUrlForDisplay(PUBLIC), PUBLIC, '200 should show PUBLIC');
  assert.equal(calls, 1, 'cached result should reuse first probe');
  assert.equal(
    (await calendarSubscribeHelp()).includes(PUBLIC),
    true,
    'subscribe help should include PUBLIC when verified',
  );

  // 4. HEAD 405 -> fallback to GET 200
  resetCalendarVerificationCache();
  const methods = [];
  setCalendarVerifyFetch(async (_url, opts) => {
    methods.push(opts.method);
    if (opts.method === 'HEAD') return {ok: false, status: 405};
    return {ok: true, status: 200};
  });
  assert.equal(await calendarUrlVerified(), true, '405 HEAD -> 200 GET should verify');
  assert.deepEqual(methods, ['HEAD', 'GET']);

  // 5. PUBLIC 200 but event subpage 404 -> PUBLIC shown, 404 subpage hidden
  resetCalendarVerificationCache();
  setCalendarVerifyFetch(async (url) => {
    if (url.endsWith('/event/missing')) return {ok: false, status: 404};
    return {ok: true, status: 200};
  });
  assert.equal(await calendarUrlForDisplay(PUBLIC), PUBLIC, 'working PUBLIC should display');
  assert.equal(
    await calendarUrlForDisplay(`${PUBLIC}/event/missing`),
    '',
    '404 event page should not display',
  );
  assert.equal(await calendarUrlForDisplay(null), '', 'null url should return empty');
  assert.equal(await calendarUrlForDisplay(''), '', 'empty url should return empty');

  // 6. Concurrent deduplication
  resetCalendarVerificationCache();
  let concurrentCalls = 0;
  setCalendarVerifyFetch(async () => {
    concurrentCalls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return {ok: true, status: 200};
  });
  const results = await Promise.all([
    calendarUrlVerified(),
    calendarUrlVerified(),
    calendarUrlForDisplay(PUBLIC),
  ]);
  assert.deepEqual(results, [true, true, PUBLIC]);
  assert.equal(concurrentCalls, 1, 'concurrent checks should share one probe');

  // 7. Recovery from failure with force re-check
  resetCalendarVerificationCache();
  let healthy = false;
  setCalendarVerifyFetch(async () => ({ok: healthy, status: healthy ? 200 : 502}));
  assert.equal(await calendarUrlForDisplay(PUBLIC), '', 'initially unhealthy');
  healthy = true;
  assert.equal(await calendarUrlForDisplay(PUBLIC), '', 'cached failure within TTL');
  assert.equal(
    await calendarUrlForDisplay(PUBLIC, {force: true}),
    PUBLIC,
    'force re-check observes recovery',
  );

  console.log('calendar url verification tests ok');
} finally {
  setCalendarVerifyFetch(null);
  resetCalendarVerificationCache();
  if (origEnv === undefined) delete process.env.CALENDAR_URL_VERIFIED;
  else process.env.CALENDAR_URL_VERIFIED = origEnv;
}
