/** Pure rules for when a scheduled meeting may start on its own. */

export const AUTO_START_EARLY_MS = 30 * 60 * 1000;
export const AUTO_START_LATE_MS = 24 * 3600 * 1000;

export function inAutoStartWindow(meeting, now = Date.now()) {
  if (!meeting?.startAt || !meeting.voiceChannelId || !meeting.guildId) return false;
  if (!['scheduled', 'notified'].includes(meeting.status)) return false;
  if (now < meeting.startAt - AUTO_START_EARLY_MS) return false;
  if (now > meeting.startAt + AUTO_START_LATE_MS) return false;
  return true;
}

function pingsEveryone(meeting) {
  if (meeting.pingEveryone || meeting.pingHere) return true;
  const everyoneId = meeting.guildId ? String(meeting.guildId) : null;
  if (everyoneId && (meeting.pingRoleIds || []).some((id) => String(id) === everyoneId)) return true;
  return (meeting.pingLabels || []).some((name) => {
    const label = String(name || '').trim().toLowerCase().replace(/^@+/, '');
    return label === 'everyone' || label === 'here';
  });
}

/**
 * Creator, a specifically pinged user, or a member of a role this meeting pings.
 * @everyone / @here means anyone in the voice channel qualifies.
 */
export function userTriggersAutoStart(meeting, userId, memberRoleIds = []) {
  const id = String(userId || '');
  if (!id) return false;
  if (meeting.createdBy && String(meeting.createdBy) === id) return true;
  if ((meeting.pingUserIds || []).some((uid) => String(uid) === id)) return true;
  if (pingsEveryone(meeting)) return true;
  const everyoneId = meeting.guildId ? String(meeting.guildId) : null;
  const wanted = new Set(
    (meeting.pingRoleIds || []).map(String).filter((roleId) => roleId !== everyoneId),
  );
  return memberRoleIds.some((roleId) => wanted.has(String(roleId)));
}
