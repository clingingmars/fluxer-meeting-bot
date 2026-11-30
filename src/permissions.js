/** Meeting permission checks: creator, manager roles, or active starter. */

const MANAGER_ROLE_NAMES = (
  process.env.MANAGER_ROLE_NAMES ||
  process.env.OFFICER_ROLE_NAMES ||
  'Admin,Moderator'
)
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

export async function memberHasManagerRole(guild, userId) {
  if (!guild || !userId) return false;
  try {
    const member = await guild.members.resolve(String(userId));
    const roleIds = member?.roles?.roleIds ? [...member.roles.roleIds] : [];
    let roles = [];
    if (member?.roles) {
      try {
        roles = [...(member.roles.cache?.values?.() || [])];
      } catch {}
    }
    if (!roles.length) {
      const all = await guild.fetchRoles().catch(() => []);
      roles = all.filter((r) => roleIds.includes(String(r.id)));
    }
    return roles.some((r) => MANAGER_ROLE_NAMES.includes(String(r.name || '').toLowerCase()));
  } catch (err) {
    console.error('manager role check failed', err);
    return false;
  }
}

/** @deprecated use memberHasManagerRole */
export const memberHasOfficerRole = memberHasManagerRole;

export async function canManageMeeting(guild, userId, meeting) {
  if (!userId) return false;
  if (meeting?.createdBy && String(meeting.createdBy) === String(userId)) return true;
  return memberHasManagerRole(guild, userId);
}

/**
 * Stop is allowed for: who started the recording, the scheduled meeting creator, or a manager role.
 */
export async function canStopRecording(guild, userId, session, meeting = null) {
  if (!userId) return false;
  if (session?.startedBy && String(session.startedBy) === String(userId)) return true;
  if (meeting?.createdBy && String(meeting.createdBy) === String(userId)) return true;
  if (session?.createdBy && String(session.createdBy) === String(userId)) return true;
  return memberHasManagerRole(guild, userId);
}
