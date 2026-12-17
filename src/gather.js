/** Gather (PocketBase) calendar client. */

import fs from 'node:fs';

const BASE = (process.env.GATHER_BASE_URL || '').replace(/\/$/, '');
const PUBLIC = (process.env.GATHER_PUBLIC_URL || BASE || 'https://calendar.vetusdominium.com').replace(/\/$/, '');
const DEFAULT_DURATION_MIN = Number(process.env.GATHER_DEFAULT_DURATION_MINUTES || 120) || 120;

const VERIFY_OK_TTL_MS = Number(process.env.CALENDAR_VERIFY_OK_TTL_MS || 5 * 60_000) || 5 * 60_000;
const VERIFY_FAIL_TTL_MS = Number(process.env.CALENDAR_VERIFY_FAIL_TTL_MS || 60_000) || 60_000;
const VERIFY_TIMEOUT_MS = Number(process.env.CALENDAR_VERIFY_TIMEOUT_MS || 5_000) || 5_000;

let cachedToken = null;
let cachedTokenAt = 0;

const verifyCache = new Map();
const verifyInFlight = new Map();
let customFetch = null;

/** Override fetch implementation (for unit tests). Pass null to restore global fetch. */
export function setCalendarVerifyFetch(fn) {
  customFetch = fn || null;
}

/** Clear cached calendar URL verification results (for unit tests). */
export function resetCalendarVerificationCache() {
  verifyCache.clear();
  verifyInFlight.clear();
}

function explicitVerifiedOverride() {
  const raw = String(process.env.CALENDAR_URL_VERIFIED ?? '').trim();
  if (!raw) return null;
  if (/^(1|true|yes|on)$/i.test(raw)) return true;
  if (/^(0|false|no|off)$/i.test(raw)) return false;
  return null;
}

