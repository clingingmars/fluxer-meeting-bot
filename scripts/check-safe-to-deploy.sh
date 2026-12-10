#!/usr/bin/env bash
# Exit 0 only if it is safe to rebuild/restart meeting-bot.
# Blocks when any meeting has status "recording" (in-progress).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA="${ROOT}/data/meetings.json"

if [[ ! -f "$DATA" ]]; then
  echo "No meetings.json — assuming safe to deploy."
  exit 0
fi

blocked="$(python3 - <<'PY' "$DATA"
import json, sys
path = sys.argv[1]
try:
    meetings = json.load(open(path))
except Exception as e:
    print(f"WARN: could not read {path}: {e}", file=sys.stderr)
    sys.exit(0)
active = [m for m in meetings if m.get("status") == "recording"]
if not active:
    sys.exit(0)
for m in active:
    title = m.get("title") or "(untitled)"
    mid = m.get("id") or "?"
    print(f"BLOCKED: meeting #{mid} «{title}» is in progress (status=recording).")
print("Do not rebuild/restart meeting-bot until !meeting stop (or status is no longer recording).")
sys.exit(1)
PY
)" || {
  echo "$blocked"
  exit 1
}

echo "Safe to deploy: no meetings with status=recording."
exit 0
