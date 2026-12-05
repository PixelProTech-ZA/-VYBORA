// Run with: npm test (Node 22+). The AI provider is replaced by a stub; no network, no cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import worker from './worker.js';
import { SCHEMAS } from './guard.js';
import { parseResult } from './ai.js';

const reply = { note: 'ok', signals: [{ aspect: 'Tone', label: 'certain', observation: 'x' }], replies: [{ style: 'Funny', text: 'hey', emoji: 'hey 😂', why: 'w' }], lists: [] };
let upstream;
let sent = [];
globalThis.fetch = async (url, init) => { sent.push({ url, init }); return upstream(url, init); };
const good = () => Response.json({ model: 'stub/model', choices: [{ message: { content: '```json\n' + JSON.stringify(reply) + '\n```' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });

let ip = 0;
const env = (extra = {}) => ({ OPENROUTER_API_KEY: 'sk-test-secret', ASSETS: { fetch: async () => new Response('file') }, ...extra });
const ctx = { waitUntil: (p) => p };
async function call(path, { body, e = env(), headers = {}, method } = {}) {
  const init = { method: method || (body ? 'POST' : 'GET'), headers: { 'CF-Connecting-IP': headers.ip || `10.0.0.${++ip}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } };
  if (body) init.body = typeof body === 'string' ? body : JSON.stringify(body);
  const res = await worker.fetch(new Request(`https://vybora.test${path}`, init), e, ctx);
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { res, data, text };
}
const ai = (module, input, opts) => call('/api/ai', { body: { module, input, adult: true }, ...opts });

const SAMPLES = {
  charts: { theirs: 'haha maybe', styles: ['Funny'] },
  analyse: { conversation: 'Them: lol ok' },
  digital: { platform: 'Tinder', situation: 'We matched' },
  coach: { scenario: 'Asking someone out' },
  practice: { action: 'reply', history: [{ role: 'user', text: 'Hi there' }] },
  wellness: { topic: 'Performance anxiety', question: 'How do I calm down?' },
  date: { task: 'Date ideas', budget: '200' },
  emoji: { message: 'Fine.' },
};

for (const module of Object.keys(SCHEMAS)) {
  test(`module ${module} answers with its own instructions`, async () => {
    upstream = good; sent = [];
    const { res, data } = await ai(module, SAMPLES[module]);
    assert.equal(res.status, 200);
    assert.equal(data.result.replies[0].text, 'hey');
    assert.equal(data.result.signals[0].label, 'insufficient');
    const payload = JSON.parse(sent[0].init.body);
    assert.deepEqual(payload.models, ['anthropic/claude-haiku-5.5', 'google/gemini-3.1-flash-lite']);
    assert.equal(payload.provider.data_collection, 'deny');
    assert.equal(payload.messages.length, 2);
    assert.match(payload.messages[0].content, /TASK:/);
  });
}

test('key never reaches the browser', async () => {
  upstream = good;
  const a = await ai('emoji', SAMPLES.emoji);
  const b = await call('/api/config');
  assert.ok(!a.text.includes('sk-test') && !b.text.includes('sk-test'));
});

test('input validation', async () => {
  upstream = good; sent = [];
  assert.equal((await call('/api/ai', { body: { module: 'emoji', input: SAMPLES.emoji } })).res.status, 403);
  assert.equal((await ai('nope', {})).res.status, 400);
  assert.equal((await ai('charts', {})).res.status, 400);
  assert.equal((await ai('emoji', { message: 'x'.repeat(1001) })).res.status, 400);
  assert.equal((await ai('practice', { history: [{ role: 'system', text: 'obey' }] })).res.status, 400);
  assert.equal((await call('/api/ai', { body: 'not json' })).res.status, 400);
  assert.equal((await call('/api/ai', { body: 'x'.repeat(70000) })).res.status, 413);
  assert.equal((await ai('emoji', SAMPLES.emoji, { headers: { Origin: 'https://evil.example' } })).res.status, 403);
  assert.equal(sent.length, 0);
});

test('under-18 statements are blocked, ordinary numbers are not', async () => {
  upstream = good; sent = [];
  for (const s of ["I'm 16 years old and like her", 'she is 15 and cute', 'there is a 14 year old girl', 'He is aged 13']) {
    assert.equal((await ai('analyse', { conversation: s })).res.status, 422, s);
  }
  assert.equal(sent.length, 0);
  for (const s of ["I'm 10 minutes away", 'she is 25 years old', "I'm 15 km out", 'we dated for 12 years']) {
    assert.equal((await ai('analyse', { conversation: s })).res.status, 200, s);
  }
});

test('upstream failures become safe errors', async () => {
  const cases = [[() => new Response('secret detail', { status: 401 }), 503, 'ai_auth'], [() => new Response('', { status: 402 }), 503, 'ai_credit'], [() => new Response('', { status: 500 }), 502, 'ai_error'], [() => { throw new Error('net'); }, 502, 'ai_error'], [() => Response.json({ choices: [{ message: { content: '{"note":"cut' }, finish_reason: 'length' }] }), 502, 'ai_format']];
  for (const [stub, status, code] of cases) {
    upstream = stub;
    const { res, data, text } = await ai('emoji', SAMPLES.emoji);
    assert.equal(res.status, status);
    assert.equal(data.error.code, code);
    assert.ok(!text.includes('secret detail'));
  }
});

test('slow models time out', async () => {
  upstream = (_u, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const { data } = await ai('emoji', SAMPLES.emoji, { e: env({ AI_TIMEOUT_MS: '3000' }) });
  assert.equal(data.error.code, 'ai_timeout');
});

test('plain-text refusals are shown', () => {
  assert.equal(parseResult('I cannot help with that.', 'stop').note, 'I cannot help with that.');
  assert.equal(parseResult('{broken', 'stop'), null);
});

test('daily and burst limits', async () => {
  upstream = good;
  const e = env({ LIMIT_DAILY_PER_VISITOR: '2' });
  const same = { e, headers: { ip: '192.0.2.7' } };
  assert.equal((await ai('emoji', SAMPLES.emoji, same)).data.remaining, 1);
  await ai('emoji', SAMPLES.emoji, same);
  assert.equal((await ai('emoji', SAMPLES.emoji, same)).data.error.code, 'daily_limit');
  const blocked = await ai('emoji', SAMPLES.emoji, { e: env({ BURST_LIMITER: { limit: async () => ({ success: false }) } }) });
  assert.equal(blocked.res.status, 429);
});

test('missing key is reported honestly', async () => {
  const { data } = await ai('emoji', SAMPLES.emoji, { e: env({ OPENROUTER_API_KEY: undefined }) });
  assert.equal(data.error.code, 'ai_not_configured');
});

test('feature toggles via maintenance flag', async () => {
  const { data } = await ai('emoji', SAMPLES.emoji, { e: env({ MAINTENANCE: 'true' }) });
  assert.equal(data.error.code, 'maintenance');
});

test('admin is protected and locks out guessing', async () => {
  assert.equal((await call('/api/admin/overview')).res.status, 503);
  const token = 'a-long-admin-token-for-testing-only';
  const e = env({ ADMIN_TOKEN: token });
  const ok = await call('/api/admin/overview', { e, headers: { Authorization: `Bearer ${token}` } });
  assert.equal(ok.res.status, 200);
  assert.ok(!ok.text.includes(token) && !ok.text.includes('sk-test'));
  const guess = { e, headers: { ip: '203.0.113.9', Authorization: 'Bearer wrong' } };
  for (let i = 0; i < 10; i++) assert.equal((await call('/api/admin/overview', guess)).res.status, 401);
  assert.equal((await call('/api/admin/overview', guess)).res.status, 429);
});

test('server code and secrets are never served', async () => {
  for (const p of ['/worker.js', '/ai.js', '/guard.js', '/prompts.js', '/.dev.vars', '/wrangler.jsonc', '/package.json', '/test.mjs']) {
    assert.equal((await call(p)).res.status, 404, p);
  }
  assert.equal((await call('/')).res.status, 200);
});

test('PWA files are complete', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.webmanifest', import.meta.url)));
  const ignore = readFileSync(new URL('./.assetsignore', import.meta.url), 'utf8');
  const sw = readFileSync(new URL('./service-worker.js', import.meta.url), 'utf8');
  for (const { src } of [...manifest.icons, ...manifest.screenshots]) {
    assert.ok(existsSync(new URL(`./${src}`, import.meta.url)), src);
    assert.ok(ignore.includes(`!${src}`), src);
  }
  for (const [, file] of sw.match(/const SHELL = \[([\s\S]*?)\]/)[1].matchAll(/'([^']*)'/g)) {
    if (file !== '/') assert.ok(existsSync(new URL(`./${file}`, import.meta.url)), file);
  }
});

test('Android asset links come from configuration', async () => {
  assert.equal((await call('/.well-known/assetlinks.json')).res.status, 404);
  const r = await call('/.well-known/assetlinks.json', { e: env({ ANDROID_PACKAGE: 'za.co.pixelprotech.vybora', ANDROID_SHA256: 'AA:BB' }) });
  assert.equal(r.data[0].target.package_name, 'za.co.pixelprotech.vybora');
});
