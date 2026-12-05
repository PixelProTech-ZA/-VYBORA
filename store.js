// Persistence. Uses Cloudflare D1 when bound as `DB`; otherwise a small
// in-memory fallback (per Worker isolate, best-effort, resets often).
// Conversation content is never written here: only counters, settings and
// request metadata.

import { baseConfig, coerce, CONFIG_KEYS } from './config.js';

const TABLES = [
  'CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL)',
  `CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL,
     module TEXT NOT NULL, model TEXT, status TEXT NOT NULL, upstream INTEGER, ms INTEGER,
     tokens_in INTEGER, tokens_out INTEGER, cost REAL)`,
  'CREATE INDEX IF NOT EXISTS events_ts ON events (ts)',
];

const memory = new Map();
const ready = new WeakSet();

async function db(env) {
  if (!env.DB) return null;
  if (!ready.has(env.DB)) {
    await env.DB.batch(TABLES.map((sql) => env.DB.prepare(sql)));
    ready.add(env.DB);
  }
  return env.DB;
}

export async function loadConfig(env) {
  const config = baseConfig(env);
  const d = await db(env);
  if (!d) return config;
  const { results } = await d.prepare('SELECT k, v FROM settings').all();
  for (const row of results) {
    if (!CONFIG_KEYS.includes(row.k)) continue;
    let parsed;
    try { parsed = JSON.parse(row.v); } catch { continue; }
    const clean = coerce(row.k, parsed);
    if (clean !== undefined) config[row.k] = clean;
  }
  return config;
}

export async function saveConfig(env, patch) {
  const d = await db(env);
  if (!d) return { saved: false, reason: 'no_database' };
  const rejected = [];
  const writes = [];
  for (const [key, value] of Object.entries(patch)) {
    const clean = coerce(key, value);
    if (clean === undefined) { rejected.push(key); continue; }
    writes.push(d.prepare('INSERT INTO settings (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2')
      .bind(key, JSON.stringify(clean)));
  }
  if (rejected.length) return { saved: false, reason: 'invalid', rejected };
  if (writes.length) await d.batch(writes);
  return { saved: true };
}

export async function resetConfig(env) {
  const d = await db(env);
  if (!d) return false;
  await d.prepare('DELETE FROM settings').run();
  return true;
}

// Atomically adds `by` to a counter and returns the new value.
export async function bump(env, key, ttlSeconds, by = 1) {
  const now = Math.floor(Date.now() / 1000);
  const d = await db(env);
  if (d) {
    const row = await d.prepare(
      'INSERT INTO counters (k, n, expires) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET n = n + ?2 RETURNING n',
    ).bind(key, by, now + ttlSeconds).first();
    return row.n;
  }
  if (memory.size > 5000) {
    for (const [k, v] of memory) if (v.expires < now) memory.delete(k);
  }
  let entry = memory.get(key);
  if (!entry || entry.expires < now) entry = { n: 0, expires: now + ttlSeconds };
  entry.n += by;
  memory.set(key, entry);
  return entry.n;
}

export async function record(env, e) {
  // Logging must never break a user request.
  try {
    const d = await db(env);
    if (!d) {
      if (e.status !== 'ok') console.warn('vybora', e.module, e.status, e.upstream ?? '');
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    await d.prepare(
      'INSERT INTO events (ts, module, model, status, upstream, ms, tokens_in, tokens_out, cost) VALUES (?,?,?,?,?,?,?,?,?)',
    ).bind(now, e.module, e.model ?? null, e.status, e.upstream ?? null, e.ms ?? null,
      e.tokensIn ?? null, e.tokensOut ?? null, e.cost ?? null).run();
    if (Math.random() < 0.02) {
      await d.batch([
        d.prepare('DELETE FROM events WHERE ts < ?').bind(now - 30 * 86400),
        d.prepare('DELETE FROM counters WHERE expires < ?').bind(now),
      ]);
    }
  } catch (err) {
    console.error('vybora log write failed', err?.message);
  }
}

export async function stats(env) {
  const d = await db(env);
  if (!d) return null;
  const now = Math.floor(Date.now() / 1000);
  const totals = (since) => d.prepare(
    `SELECT COUNT(*) AS requests, COALESCE(SUM(status = 'ok'), 0) AS ok,
       COALESCE(SUM(tokens_in), 0) AS tokensIn, COALESCE(SUM(tokens_out), 0) AS tokensOut,
       COALESCE(SUM(cost), 0) AS cost, ROUND(AVG(ms)) AS avgMs
     FROM events WHERE ts >= ?`,
  ).bind(since).first();
  const [day, week, byModule, recent, errors] = await Promise.all([
    totals(now - 86400),
    totals(now - 7 * 86400),
    d.prepare('SELECT module, COUNT(*) AS requests FROM events WHERE ts >= ? GROUP BY module ORDER BY requests DESC')
      .bind(now - 7 * 86400).all(),
    d.prepare('SELECT ts, module, model, status, ms, tokens_in AS tokensIn, tokens_out AS tokensOut FROM events ORDER BY id DESC LIMIT 30').all(),
    d.prepare("SELECT ts, module, model, status, upstream FROM events WHERE status != 'ok' ORDER BY id DESC LIMIT 30").all(),
  ]);
  return { day, week, byModule: byModule.results, recent: recent.results, errors: errors.results };
}