function normalizeCheckUrl(raw) {
  if (!raw) return '';
  try {
    const parsed = new URL(String(raw).trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

async function probeUrl(url, timeoutMs = VERIFY_TIMEOUT_MS) {
  const fetchFn = customFetch || globalThis.fetch;
  if (typeof fetchFn !== 'function') return false;

  const attempt = async (method) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, {
        method,
        redirect: 'follow',
        signal: controller.signal,
      });
      await res.body?.cancel?.().catch(() => {});
      return res;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let res = await attempt('HEAD');
    if (res && (res.status === 405 || res.status === 501)) {
      res = await attempt('GET');
    }
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

async function checkUrlCached(normalizedUrl, {force = false, timeoutMs = VERIFY_TIMEOUT_MS} = {}) {
  const now = Date.now();
  if (!force) {
    const cached = verifyCache.get(normalizedUrl);
    if (cached) {
      const ttl = cached.ok ? VERIFY_OK_TTL_MS : VERIFY_FAIL_TTL_MS;
      if (now - cached.checkedAt < ttl) return cached.ok;
    }
  }

  if (verifyInFlight.has(normalizedUrl)) {
    return verifyInFlight.get(normalizedUrl);
  }

  const promise = (async () => {
    const ok = await probeUrl(normalizedUrl, timeoutMs);
    verifyCache.set(normalizedUrl, {ok, checkedAt: Date.now()});
    return ok;
  })().finally(() => {
    verifyInFlight.delete(normalizedUrl);
  });

  verifyInFlight.set(normalizedUrl, promise);
  return promise;
}

function readSecret(fileEnv, plainEnv) {
  const file = process.env[fileEnv];
  if (file && fs.existsSync(file)) {
    return fs.readFileSync(file, 'utf8').trim();
  }
  return (process.env[plainEnv] || '').trim();
}

export function gatherConfigured() {
  if (!BASE) return false;
  const user = readSecret('GATHER_USER_FILE', 'GATHER_USER');
  const pass = readSecret('GATHER_PASSWORD_FILE', 'GATHER_PASSWORD');
  return Boolean(user && pass);
}

export function gatherPublicUrl() {
  return PUBLIC;
}

/**
 * Verify that a calendar URL is reachable and returns a 2xx HTTP status.
 * @param {string} [targetUrl]
 * @param {{force?: boolean, timeoutMs?: number}} [opts]
 * @returns {Promise<boolean>}
 */
export async function calendarUrlVerified(targetUrl = PUBLIC, opts = {}) {
  const override = explicitVerifiedOverride();
  if (override !== null) return override;

  const normalized = normalizeCheckUrl(targetUrl || PUBLIC);
  if (!normalized) return false;

  const baseNormalized = normalizeCheckUrl(PUBLIC);
  if (baseNormalized && normalized !== baseNormalized) {
    const baseOrigin = new URL(baseNormalized).origin;
    const targetOrigin = new URL(normalized).origin;
    if (baseOrigin === targetOrigin) {
      const baseOk = await checkUrlCached(baseNormalized, opts);
      if (!baseOk) return false;
    }
  }

  return checkUrlCached(normalized, opts);
}

/**
 * Return `url` only after verifying it is functioning; otherwise empty string.
 * @param {string | null | undefined} url
 * @param {{force?: boolean, timeoutMs?: number}} [opts]
 * @returns {Promise<string>}
 */
export async function calendarUrlForDisplay(url, opts = {}) {
  if (!url) return '';
  const trimmed = String(url).trim();
  if (!trimmed) return '';
  return (await calendarUrlVerified(trimmed, opts)) ? trimmed : '';
}

export async function gatherIcsUrl() {
  // Public shared ICS is disabled; members get a personal feed after Fluxer login.
  return calendarUrlForDisplay(PUBLIC);
}

export async function calendarSubscribeHelp() {
  if (!(await calendarUrlVerified(PUBLIC))) {
    return 'The community calendar is being verified and is not available yet. We will share the link once it works.';
  }
  return (
    `Open ${PUBLIC}, sign in with Fluxer (must be in a community where this bot is installed). ` +
    `We email your **personal ICS feed** on first login (and you can resend from the site) for Apple / Google / Outlook / Proton.`
  );
}

export function eventPageUrl(record) {
  if (!record) return PUBLIC;
  const slug = record.slug || record.id;
  return `${PUBLIC}/event/${slug}`;
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

function endFromStart(startMs, endMs) {
  if (endMs && endMs > startMs) return endMs;
  return startMs + DEFAULT_DURATION_MIN * 60_000;
}

async function auth(force = false) {
  if (!force && cachedToken && Date.now() - cachedTokenAt < 50 * 60_000) return cachedToken;
  const identity = readSecret('GATHER_USER_FILE', 'GATHER_USER');
  const password = readSecret('GATHER_PASSWORD_FILE', 'GATHER_PASSWORD');
  if (!identity || !password) throw new Error('Gather credentials not configured');
  const res = await fetch(`${BASE}/api/collections/users/auth-with-password`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({identity, password}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.token) {
    throw new Error(data.message || `Gather auth failed (${res.status})`);
  }
  cachedToken = data.token;
  cachedTokenAt = Date.now();
  return cachedToken;
}

async function api(method, path, {form, json, retry = true} = {}) {
  const token = await auth();
  const headers = {Authorization: `Bearer ${token}`};
  let body;
  if (form) {
    body = new FormData();
    for (const [k, v] of Object.entries(form)) {
      if (v === undefined || v === null) continue;
      body.append(k, String(v));
    }
  } else if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const res = await fetch(`${BASE}${path}`, {method, headers, body});
  if (res.status === 401 && retry) {
    await auth(true);
    return api(method, path, {form, json, retry: false});
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.message || data.error || `Gather ${method} ${path} failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

/** Prefix description so multi-guild records stay attributable in Gather. */
export function withGuildTag(description, guildId) {
  const base = description == null || description === '' ? '' : String(description);
  if (!guildId) return base || 'Meeting';
  const tag = `guild:${guildId}`;
  if (base.includes(tag)) return base || tag;
  return base ? `${base}\n\n${tag}` : tag;
}

/**
 * Create a Gather event.
 * @param {{title: string, startAt: number, endAt?: number, description?: string, guildId?: string}} opts
 */
export async function createGatherEvent({title, startAt, endAt, description, guildId}) {
  if (!gatherConfigured()) throw new Error('Gather is not configured');
  const form = {
    title: String(title || 'Untitled').slice(0, 200),
    status: 'published',
    start_datetime: toIso(startAt),
    end_datetime: toIso(endFromStart(startAt, endAt)),
    // Empty calendar-event descriptions stay empty (plus guild tag); meetings pass "Meeting" explicitly.
    description: withGuildTag(description == null ? '' : description, guildId),
  };
  const record = await api('POST', '/api/collections/events/records', {form});
  return {
    gatherEventId: record.id,
    gatherUrl: eventPageUrl(record),
    record,
  };
}

export async function updateGatherEvent(gatherEventId, {title, startAt, endAt, description, status, guildId}) {
  if (!gatherConfigured() || !gatherEventId) throw new Error('Gather update missing id');
  const form = {};
  if (title != null) form.title = String(title).slice(0, 200);
  if (startAt != null) form.start_datetime = toIso(startAt);
  if (startAt != null || endAt != null) {
    const start = startAt ?? Date.now();
    form.end_datetime = toIso(endFromStart(start, endAt));
  }
  if (description != null) form.description = withGuildTag(description, guildId);
  if (status != null) form.status = status;
  const record = await api('PATCH', `/api/collections/events/records/${gatherEventId}`, {form});
  return {
    gatherEventId: record.id,
    gatherUrl: eventPageUrl(record),
    record,
  };
}

export async function cancelGatherEvent(gatherEventId) {
  if (!gatherConfigured() || !gatherEventId) return null;
  return updateGatherEvent(gatherEventId, {status: 'cancelled'});
}

/** Meeting sync: title + when only. */
export async function syncMeetingToGather(meeting) {
  if (!gatherConfigured() || !meeting?.title || !meeting?.startAt) {
    return {ok: false, skipped: true};
  }
  try {
    if (meeting.gatherEventId) {
      const out = await updateGatherEvent(meeting.gatherEventId, {
        title: meeting.title,
        startAt: meeting.startAt,
        description: 'Meeting',
        status: 'published',
        guildId: meeting.guildId,
      });
      return {ok: true, ...out};
    }
    const out = await createGatherEvent({
      title: meeting.title,
      startAt: meeting.startAt,
      description: 'Meeting',
      guildId: meeting.guildId,
    });
    return {ok: true, ...out};
  } catch (err) {
    console.error('gather meeting sync failed', meeting.id, err);
    return {ok: false, error: err.message || String(err)};
  }
}

export async function syncEventToGather(event) {
  if (!gatherConfigured() || !event?.title || !event?.startAt) {
    return {ok: false, skipped: true};
  }
  try {
    const payload = {
      title: event.title,
      startAt: event.startAt,
      endAt: event.endAt,
      description: event.description || '',
      guildId: event.guildId,
    };
    if (event.gatherEventId) {
      const out = await updateGatherEvent(event.gatherEventId, {...payload, status: 'published'});
      return {ok: true, ...out};
    }
    const out = await createGatherEvent(payload);
    return {ok: true, ...out};
  } catch (err) {
    console.error('gather event sync failed', event.id, err);
    return {ok: false, error: err.message || String(err)};
  }
}
