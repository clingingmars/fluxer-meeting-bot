/** Seed Fluxer RSVP reactions on event announcement messages. */

export const RSVP_YES = '✅';
export const RSVP_NO = '❌';

export async function seedRsvpReactions(message) {
  if (!message?.react) return false;
  try {
    await message.react(RSVP_YES);
    await message.react(RSVP_NO);
    return true;
  } catch (err) {
    console.error('rsvp react failed', message?.id, err?.message || err);
    return false;
  }
}
