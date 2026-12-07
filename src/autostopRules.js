/** Pure rules for stopping a recording when the voice channel stays empty. */

const parsed = Number(process.env.AUTO_STOP_EMPTY_MS);
export const AUTO_STOP_EMPTY_MS =
  Number.isFinite(parsed) && parsed > 0 ? parsed : 5 * 60 * 1000;

/** True when at least one non-bot user id is present. */
export function humansPresent(userIds = [], botId = null) {
  const bot = botId != null && botId !== '' ? String(botId) : null;
  return userIds.some((id) => {
    const uid = id != null ? String(id) : '';
    return uid && uid !== bot;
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
