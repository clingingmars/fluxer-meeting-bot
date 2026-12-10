# VDC Meeting Bot — agent ops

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

## Related: retention bot

Retention lives in a **separate** compose project: `/home/admin/vdc-retention-bot`.
Never rebuild meeting-bot while deploying retention-bot. Prefer `docker compose up -d --build retention-bot` only from that directory, with `DRY_RUN=true` until verified.
