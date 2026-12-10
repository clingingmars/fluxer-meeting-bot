# Meeting bot LLM: AxForge (free, no-training)

Configured provider: **AxForge** (Stockholm / EU)
- Base URL: `https://api.axforge.ai/v1`
- Model: `glm-5.3-flash`
- Key file: `/home/admin/vdc-meeting-bot/axforge-api-key.txt`

## Why AxForge
- Free allowance: **3M tokens / 30 days** per account
- Hosted in the EU (Sweden)
- Provider states prompts/completions are **not stored, not logged, and not used for training**

## Setup (you)
1. Create an account at https://console.axforge.ai/
2. Copy an API key from the console
3. Put **only the key** in `axforge-api-key.txt` on the VPS (do not paste it in chat)
4. Restart: `cd /home/admin/vdc-meeting-bot && docker compose up -d --build meeting-bot`

Note: AxForge’s free tier may ask for a card check with **nothing charged**. Stay on the free allowance to avoid usage charges; meeting summaries are small vs 3M tokens.

## Fallback
If the key is missing, `!meeting stop` still posts the local Whisper transcript and skips the AI summary.
