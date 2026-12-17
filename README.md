# Fluxer Event Bot

Self-hosted [Fluxer](https://fluxer.app) bot for **Vetus Dominium**:

- **Meetings** (`!meeting` / `!meet`) — record voice/stage, Word notes, schedule + reminders; sync **title + start time** to Gather
- **Events** (`!event`) — calendar-only (no recording): title, description, role pings, RSVP reactions, forum import/backfill, Gather sync

Community calendar: **https://calendar.vetusdominium.com** (Fluxer OAuth; guild membership required)  
Personal ICS feed: emailed on first calendar login (and via **Email my feed** on the site). No public shared feed.  
Multi-guild: members of several bot communities see a combined view. Gate service: `/home/admin/vdc-calendar`.

## Features

### Meetings
- `!meeting start` / `stop` / `rejoin` — record + notes
- `!meeting schedule …` — announce + timed alerts; upsert Gather (title + when)
- Templates, autostart/autostop, forum notes posts

### Events
- `!event schedule <when> | title:… | desc:… | ping:Role1,Role2 | reminders:#ch | voice:#optional`
- After schedule (and forum import), the bot **replies to the creator’s post** (Fluxer reply notify) asking whether to ping a role — and, if the start time is missing or only a date was found (noon assumed), asking for the time in the **same reply**; the creator must **reply to that ask** (when + `yes` / role / `none`; 30 min timeout, or sooner if the event is about to start; pending events with no time are dropped on timeout)
- `!event edit` / `list` / `cancel` / `calendar` / `forums` / `forums backfill`
- `!event off` / `on` / `status` — managers disable/enable events per community; `EVENTS_ENABLED=false` disables globally
- Watched forums (`FORUM_EVENT_CHANNEL_IDS`): new threads → calendar event + RSVP after ping confirm
- Startup + manual backfill of **future-dated** open threads only
- RSVP via ✅ / ❌ on event announces (not meetings); reminders / “event now” ping ✅ + original poster only

## Requirements

- Node.js **22.13+** (or Docker)
- Fluxer bot token on **your** instance
- Gather instance (see `/home/admin/gather`) + bot user credentials in `secrets/gather_user` and `secrets/gather_password`

## Quick start (Docker)

```bash
cp .env.example .env
# set FLUXER_INSTANCE_URL, Gather URLs, FORUM_EVENT_CHANNEL_IDS
printf '%s' 'BOT_TOKEN' > secrets/fluxer_bot_token && chmod 600 secrets/fluxer_bot_token
# gather_user / gather_password from /home/admin/gather/secrets/bot_*
docker compose up -d --build
docker compose logs -f meeting-bot
```

```
!meeting help
!event help
!event calendar
!event schedule tomorrow 8pm | title:Raid Night | desc:Heroic progression | ping:Raiders | reminders:#events
```

## Configuration

| Variable | Purpose |
|---|---|
| `FLUXER_INSTANCE_URL` | Fluxer origin |
| `FLUXER_BOT_TOKEN` | Bot token (or secret file) |
| `TZ` | IANA timezone (default `America/New_York`) |
| `MANAGER_ROLE_NAMES` | Who can edit/cancel / run backfill / `!event off|on` |
| `EVENTS_ENABLED` | Global event subsystem kill switch (default on) |
| `GATHER_BASE_URL` | Gather API (e.g. `http://172.17.0.1:8090`) |
| `GATHER_PUBLIC_URL` | Authenticated calendar site (`https://calendar.vetusdominium.com`) |
| `CALENDAR_BOT_GUILDS_FILE` | Optional path; bot publishes its guild IDs for the calendar gate |
| `GATHER_USER_FILE` / `GATHER_PASSWORD_FILE` | Compose secrets for Gather bot user |
| `GATHER_DEFAULT_DURATION_MINUTES` | Default end time (default 120) |
| `FORUM_EVENT_CHANNEL_IDS` | Comma-separated forum channel IDs |
| `DEFAULT_REMIND_MINUTES` | Alert offsets |

## Deploy

**Never rebuild while a meeting is recording.**

```bash
./scripts/check-safe-to-deploy.sh
docker compose up -d --build meeting-bot whisper-gate
docker compose create whisper
```

Gather is a **separate** compose project: `/home/admin/gather`.

## Privacy notes

- Meeting audio is transcribed by the bundled faster-whisper container by default.
- LLM summaries are optional.
- Do not commit `.env`, tokens, or `data/*.json` with secrets.

## License

MIT
