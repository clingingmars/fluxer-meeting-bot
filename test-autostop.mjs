import {
  AUTO_STOP_EMPTY_MS,
  humansPresent,
  shouldAutoStop,
} from './src/autostopRules.js';

if (AUTO_STOP_EMPTY_MS !== 5 * 60 * 1000) {
  throw new Error(`expected default empty stop of 5 minutes, got ${AUTO_STOP_EMPTY_MS}`);
}

if (humansPresent([])) throw new Error('empty list should have no humans');
if (humansPresent(['bot'], 'bot')) throw new Error('bot alone is not a human');
if (!humansPresent(['alice'], 'bot')) throw new Error('alice should count');
if (!humansPresent(['bot', 'alice'], 'bot')) throw new Error('alice with bot should count');
if (humansPresent([null, '', 'bot'], 'bot')) throw new Error('blank ids should not count');
if (humansPresent(['meeting-bot', 'music-bot'], ['meeting-bot', 'music-bot'])) {
  throw new Error('other bots should not count as humans');
}
if (humansPresent(['meeting-bot', 'music-bot', 'alice'], new Set(['meeting-bot', 'music-bot'])) !== true) {
  throw new Error('human with other bots should still count');
}
if (humansPresent(['music-bot'], ['meeting-bot', 'music-bot'])) {
  throw new Error('music bot alone should not count as human');
}

const now = Date.UTC(2026, 11, 6, 20, 0, 0);
if (shouldAutoStop({emptySince: null, now})) throw new Error('null emptySince should not stop');
if (shouldAutoStop({emptySince: now, now})) throw new Error('just emptied should not stop yet');
if (shouldAutoStop({emptySince: now - AUTO_STOP_EMPTY_MS + 1, now})) {
  throw new Error('one ms early should not stop');
}
if (!shouldAutoStop({emptySince: now - AUTO_STOP_EMPTY_MS, now})) {
  throw new Error('exactly 5 minutes empty should stop');
}
if (!shouldAutoStop({emptySince: now - AUTO_STOP_EMPTY_MS - 1, now})) {
  throw new Error('more than 5 minutes empty should stop');
}
if (!shouldAutoStop({emptySince: now - 1000, now, emptyMs: 1000})) {
  throw new Error('custom emptyMs should be honored');
}
if (shouldAutoStop({emptySince: 'nope', now})) throw new Error('invalid emptySince should not stop');

console.log('autostop tests ok');
