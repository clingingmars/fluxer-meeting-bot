import {inAutoStartWindow, userTriggersAutoStart, AUTO_START_EARLY_MS} from './src/autostartRules.js';

const start = Date.UTC(2026, 11, 6, 20, 0, 0);
const meeting = {
  status: 'scheduled',
  startAt: start,
  voiceChannelId: 'vc',
  guildId: 'guild',
  createdBy: 'creator',
  pingRoleIds: ['role-comms'],
  pingUserIds: [],
  pingLabels: ['Communications'],
};

if (inAutoStartWindow(meeting, start - AUTO_START_EARLY_MS - 1)) throw new Error('too early');
if (!inAutoStartWindow(meeting, start - AUTO_START_EARLY_MS)) throw new Error('30 min before should open');
if (!inAutoStartWindow(meeting, start + 60_000)) throw new Error('after start should stay open');
if (inAutoStartWindow({...meeting, status: 'recording'}, start)) throw new Error('recording is not a start window');
if (inAutoStartWindow({...meeting, status: 'completed'}, start)) throw new Error('completed is not a start window');

if (!userTriggersAutoStart(meeting, 'creator', [])) throw new Error('creator');
if (!userTriggersAutoStart(meeting, 'member', ['role-comms'])) throw new Error('pinged role');
if (userTriggersAutoStart(meeting, 'stranger', ['other'])) throw new Error('stranger should not trigger');
if (!userTriggersAutoStart({...meeting, pingEveryone: true, pingRoleIds: []}, 'anyone', [])) {
  throw new Error('everyone ping');
}
if (!userTriggersAutoStart({...meeting, pingRoleIds: [], pingUserIds: ['named']}, 'named', [])) {
  throw new Error('pinged user');
}

console.log('autostart tests ok');
