import fs from 'node:fs';

function resolveApiKey() {
  for (const file of [
    process.env.OPENAI_API_KEY_FILE,
    process.env.AXFORGE_API_KEY_FILE,
    '/run/secrets/openai-api-key',
    '/run/secrets/axforge-api-key',
  ]) {
    if (file && fs.existsSync(file)) {
      const v = fs.readFileSync(file, 'utf8').trim();
      if (v) return v;
    }
  }
  return (process.env.OPENAI_API_KEY || process.env.AXFORGE_API_KEY || '').trim();
}

const apiKey = resolveApiKey();
const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const provider = process.env.LLM_PROVIDER || 'openai';

export async function summarizeTranscript(transcript, title = 'Meeting') {
  if (!apiKey) {
    return null;
  }
  if (!transcript.trim()) {
    return '_No speech detected._';
  }
  const prompt = `Summarize this voice-meeting transcript.
Title: ${title}
Speakers are labeled by their Fluxer account, as "Name — text" with a timestamp.
Attribute statements, decisions, and action items to those speakers when the transcript does.
Return markdown with:
## Summary
## Key points
## Decisions
## Action items
## Open questions

Transcript:
${transcript.slice(0, 100000)}`;

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 2048,
      messages: [
        {
          role: 'system',
          content:
            'You write concise meeting notes. Speakers are named from their Fluxer accounts. Attribute quotes and decisions to those speakers. Do not invent attendees, speakers, or decisions that are not in the transcript.',
        },
        {role: 'user', content: prompt},
      ],
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${provider} ${res.status}: ${text.slice(0, 400)}`);
  }
  const json = await res.json();
  const msg = json.choices?.[0]?.message;
  return (msg?.content || msg?.reasoning_content || '').trim() || null;
}
