// Protected administrator API. Authenticated with the ADMIN_TOKEN Worker secret.

import { json, readJson, visitorKey, ApiError } from './guard.js';
import { loadConfig, saveConfig, resetConfig, stats, bump } from './store.js';
import { baseUrl } from './ai.js';

const MIN_TOKEN = 24;

async function sameSecret(a, b) {
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function authorise(request, env) {
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < MIN_TOKEN) {
    throw new ApiError(503, 'admin_disabled', `Admin is switched off. Set an ADMIN_TOKEN secret of at least ${MIN_TOKEN} characters.`);
  }
  const key = `adminfail:${await visitorKey(request, env)}:${Math.floor(Date.now() / 900000)}`;
  if ((await bump(env, key, 900, 0)) >= 10) throw new ApiError(429, 'locked', 'Too many wrong tokens. Wait 15 minutes.');
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!(await sameSecret(given, env.ADMIN_TOKEN))) {
    await bump(env, key, 900);
    throw new ApiError(401, 'unauthorised', 'Wrong admin token.');
  }
}

async function testConnection(env, timeoutMs) {
  if (!env.OPENROUTER_API_KEY) return { ok: false, detail: 'No OPENROUTER_API_KEY secret is set.' };
  try {
    const res = await fetch(`${baseUrl(env)}/key`, { headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, detail: `OpenRouter answered with HTTP ${res.status}.` };
    const { data } = await res.json();
    return { ok: true, detail: 'Key accepted by OpenRouter.', usage: data?.usage ?? null, limitRemaining: data?.limit_remaining ?? null };
  } catch {
    return { ok: false, detail: 'Could not reach OpenRouter.' };
  }
}

export async function handleAdmin(request, env, path) {
  await authorise(request, env);
  if (path === '/api/admin/overview' && request.method === 'GET') {
    return json({
      config: await loadConfig(env),
      stats: await stats(env),
      status: { apiKeySet: Boolean(env.OPENROUTER_API_KEY), database: Boolean(env.DB), edgeRateLimit: Boolean(env.BURST_LIMITER) },
    });
  }
  if (path === '/api/admin/config' && request.method === 'POST') {
    const body = await readJson(request, 8000);
    if (body.reset === true) {
      if (!(await resetConfig(env))) throw new ApiError(409, 'no_database', 'Bind a D1 database to save settings.');
      return json({ ok: true, config: await loadConfig(env) });
    }
    const out = await saveConfig(env, body.patch || {});
    if (!out.saved) {
      if (out.reason === 'no_database') throw new ApiError(409, 'no_database', 'Bind a D1 database to save settings. Until then, use variables in wrangler.jsonc.');
      throw new ApiError(400, 'invalid', `Not saved. Check: ${out.rejected.join(', ')}.`);
    }
    return json({ ok: true, config: await loadConfig(env) });
  }
  if (path === '/api/admin/test' && request.method === 'POST') {
    return json(await testConnection(env, 10000));
  }
  throw new ApiError(404, 'not_found', 'Not found.');
}
