import {
  noteVoiceState,
  usersInChannel,
  speakersInChannel,
  isSpeakingPresence,
  replaceStageChannelVoiceStates,
} from './src/voicePresence.js';
import {
  isStageChannel,
  isVoiceOrStageChannel,
  isGuildVoiceOrStageChannel,
  stageTopicFromTitle,
} from './src/voiceChannels.js';

if (stageTopicFromTitle('x'.repeat(200)).length !== 120) {
  throw new Error('stage topic should trim to 120 chars');
}
if (stageTopicFromTitle('  Hello  ') !== 'Hello') {
  throw new Error('stage topic should trim whitespace');
}
if (!isVoiceOrStageChannel({type: 2}) || !isVoiceOrStageChannel({type: 13})) {
  throw new Error('voice and stage types should be accepted');
}
if (isStageChannel({type: 2}) || !isStageChannel({type: 13})) {
  throw new Error('only type 13 is a stage channel');
}
if (!isVoiceOrStageChannel({isVoiceBased: () => true}) || isStageChannel({isStage: () => false, type: 2})) {
  throw new Error('isVoiceBased / isStage helpers should be honored');
}
if (!isGuildVoiceOrStageChannel({type: 13, guildId: 'g1'}, 'g1')) {
  throw new Error('same-guild stage should be accepted');
}
if (isGuildVoiceOrStageChannel({type: 13, guildId: 'g2'}, 'g1')) {
  throw new Error('cross-guild stage snowflake must be rejected');
}
if (isGuildVoiceOrStageChannel({type: 0, guildId: 'g1'}, 'g1')) {
  throw new Error('text channel must not count as voice/stage');
}

noteVoiceState('g1', 'alice', 'vc1');
noteVoiceState('g1', 'bob', 'stage1', {suppress: true});
noteVoiceState('g1', 'carol', 'stage1', {suppress: false, request_to_speak_timestamp: null});
noteVoiceState('g1', 'dave', 'stage1', {
  suppress: false,
  request_to_speak_timestamp: '2026-12-11T00:00:00.000Z',
});

if (usersInChannel('g1', 'stage1').sort().join() !== 'bob,carol,dave') {
  throw new Error(`expected all stage members, got ${usersInChannel('g1', 'stage1')}`);
}
if (speakersInChannel('g1', 'stage1').join() !== 'carol') {
  throw new Error(`only carol should be a speaker, got ${speakersInChannel('g1', 'stage1')}`);
}
if (speakersInChannel('g1', 'vc1').join() !== 'alice') {
  throw new Error('VC member without stage flags should count as speaking');
}
if (!isSpeakingPresence({channelId: 'x', suppress: null, requestToSpeak: null})) {
  throw new Error('null stage flags should count as speaking (regular VC)');
}
if (isSpeakingPresence({channelId: 'x', suppress: true, requestToSpeak: null})) {
  throw new Error('audience should not count as speaking');
}

replaceStageChannelVoiceStates('g1', 'stage1', [
  {user_id: 'erin', channel_id: 'stage1', suppress: false, request_to_speak_timestamp: null},
]);
if (usersInChannel('g1', 'stage1').join() !== 'erin') {
  throw new Error('stage sync should replace only that channel');
}
if (usersInChannel('g1', 'vc1').join() !== 'alice') {
  throw new Error('stage sync must keep other channels');
}

console.log('voice presence tests ok');
