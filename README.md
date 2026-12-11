# Fluxer Meeting Bot

Self-hosted [Fluxer](https://fluxer.app) bot that records voice meetings, posts **Word (.docx)** notes (summary + transcript), and schedules reminders.

## Features

- `!meeting start` / `!meeting stop` — record a voice or **stage** channel, transcribe with Whisper, optional LLM summary
- Stage-aware: starts a live stage when needed, joins as a speaker when permitted, records speakers (not audience)
- Autostops recording after **5 minutes** with no human speakers left (audience-only does not keep a stage recording alive)
- `!meeting rejoin` — re-attach to VC/stage if the bot drops mid-meeting (also auto-retries once)
- Skips Whisper on empty recordings so notes still deliver; suppresses schedule alerts after `start`
- `!meeting schedule <when> | title:… | voice:#…` — announce + timed alerts
- Configurable notes / reminders channels (including forums), role pings, alert offsets
- Templates via `data/templates.json`
- Forum-aware posts (`createPost`, optional `meetings` tag, pin announcements/reminders)
- Manager-role permissions for edit/cancel (env-configurable)

## Requirements

- Node.js **22.13+** (or Docker)
- A Fluxer application + bot token on **your** instance
- Bot invited to the community with permission to join voice/stages, send messages, manage threads/pins as needed
- For stages: `MUTE_MEMBERS` or stage moderator (`MODERATE_STAGE` / manage+mute+move) so the bot can become a speaker and start a stage when recording

## Quick start (Docker)

```bash
cp .env.example .env
# set FLUXER_INSTANCE_URL and FLUXER_BOT_TOKEN
cp data/templates.example.json data/templates.json   # optional
docker compose up -d --build
docker compose logs -f meeting-bot
```

Then in Fluxer:

```
!meeting help
!meeting schedule tomorrow 3pm | title:Staff sync | voice:#General | reminders:#announcements | notes:#meeting-notes | ping:Staff
```

## Configuration

See `.env.example`. Important variables:

| Variable | Purpose |
|---|---|
| `FLUXER_INSTANCE_URL` | Your Fluxer origin (required) |
| `FLUXER_BOT_TOKEN` | Bot token (required) |
| `TZ` | IANA timezone for parsing/display (default `America/New_York`) |
| `MANAGER_ROLE_NAMES` | Roles that can edit/cancel (default `Admin,Moderator`) |
| `DEFAULT_REMIND_MINUTES` | Alert offsets before start |
| `AUTO_STOP_EMPTY_MS` | Empty-VC autostop delay in ms (default `300000` = 5 minutes) |
| `OPENAI_*` | Optional OpenAI-compatible summary API |

## Templates

Copy `data/templates.example.json` to `data/templates.json` and point channels/roles at **your** community. With no file, templates are empty.

```
!meeting templates
!meeting schedule staff | December 6th 8 PM
```

## Commands

| Command | Description |
|---|---|
| `!meeting help` | Full help |
| `!meeting start …` | Start recording |
| `!meeting stop` | Stop, transcribe, deliver notes |
| `!meeting rejoin` | Rejoin VC for an active recording |
| `!meeting schedule …` | Schedule + announce |
| `!meeting edit <id> …` | Partial update |
| `!meeting list` / `status` / `cancel <id>` / `templates` | Management |

Alias: `!meet …`

## Privacy notes

- Audio is transcribed by the bundled **faster-whisper** container on your host by default.
- LLM summaries are **optional** and only sent if you configure an API key. Prefer providers that match your retention policy.
- Do not commit `.env`, tokens, or `data/meetings.json`.

## Deploy

Use Docker Compose on the host. **Never rebuild or restart while a meeting is recording** — recreating the container drops the bot from voice and clears its in-memory state.

```bash
git pull
./scripts/check-safe-to-deploy.sh
docker compose up -d --build
docker compose logs -f meeting-bot
```

The guard exits non-zero while any meeting has `status: "recording"`; wait for `!meeting stop`, then deploy. On an existing host, `docker compose up -d --build meeting-bot` rebuilds just the bot. The compose file reads the token from `secrets/fluxer_bot_token`, so create that file (mode `600`) if it is missing.

## License

MIT
