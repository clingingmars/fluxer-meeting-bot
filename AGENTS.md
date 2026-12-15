# VDC Meeting Bot (Event Bot) — agent ops

## Never restart during a live meeting

If a meeting is **in progress** (`status: "recording"` in `data/meetings.json`, or the bot is in a VC recording), **do not**:

- `docker compose up -d --build meeting-bot`
- `docker compose restart meeting-bot`
- recreate/kill the `meeting-bot` container
- any other deploy that drops the bot from voice

A container recreate clears in-memory recording state and kicks the bot out of the call.

**Before any bot redeploy**, run:

```bash
./scripts/check-safe-to-deploy.sh
```

Only proceed if that exits 0. If it blocks, wait until the meeting ends (`!meeting stop` / status no longer `recording`), then deploy.

Code edits on disk are fine; shipping them via rebuild is not, until the meeting is over.

## Related compose projects

- **Gather calendar store:** `/home/admin/gather` (API on `127.0.0.1:8090` / `gather:8090` — private)
- **Authenticated calendar UI:** `/home/admin/vdc-calendar` (`calendar-gate:3100`); `calendar.vetusdominium.com` proxies here only
- **Retention:** `/home/admin/vdc-retention-bot` — never rebuild meeting-bot while deploying retention-bot

## Data files

- `data/meetings.json` — meetings (may include `gatherEventId` / `gatherUrl`)
- `data/events.json` — calendar events (description, pings, RSVP, forum source, Gather ids)
