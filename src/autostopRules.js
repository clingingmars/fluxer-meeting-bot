/** Pure rules for stopping a recording when the voice channel stays empty. */

const parsed = Number(process.env.AUTO_STOP_EMPTY_MS);
export const AUTO_STOP_EMPTY_MS =
  Number.isFinite(parsed) && parsed > 0 ? parsed : 5 * 60 * 1000;

function excludedBotIds(botIds) {
  const excluded = new Set();
  if (botIds == null || botIds === '') return excluded;
  if (typeof botIds === 'string' || typeof botIds === 'number') {
    excluded.add(String(botIds));
    return excluded;
  }
  for (const id of botIds) {
    if (id != null && id !== '') excluded.add(String(id));
  }
  return excluded;
}

/**
 * True when at least one non-bot user id is present.
 * `botIds` may be one id or a list/set of bot account ids to ignore.
 */
export function humansPresent(userIds = [], botIds = null) {
  const excluded = excludedBotIds(botIds);
  return userIds.some((id) => {
    const uid = id != null ? String(id) : '';
    return uid && !excluded.has(uid);
  });
}

/** True once the channel has been empty long enough to stop recording. */
export function shouldAutoStop({emptySince, now = Date.now(), emptyMs = AUTO_STOP_EMPTY_MS} = {}) {
  if (emptySince == null) return false;
  const since = Number(emptySince);
  if (!Number.isFinite(since)) return false;
  const wait = Number(emptyMs);
  if (!Number.isFinite(wait) || wait <= 0) return false;
  return now - since >= wait;
}
