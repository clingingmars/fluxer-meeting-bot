/** Publish guild IDs the bot is in for the authenticated calendar gate. */

import fs from 'node:fs';

const file = process.env.CALENDAR_BOT_GUILDS_FILE || `${process.env.DATA_DIR || './data'}/bot-guilds.json`;

export function publishBotGuildIds(client) {
  const ids = [];
  if (client?.guilds?.cache) {
    for (const g of client.guilds.cache.values()) {
      if (g?.id) ids.push(String(g.id));
    }
  }
  const unique = [...new Set(ids)];
  try {
    fs.mkdirSync(file.replace(/\/[^/]+$/, ''), {recursive: true});
    fs.writeFileSync(file, JSON.stringify(unique, null, 2));
    console.log('published calendar bot guilds', unique.join(',') || '(none)');
  } catch (err) {
    console.error('publish bot guilds failed', err?.message || err);
  }
  return unique;
}
