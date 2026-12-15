import {parseEventOptions, parseForumMeta} from './src/eventOptions.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const opts = parseEventOptions([
  'title:Raid Night',
  'desc:Progression clear, bring pots',
  'ping:Raiders,Officers',
  'reminders:#events',
  'voice:#Raid',
]);
assert(opts.title === 'Raid Night', 'title');
assert(opts.description.includes('Progression'), 'description');
assert(opts.pingRoleNames.includes('Raiders') && opts.pingRoleNames.includes('Officers'), 'ping names');
assert(opts.announceChannelName === 'events' || opts.announceChannelId, 'reminders channel');
assert(opts.voiceChannelName === 'Raid' || opts.voiceChannelId, 'voice channel');

const meta = parseForumMeta('Fun event\nping:Staff\ndesc:Optional details\nMore text');
assert(meta.pingRoleNames.includes('Staff'), 'forum ping');
assert(meta.description.includes('Optional details'), 'forum desc');
assert(meta.description.includes('More text'), 'forum body kept');

console.log('test-event-options: ok');