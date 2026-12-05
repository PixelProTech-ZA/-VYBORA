const $ = (s) => document.querySelector(s);
let token = '';

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

async function api(path, body) {
  const res = await fetch(`/api/admin/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || `Request failed (HTTP ${res.status}).`);
  return data;
}

const say = (t) => { $('#msg').textContent = t; };

const FIELDS = [
  ['AI model', [['model', 'Model ID'], ['fallbackModel', 'Fallback model ID (blank for none)'], ['maxTokens', 'Max output tokens', 'number'], ['temperature', 'Temperature (0 to 1.5)', 'number'], ['timeoutMs', 'Timeout in milliseconds', 'number'], ['dataCollection', 'Provider data collection', ['deny', 'allow']]]],
  ['Rate limits', [['perMinute', 'Requests per visitor per minute', 'number'], ['dailyPerVisitor', 'Free requests per visitor per day', 'number'], ['dailyGlobal', 'Total requests per day (cost ceiling)', 'number'], ['maxInputChars', 'Max input characters', 'number']]],
  ['Product', [['announcement', 'Announcement banner'], ['maintenance', 'Maintenance mode', 'bool']]],
];

const table = (cols, rows) => (rows.length ? h('div', { class: 'scroll' }, h('table', {},
  h('thead', {}, h('tr', {}, cols.map(([, label]) => h('th', {}, label)))),
  h('tbody', {}, rows.map((r) => h('tr', {}, cols.map(([key]) => h('td', {}, key === 'ts' ? new Date(r.ts * 1000).toLocaleString() : String(r[key] ?? '–')))))))) : h('p', { class: 'why' }, 'Nothing recorded yet.'));

function figures(title, t) {
  const items = [['Requests', t.requests], ['Successful', t.ok], ['Tokens in', t.tokensIn], ['Tokens out', t.tokensOut], ['Reported cost (credits)', Number(t.cost).toFixed(4)], ['Average ms', t.avgMs ?? '–']];
  return h('div', { class: 'card' }, h('h3', {}, title), h('div', { class: 'figures' }, items.map(([k, v]) => h('div', {}, h('strong', {}, String(v)), h('small', {}, k)))));
}

function render({ config, stats, status }) {
  const inputs = {};
  const control = ([key, label, type]) => {
    const id = `c-${key}`;
    if (type === 'bool') {
      inputs[key] = h('input', { id, type: 'checkbox', checked: config[key] });
      return h('label', { class: 'check' }, inputs[key], h('span', {}, label));
    }
    inputs[key] = Array.isArray(type) ? h('select', { id }, type.map((o) => h('option', { value: o }, o))) : h('input', { id, type: type === 'number' ? 'number' : 'text', step: key === 'temperature' ? '0.1' : undefined });
    inputs[key].value = config[key];
    return h('div', { class: 'field' }, h('label', { for: id }, label), inputs[key]);
  };
  const toggles = Object.fromEntries(Object.entries(config.features).map(([k, v]) => [k, h('input', { type: 'checkbox', checked: v })]));
  const connection = h('p', { class: 'why' }, 'Not tested yet.');

  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const patch = {};
      for (const [k, el] of Object.entries(inputs)) patch[k] = el.type === 'checkbox' ? el.checked : el.value;
      patch.features = Object.fromEntries(Object.entries(toggles).map(([k, el]) => [k, el.checked]));
      try { await api('config', { patch }); say('Saved. Changes apply to new requests.'); await load(); } catch (err) { say(err.message); }
      scrollTo(0, 0);
    },
  },
  FIELDS.map(([title, fields]) => h('div', { class: 'card' }, h('h3', {}, title), fields.map(control))),
  h('div', { class: 'card' }, h('h3', {}, 'Feature toggles'), Object.entries(toggles).map(([k, el]) => h('label', { class: 'check' }, el, h('span', {}, k)))),
  h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit', disabled: !status.database }, 'Save settings'),
    h('button', { class: 'btn danger', type: 'button', disabled: !status.database, onclick: async () => { if (!confirm('Reset all saved settings to defaults?')) return; try { await api('config', { reset: true }); say('Reset.'); await load(); } catch (err) { say(err.message); } } }, 'Reset to defaults')));

  $('#dash').replaceChildren(
    h('div', { class: 'card' }, h('h3', {}, 'Status'), h('ul', {},
      h('li', {}, `OpenRouter key: ${status.apiKeySet ? 'set' : 'missing'}`),
      h('li', {}, `D1 database: ${status.database ? 'bound' : 'not bound (settings are read-only, no statistics, limits are best-effort)'}`),
      h('li', {}, `Edge burst limiter: ${status.edgeRateLimit ? 'bound' : 'not bound'}`)),
    connection,
    h('button', { class: 'btn small ghost', type: 'button', onclick: async () => {
      connection.textContent = 'Testing…';
      try { const r = await api('test', {}); connection.textContent = `${r.ok ? '✅' : '❌'} ${r.detail}${r.limitRemaining === null || r.limitRemaining === undefined ? '' : ` Key limit remaining: ${r.limitRemaining}.`}`; } catch (err) { connection.textContent = err.message; }
    } }, 'Test API connection')),
    ...(stats ? [
      figures('Last 24 hours', stats.day), figures('Last 7 days', stats.week),
      h('div', { class: 'card' }, h('h3', {}, 'By module (7 days)'), table([['module', 'Module'], ['requests', 'Requests']], stats.byModule)),
      h('div', { class: 'card' }, h('h3', {}, 'Recent requests'), table([['ts', 'Time'], ['module', 'Module'], ['status', 'Status'], ['model', 'Model'], ['ms', 'ms'], ['tokensIn', 'In'], ['tokensOut', 'Out']], stats.recent)),
      h('div', { class: 'card' }, h('h3', {}, 'Error log'), table([['ts', 'Time'], ['module', 'Module'], ['status', 'Error'], ['upstream', 'Upstream HTTP'], ['model', 'Model']], stats.errors)),
    ] : []),
    form,
  );
}

async function load() {
  render(await api('overview'));
}

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  token = $('#token').value.trim();
  say('Checking…');
  try { await load(); $('#token').value = ''; $('#login').hidden = true; say(''); } catch (err) { token = ''; say(err.message); }
});
