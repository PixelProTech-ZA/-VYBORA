// VYBORA Worker: routes the API and serves the app shell.

import { json, readJson, checkOrigin, visitorKey, validate, checkAdultContent, ApiError, SECURITY_HEADERS, SCHEMAS } from './guard.js';
import { loadConfig, bump, record } from './store.js';
import { generate } from './ai.js';
import { handleAdmin } from './admin-api.js';

// Only these files are ever served. Server code and config are never public.
const PUBLIC = new Set([
  'index.html', 'app.css', 'app.js', 'content.js', 'admin.html', 'admin.js', 'service-worker.js', 'manifest.webmanifest',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-192.png', 'icon-maskable-512.png', 'apple-touch-icon.png',
  'screenshot-phone.png', 'screenshot-wide.png',
  'fraunces-600.woff2', 'fraunces-700.woff2', 'manrope-400.woff2', 'manrope-600.woff2', 'manrope-800.woff2',
]);

async function handleAi(request, env, ctx) {
  const body = await readJson(request);
  const module = body.module;
  if (typeof module !== 'string' || !Object.hasOwn(SCHEMAS, module)) throw new ApiError(400, 'bad_module', 'Unknown module.');
  if (body.adult !== true) throw new ApiError(403, 'adults_only', 'Please confirm you are 18 or older.');

  const visitor = await visitorKey(request, env);
  if (env.BURST_LIMITER && !(await env.BURST_LIMITER.limit({ key: visitor })).success) {
    throw new ApiError(429, 'slow_down', 'Easy, speedster. Wait a minute and try again.');
  }
  const config = await loadConfig(env);
  if (config.maintenance) throw new ApiError(503, 'maintenance', 'VYBORA is on a short break for maintenance.');
  if (!config.features[module]) throw new ApiError(403, 'feature_off', 'This feature is switched off for now.');

  const input = validate(module, body.input, config.maxInputChars);
  checkAdultContent(input);
  if (!env.OPENROUTER_API_KEY) throw new ApiError(503, 'ai_not_configured', 'AI is not connected yet. The administrator needs to add the OpenRouter key.');

  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  if ((await bump(env, `min:${visitor}:${Math.floor(now / 60000)}`, 120)) > config.perMinute) {
    throw new ApiError(429, 'slow_down', 'Easy, speedster. Wait a minute and try again.');
  }
  const mine = `day:${visitor}:${day}`;
  const used = await bump(env, mine, 172800);
  if (used > config.dailyPerVisitor) throw new ApiError(429, 'daily_limit', "You've used today's free charts. Fresh ones after midnight UTC.");
  if ((await bump(env, `all:${day}`, 172800)) > config.dailyGlobal) {
    await bump(env, mine, 172800, -1);
    throw new ApiError(429, 'capacity', "VYBORA has hit today's capacity. Try again tomorrow.");
  }

  const started = Date.now();
  try {
    const { result, usage } = await generate(env, config, module, input);
    ctx.waitUntil(record(env, { module, status: 'ok', ms: Date.now() - started, ...usage }));
    return json({ result, remaining: Math.max(0, config.dailyPerVisitor - used) });
  } catch (err) {
    await bump(env, mine, 172800, -1); // failed answers don't cost the visitor
    ctx.waitUntil(record(env, { module, model: config.model, status: err.code || 'crash', upstream: err.upstream, ms: Date.now() - started, ...err.usage }));
    throw err;
  }
}

async function handleApi(request, env, ctx, path) {
  checkOrigin(request);
  if (path === '/api/config' && request.method === 'GET') {
    const c = await loadConfig(env);
    return json({ aiReady: Boolean(env.OPENROUTER_API_KEY), features: c.features, maintenance: c.maintenance, announcement: c.announcement, dailyLimit: c.dailyPerVisitor, maxInputChars: c.maxInputChars });
  }
  if (path === '/api/ai') {
    if (request.method !== 'POST') throw new ApiError(405, 'method', 'Use POST.');
    return handleAi(request, env, ctx);
  }
  if (path.startsWith('/api/admin/')) return handleAdmin(request, env, path);
  throw new ApiError(404, 'not_found', 'Not found.');
}

function assetLinks(env) {
  const prints = (env.ANDROID_SHA256 || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!env.ANDROID_PACKAGE || !prints.length) return json([], 404);
  return json([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: env.ANDROID_PACKAGE, sha256_cert_fingerprints: prints } }]);
}

async function serveFile(request, env, url) {
  // Android share sheet fallback when the service worker is not yet in control:
  // drop the shared text without reading or storing it.
  if (url.pathname === '/share') return new Response(null, { status: 303, headers: { Location: '/' } });
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: SECURITY_HEADERS });
  const name = url.pathname === '/' ? 'index.html' : url.pathname === '/admin' ? 'admin.html' : url.pathname.slice(1);
  if (!PUBLIC.has(name)) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
  const res = await env.ASSETS.fetch(new Request(new URL(`/${name}`, url), request));
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  headers.set('Cache-Control', /\.(woff2|png)$/.test(name) ? 'public, max-age=604800' : 'no-cache');
  if (name === 'manifest.webmanifest') headers.set('Content-Type', 'application/manifest+json');
  if (name.startsWith('admin')) headers.set('X-Robots-Tag', 'noindex');
  return new Response(res.body, { status: res.status, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env, ctx, url.pathname);
      if (url.pathname === '/.well-known/assetlinks.json') return assetLinks(env);
      return await serveFile(request, env, url);
    } catch (err) {
      if (err instanceof ApiError) return json({ error: { code: err.code, message: err.message } }, err.status);
      console.error('vybora unhandled', err?.message);
      return json({ error: { code: 'server', message: 'Something broke on our side. Try again.' } }, 500);
    }
  },
};
