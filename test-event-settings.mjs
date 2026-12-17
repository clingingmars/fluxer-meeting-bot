import assert from 'node:assert/strict';
import {parseEventsEnabledFlag} from './src/eventSettings.js';
import {mergeRsvpAudience} from './src/rsvp.js';

assert.equal(parseEventsEnabledFlag(undefined), true);
assert.equal(parseEventsEnabledFlag(''), true);
assert.equal(parseEventsEnabledFlag('true'), true);
assert.equal(parseEventsEnabledFlag('1'), true);
assert.equal(parseEventsEnabledFlag('false'), false);
assert.equal(parseEventsEnabledFlag('0'), false);
assert.equal(parseEventsEnabledFlag('OFF'), false);
assert.equal(parseEventsEnabledFlag('no'), false);

assert.deepEqual(mergeRsvpAudience('op1', ['a', 'b', 'op1'], 'bot'), ['op1', 'a', 'b']);
assert.deepEqual(mergeRsvpAudience(null, ['bot', 'a'], 'bot'), ['a']);
assert.deepEqual(mergeRsvpAudience('op', [], 'bot'), ['op']);
assert.deepEqual(mergeRsvpAudience('bot', ['bot'], 'bot'), []);

console.log('test-event-settings: ok');
