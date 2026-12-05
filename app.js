import { RESOURCES, GUIDES, APPROACH_BASICS, DATE_CHECKLIST, CHEAP_DATES } from './content.js';

// ---------- small helpers ----------
const $ = (s) => document.querySelector(s);

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const store = {
  get(k, fallback) { try { const v = localStorage.getItem(`vybora.${k}`); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(`vybora.${k}`, JSON.stringify(v)); } catch { /* storage blocked */ } },
  del(k) { try { localStorage.removeItem(`vybora.${k}`); } catch { /* storage blocked */ } },
};

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

async function copy(textValue) {
  try {
    await navigator.clipboard.writeText(textValue);
  } catch {
    const ta = h('textarea', { class: 'offscreen', value: textValue });
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) return toast('Could not copy. Press and hold the text instead.');
  }
  toast('Copied. Your move 😎');
}

// ---------- state ----------
let config = { aiReady: null, features: {}, maxInputChars: 6000, announcement: '' };
let adult = store.get('adult', false) === true;
const drafts = {}; // form values, in memory only
const chats = {};  // practice chat, in memory only
let installPrompt = null;

const history_ = {
  enabled: () => store.get('keepHistory', false) === true,
  list: () => store.get('history', []),
  add(title, result) {
    if (this.enabled()) store.set('history', [{ ts: Date.now(), title, result }, ...this.list()].slice(0, 30));
  },
};

// ---------- API ----------
async function callAi(module, input) {
  if (!navigator.onLine) throw new Error("You're offline. The built-in guides still work; AI needs a connection.");
  let res;
  try {
    res = await fetch('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ module, input, adult }), signal: AbortSignal.timeout(100000) });
  } catch {
    throw new Error('Could not reach VYBORA. Check your connection and try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.result) throw new Error(data?.error?.message || 'Something went wrong. Try again.');
  return data;
}

// ---------- form pieces ----------
function field(model, name, label, { rows = 3, max = 1500, placeholder = '', input = false } = {}) {
  const id = `f-${name}`;
  const el = h(input ? 'input' : 'textarea', {
    id, name, maxlength: max, placeholder, rows: input ? undefined : rows, value: model[name] || '',
    inputmode: name === 'budget' ? 'decimal' : undefined,
    oninput: (e) => { model[name] = e.target.value; },
  });
  return h('div', { class: 'field' }, h('label', { for: id }, label), el);
}

function select(model, name, label, options) {
  const id = `f-${name}`;
  if (!options.includes(model[name])) model[name] = options[0];
  const el = h('select', { id, onchange: (e) => { model[name] = e.target.value; } }, options.map((o) => h('option', { value: o }, o)));
  el.value = model[name];
  return h('div', { class: 'field' }, h('label', { for: id }, label), el);
}

function chips(model, name, label, options, { max = 1 } = {}) {
  if (!Array.isArray(model[name]) && max > 1) model[name] = [];
  if (max === 1 && !options.includes(model[name])) model[name] = options[0];
  const on = (o) => (max > 1 ? model[name].includes(o) : model[name] === o);
  const row = h('div', { class: 'chips' });
  const draw = () => row.replaceChildren(...options.map((o) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(on(o)),
    onclick: () => {
      if (max === 1) model[name] = o;
      else if (on(o)) model[name] = model[name].filter((x) => x !== o);
      else if (model[name].length < max) model[name].push(o);
      else return toast(`Pick up to ${max}.`);
      const index = options.indexOf(o);
      draw();
      row.children[index].focus();
    },
  }, o)));
  draw();
  return h('fieldset', { class: 'field' }, h('legend', {}, label), row);
}

// ---------- results ----------
const LABELS = { clear: 'Clear signal', possible: 'Possible signal', insufficient: 'Insufficient information' };

function replyCard(r) {
  return h('article', { class: 'card reply' },
    r.style && h('span', { class: 'tag' }, r.style),
    r.text && h('p', { class: 'say' }, r.text),
    r.emoji && r.emoji !== r.text && h('p', { class: 'say alt' }, r.emoji),
    r.why && h('p', { class: 'why' }, r.why),
    h('div', { class: 'row' },
      r.text && h('button', { type: 'button', class: 'btn small', onclick: () => copy(r.text) }, 'Copy Reply'),
      r.emoji && r.emoji !== r.text && h('button', { type: 'button', class: 'btn small ghost', onclick: () => copy(r.emoji) }, 'Copy with emoji')));
}

function resultView(result) {
  return [
    result.note && h('div', { class: 'card note' }, h('p', {}, result.note)),
    result.signals.length > 0 && h('div', { class: 'card' }, h('h3', {}, 'The readings'),
      result.signals.map((s) => h('div', { class: 'signal' },
        h('div', { class: 'signal-top' }, h('strong', {}, s.aspect), h('span', { class: `badge ${s.label}` }, LABELS[s.label])),
        h('p', {}, s.observation))),
      h('p', { class: 'why' }, 'An AI reading of words only. Nobody can know what another person is actually thinking.')),
    result.lists.map((l) => h('div', { class: 'card' }, h('h3', {}, l.heading), h('ul', {}, l.items.map((i) => h('li', {}, i))))),
    result.replies.map(replyCard),
  ];
}

function loader() {
  return h('div', { class: 'card loading', role: 'status' }, h('div', { class: 'bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('i')), h('span', {}, 'Consulting the charts…'));
}

// A standard "form on the left, answer on the right" tool.
function tool({ module, title, controls, build, cta, empty }) {
  const panel = h('section', { class: 'results', 'aria-live': 'polite', 'aria-label': 'AI response' });
  const saved = drafts[`result.${module}`];
  const showEmpty = () => panel.replaceChildren(h('div', { class: 'empty' }, h('p', {}, empty)));
  if (saved) panel.replaceChildren(...resultView(saved).flat().filter(Boolean)); else showEmpty();

  const off = config.features[module] === false;
  const button = h('button', { type: 'submit', class: 'btn wide', disabled: off }, off ? 'Switched off for now' : cta);
  const form = h('form', {
    class: 'panel',
    onsubmit: async (e) => {
      e.preventDefault();
      button.disabled = true;
      panel.replaceChildren(loader());
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      try {
        const { result, remaining } = await callAi(module, build());
        drafts[`result.${module}`] = result;
        history_.add(title, result);
        panel.replaceChildren(...resultView(result).flat().filter(Boolean), h('p', { class: 'why center' }, `${remaining} free requests left today.`));
      } catch (err) {
        panel.replaceChildren(h('div', { class: 'card error', role: 'alert' }, h('p', {}, err.message), h('button', { type: 'submit', class: 'btn small ghost', onclick: () => form.requestSubmit() }, 'Try again')));
      } finally {
        button.disabled = false;
      }
    },
  }, controls, button, h('p', { class: 'why' }, 'Your text goes to an AI provider to write the answer. Leave out names, numbers and anything private.'));
  return h('div', { class: 'split' }, form, panel);
}

const head = (title, sub) => h('header', { class: 'page-head' }, h('h1', {}, title), h('p', {}, sub));

function tabs(current, items) {
  return h('nav', { class: 'tabs', 'aria-label': 'Section' }, items.map(([hash, label]) => h('a', { href: `#${hash}`, 'aria-current': hash === current ? 'page' : undefined }, label)));
}

const STYLES = ['Smooth', 'Funny', 'Confident', 'Romantic', 'Playful', 'Direct', 'Apologetic', 'Natural and casual'];
const PLATFORMS = ['Not specified', 'WhatsApp', 'Instagram', 'Facebook', 'Tinder', 'Bumble', 'Dating website', 'SMS', 'Other'];
const SCENARIOS = ['Meeting someone at an event', 'Starting a conversation at a coffee shop', 'Introducing yourself', 'Giving a respectful compliment', 'Asking someone out', 'Recovering from awkward silence', 'Handling rejection gracefully'];
const model = (key, init = {}) => (drafts[key] ||= init);

// ---------- views ----------
const views = {
  home() {
    const m = model('home');
    const go = () => {
      if (m.quick?.trim()) model('analyse').conversation = m.quick.trim();
      location.hash = m.quick?.trim() ? 'analyse' : 'charts';
    };
    const tiles = [
      ['charts', '😂', 'Text Charts', 'Find the right words'], ['analyse', '🧠', 'Her Reply', 'Read the vibe, honestly'],
      ['digital', '🌍', 'Digital Dating', 'Apps and DMs'], ['coach', '🤝', 'Real-Life Coach', 'Prep and practise'],
      ['wellness', '🌶️', 'Bedroom Confidence', 'Private, factual, no shame'], ['date', '💸', 'Date Intelligence', 'Great dates, small budget'],
      ['emoji', '✨', 'Emoji Intelligence', 'Say it with the right face'],
    ];
    return [
      h('section', { class: 'hero' },
        h('p', { class: 'eyebrow' }, "Don't panic. Consult the charts. 😂"),
        h('h1', {}, 'Bro, what did she say? 😂'),
        h('p', { class: 'lead' }, 'Drop the message. Read the vibe. Find your words.'),
        h('div', { class: 'field' }, h('label', { for: 'quick' }, 'Drop the message'),
          h('textarea', { id: 'quick', rows: 3, maxlength: 6000, placeholder: 'Paste what they sent…', value: m.quick || '', oninput: (e) => { m.quick = e.target.value; } })),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn', onclick: go }, 'START CHARTING'),
          h('a', { class: 'btn ghost', href: '#coach' }, 'HELP ME PREPARE'))),
      h('section', { class: 'grid', 'aria-label': 'Modules' }, tiles.map(([hash, icon, name, desc]) =>
        h('a', { class: 'tile', href: `#${hash}` }, h('span', { class: 'ico', 'aria-hidden': 'true' }, icon), h('strong', {}, name), h('small', {}, desc)))),
    ];
  },

  charts() {
    const m = model('charts', { styles: [] });
    return [head('Text Charts 😂', 'Your voice, better timing. You send it yourself.'),
      tabs('charts', [['charts', 'Write a reply'], ['digital', 'Digital Dating 🌍']]),
      tool({ module: 'charts', title: 'Text Charts', cta: 'Chart my replies', empty: 'Your reply options land here.',
        controls: [
          field(m, 'theirs', 'Their actual reply (optional)', { max: 2500, placeholder: 'e.g. "haha maybe, what did you have in mind?"' }),
          field(m, 'draft', 'What you want to say (optional)', { placeholder: 'Your rough version' }),
          field(m, 'situation', "What's the situation?", { placeholder: 'e.g. We met at a braai last week' }),
          chips(m, 'styles', 'Tone (up to 4)', STYLES, { max: 4 }),
          chips(m, 'emoji', 'Emojis', ['light', 'none', 'lots']),
        ],
        build: () => ({ draft: m.draft, theirs: m.theirs, situation: m.situation, styles: m.styles, emoji: m.emoji }) })];
  },

  analyse() {
    const m = model('analyse');
    return [head('Her Reply 🧠', 'Paste it. Get an honest read, not a fairy tale.'),
      tool({ module: 'analyse', title: 'Her Reply', cta: 'Read the vibe', empty: 'Readings and three reply options land here.',
        controls: [
          field(m, 'conversation', 'Message or conversation', { rows: 8, max: 6000, placeholder: 'Me: …\nThem: …' }),
          field(m, 'context', 'Context (optional)', { rows: 2, max: 1000 }),
          select(m, 'platform', 'Where?', PLATFORMS),
        ],
        build: () => ({ conversation: m.conversation, context: m.context, platform: m.platform }) })];
  },

  digital() {
    const m = model('digital');
    return [head('Digital Dating 🌍', 'Paste or describe it. VYBORA never connects to your accounts and never needs a password.'),
      tabs('digital', [['charts', 'Write a reply'], ['digital', 'Digital Dating 🌍']]),
      tool({ module: 'digital', title: 'Digital Dating', cta: 'Plan my next move', empty: 'Next steps and message ideas land here.',
        controls: [
          select(m, 'platform', 'Platform', PLATFORMS),
          field(m, 'conversation', 'Paste the chat (optional)', { rows: 6, max: 5000 }),
          field(m, 'situation', 'Or describe what happened', {}),
          field(m, 'goal', 'What do you want? (optional)', { rows: 2, max: 500 }),
        ],
        build: () => ({ platform: m.platform, conversation: m.conversation, situation: m.situation, goal: m.goal }) })];
  },

  coach() {
    const m = model('coach');
    return [head('Real-Life Coach 🤝', 'Rehearse before it counts.'),
      tabs('coach', [['coach', 'Prepare'], ['practice', 'Practise live']]),
      tool({ module: 'coach', title: 'Real-Life Coach', cta: 'Prep me', empty: 'Your openers and game plan land here.',
        controls: [select(m, 'scenario', 'Scenario', SCENARIOS), field(m, 'details', 'Details (optional)', {}), field(m, 'worry', "What's worrying you? (optional)", { rows: 2, max: 500 })],
        build: () => ({ scenario: m.scenario, details: m.details, worry: m.worry }) }),
      h('section', { class: 'grid basics' }, APPROACH_BASICS.map(([t, d]) => h('div', { class: 'card' }, h('h3', {}, t), h('p', {}, d))))];
  },

  practice() {
    const m = model('practice');
    const chat = (chats.current ||= { history: [], tip: '', feedback: null, busy: false, error: '', pending: '' });
    const log = h('div', { class: 'chat', 'aria-live': 'polite' });
    const out = h('section', { class: 'results', 'aria-live': 'polite' });
    const input = h('textarea', { id: 'say', rows: 2, maxlength: 600, placeholder: 'Say it like you would out loud…', value: chat.pending, oninput: (e) => { chat.pending = e.target.value; } });
    const send = h('button', { type: 'submit', class: 'btn' }, 'Say it');
    const review = h('button', { type: 'button', class: 'btn ghost', onclick: () => run('feedback') }, 'Get feedback');
    const reset = h('button', { type: 'button', class: 'btn ghost', onclick: () => { chats.current = null; render(); } }, 'Restart');

    function draw() {
      log.replaceChildren(...(chat.history.length ? chat.history.map((t) => h('p', { class: `bubble ${t.role}` }, t.text)) : [h('p', { class: 'empty' }, 'Pick a scenario, then say your first line. The AI plays the other person.')]));
      out.replaceChildren(...[
        chat.busy && loader(),
        chat.error && h('div', { class: 'card error', role: 'alert' }, h('p', {}, chat.error)),
        chat.tip && h('div', { class: 'card note' }, h('p', {}, `Coach: ${chat.tip}`)),
        chat.feedback && resultView(chat.feedback),
      ].flat(Infinity).filter(Boolean));
      const full = chat.history.length >= 29;
      send.disabled = chat.busy || full || config.features.practice === false;
      review.disabled = chat.busy || !chat.history.some((t) => t.role === 'user');
      log.scrollTop = log.scrollHeight;
    }

    async function run(action) {
      const line = input.value.trim();
      if (action === 'reply' && !line) return toast('Say something first.');
      const next = action === 'reply' ? [...chat.history, { role: 'user', text: line }] : chat.history;
      Object.assign(chat, { busy: true, error: '', feedback: null });
      draw();
      try {
        const { result } = await callAi('practice', { scenario: m.scenario, details: m.details, difficulty: m.difficulty, action, history: next });
        if (action === 'reply') {
          const said = result.replies[0]?.text;
          chat.history = said ? [...next, { role: 'them', text: said.slice(0, 600) }] : chat.history;
          chat.tip = result.note;
          if (said) { chat.pending = ''; input.value = ''; }
        } else {
          chat.feedback = result;
          chat.tip = '';
          history_.add('Practice feedback', result);
        }
      } catch (err) {
        chat.error = err.message;
      }
      chat.busy = false;
      draw();
    }

    const form = h('form', { class: 'composer', onsubmit: (e) => { e.preventDefault(); if (!send.disabled) run('reply'); } },
      h('label', { for: 'say', class: 'offscreen' }, 'Your line'), input, h('div', { class: 'row' }, send, review, reset));
    draw();
    return [head('Practice Arena 🎭', 'A simulation, not a prediction. Real people will surprise you.'),
      tabs('practice', [['coach', 'Prepare'], ['practice', 'Practise live']]),
      h('div', { class: 'split' },
        h('div', { class: 'panel' }, select(m, 'scenario', 'Scenario', SCENARIOS), chips(m, 'difficulty', 'Their mood', ['friendly', 'realistic', 'reserved']), field(m, 'details', 'Details (optional)', { rows: 2, max: 800 })),
        h('div', { class: 'stack' }, log, form, out))];
  },

  wellness() {
    const m = model('wellness');
    const topics = Object.keys(GUIDES);
    const guide = h('div', { class: 'card' });
    const drawGuide = () => guide.replaceChildren(h('h3', {}, m.topic), h('ul', {}, GUIDES[m.topic].map((i) => h('li', {}, i))));
    const picker = select(m, 'topic', 'Topic', topics);
    picker.querySelector('select').addEventListener('change', drawGuide);
    drawGuide();
    return [head('Bedroom Confidence 🌶️', 'Private, adults-only sexual-wellness education.'),
      h('div', { class: 'card warn' }, h('p', {}, 'Educational information only. This is not a diagnosis or treatment, and nothing here guarantees any result. Talk to a doctor about persistent problems, pain or medicines.')),
      h('div', { class: 'panel' }, picker), guide,
      h('h2', {}, 'Ask a question'),
      tool({ module: 'wellness', title: 'Bedroom Confidence', cta: 'Ask privately', empty: 'A calm, factual answer lands here.',
        controls: [field(m, 'question', 'Your question', { rows: 4, placeholder: 'e.g. How do I bring this up with my partner?' })],
        build: () => ({ topic: m.topic, question: m.question }) }),
      h('div', { class: 'card' }, h('h3', {}, 'Trusted resources'), h('ul', {}, RESOURCES.map(([n, url]) => h('li', {}, h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, n)))))];
  },

  date() {
    const m = model('date', { currency: 'N$' });
    const ticks = new Set(store.get('checklist', []));
    return [head('Date Intelligence 💸', 'Thoughtful beats expensive. Spending never buys interest.'),
      tool({ module: 'date', title: 'Date Intelligence', cta: 'Plan it', empty: 'Your ideas and messages land here.',
        controls: [
          chips(m, 'task', 'I need', ['Date ideas', 'First-date conversation', 'Preparation checklist', 'Thoughtful message', 'After the date']),
          h('div', { class: 'two' }, select(m, 'currency', 'Currency', ['N$', 'R', '$', '£', '€']), field(m, 'budget', 'Budget', { input: true, max: 40, placeholder: '200' })),
          field(m, 'place', 'Town or area (optional)', { input: true, max: 120 }),
          field(m, 'details', 'Details (optional)', { placeholder: 'What do you both enjoy?' }),
        ],
        build: () => ({ task: m.task, currency: m.currency, budget: m.budget, place: m.place, details: m.details }) }),
      h('div', { class: 'grid two-up' },
        h('div', { class: 'card' }, h('h3', {}, 'Date prep checklist'), DATE_CHECKLIST.map((item, i) => h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: ticks.has(i), onchange: (e) => { if (e.target.checked) ticks.add(i); else ticks.delete(i); store.set('checklist', [...ticks]); } }), h('span', {}, item)))),
        h('div', { class: 'card' }, h('h3', {}, 'Low-cost classics'), h('ul', {}, CHEAP_DATES.map((d) => h('li', {}, d)))))];
  },

  emoji() {
    const m = model('emoji');
    return [head('Emoji Intelligence ✨', 'One emoji can save a message. Or start a war.'),
      tool({ module: 'emoji', title: 'Emoji Intelligence', cta: 'Decode it', empty: 'Emoji advice lands here.',
        controls: [
          chips(m, 'task', 'Do what?', ['Suggest emojis', 'Explain the tone', 'Funny combinations', 'Playful variations', 'Could this be misread?']),
          field(m, 'message', 'Message or emojis', { max: 1000, placeholder: 'e.g. "Fine. 🙂"' }),
          chips(m, 'mood', 'How serious is this?', ['playful', 'neutral', 'serious']),
        ],
        build: () => ({ task: m.task, message: m.message, mood: m.mood }) })];
  },

  settings() {
    const items = history_.list();
    return [head('Settings ⚙️', 'Your data, your call.'),
      h('div', { class: 'card' }, h('h3', {}, 'Install the app'),
        installPrompt ? h('button', { type: 'button', class: 'btn', onclick: async () => { await installPrompt.prompt(); installPrompt = null; render(); } }, 'Install VYBORA')
          : h('p', {}, 'On Android, open the browser menu and choose "Install app" or "Add to Home screen". On iPhone, use Share, then "Add to Home Screen". If it is already installed, you are set.')),
      h('div', { class: 'card' }, h('h3', {}, 'History'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: history_.enabled(), onchange: (e) => store.set('keepHistory', e.target.checked) }), h('span', {}, 'Keep AI answers on this device (off by default; answers may quote what you pasted)')),
        items.length ? items.map((it) => h('details', {}, h('summary', {}, `${it.title} · ${new Date(it.ts).toLocaleString()}`), h('div', { class: 'stack' }, resultView(it.result)))) : h('p', { class: 'why' }, 'Nothing saved.'),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn ghost', onclick: () => { store.del('history'); for (const k of Object.keys(drafts)) delete drafts[k]; chats.current = null; render(); toast('History cleared.'); } }, 'Clear history'),
          h('button', { type: 'button', class: 'btn danger', onclick: () => { ['history', 'keepHistory', 'adult', 'checklist'].forEach((k) => store.del(k)); location.href = '/'; } }, 'Delete all app data'))),
      h('div', { class: 'card' }, h('h3', {}, 'Privacy'), h('ul', {},
        ['What you type is sent to our server and on to an AI provider through OpenRouter to write your answer.',
          'Our server does not save conversation text. If a database is enabled it keeps counts, timings, model names and error codes for up to 30 days, plus short-lived usage counters keyed by a scrambled form of your IP address.',
          'By default we ask OpenRouter to use only providers that do not collect prompt data. Their own terms still apply.',
          'No account, no ads, no trackers. VYBORA never connects to your messaging or dating accounts and never sends messages.',
          'AI can be wrong. It cannot know anyone else’s thoughts, and it gives no medical diagnosis.'].map((t) => h('li', {}, t)))),
      h('div', { class: 'card' }, h('h3', {}, 'Plans'), h('p', {}, `VYBORA is free right now${config.dailyLimit !== undefined ? ` with up to ${config.dailyLimit} AI requests a day` : ''}. There are no paid plans or payments yet.`)),
      h('div', { class: 'card', id: 'about' }, h('h3', {}, 'About'), h('p', {}, 'An independent digital product conceived and developed by Lindokuhle Mabika under PixelProTech Solutions.'),
        h('p', {}, h('a', { href: 'https://pixelprotech.co.za', target: '_blank', rel: 'noopener noreferrer' }, 'pixelprotech.co.za')))];
  },
};

// ---------- shell ----------
const NAV = [['home', '⌂', 'Home'], ['charts', '😂', 'Text Charts'], ['analyse', '🧠', 'Her Reply'], ['coach', '🤝', 'Real-Life Coach'], ['wellness', '🌶️', 'Bedroom Confidence'], ['date', '💸', 'Date Intelligence'], ['emoji', '✨', 'Emoji Intelligence'], ['settings', '⚙️', 'Settings']];
const PARENT = { digital: 'charts', practice: 'coach' };
const SHORT = { charts: 'Charts', analyse: 'Her Reply', coach: 'Coach' };

const route = () => { const r = location.hash.slice(1).split('?')[0]; return Object.hasOwn(views, r) ? r : 'home'; };

function navLink([hash, icon, label], current, short = false) {
  return h('a', { href: `#${hash}`, 'aria-current': (PARENT[current] || current) === hash ? 'page' : undefined, onclick: () => $('#sheet').close() },
    h('span', { class: 'ico', 'aria-hidden': 'true' }, icon), h('span', {}, short ? SHORT[hash] || label : label));
}

function render() {
  const r = route();
  $('#side-nav').replaceChildren(...NAV.map((n) => navLink(n, r)));
  const primary = NAV.slice(0, 4);
  const more = h('button', { type: 'button', 'aria-current': NAV.slice(4).some((n) => n[0] === r) ? 'page' : undefined, onclick: () => $('#sheet').showModal() }, h('span', { class: 'ico', 'aria-hidden': 'true' }, '☰'), h('span', {}, 'More'));
  $('#bottom-nav').replaceChildren(...primary.map((n) => navLink(n, r, true)), more);
  $('#sheet-nav').replaceChildren(...NAV.slice(4).map((n) => navLink(n, r)));
  const banners = [
    !navigator.onLine && 'You are offline. Built-in guides still work.',
    config.aiReady === false && 'AI is not connected yet, so AI answers are unavailable. Built-in guides still work.',
    config.maintenance && 'Maintenance mode: AI answers are paused.',
    config.announcement,
  ].filter(Boolean);
  $('#banner').replaceChildren(...banners.map((b) => h('p', {}, b)));
  $('#view').replaceChildren(...views[r]().flat(Infinity).filter(Boolean));
}

addEventListener('hashchange', () => { render(); scrollTo(0, 0); $('#view').focus({ preventScroll: true }); });
addEventListener('online', render);
addEventListener('offline', render);
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; $('#install').hidden = false; });
addEventListener('appinstalled', () => { installPrompt = null; $('#install').hidden = true; });
$('#install').addEventListener('click', async () => { if (!installPrompt) return; await installPrompt.prompt(); installPrompt = null; $('#install').hidden = true; });
$('#skip').addEventListener('click', (e) => { e.preventDefault(); $('#view').focus(); });
$('#sheet-close').addEventListener('click', () => $('#sheet').close());

const gate = $('#gate');
gate.addEventListener('cancel', (e) => e.preventDefault());
$('#gate-yes').addEventListener('click', () => { adult = true; store.set('adult', true); gate.close(); });
$('#gate-no').addEventListener('click', () => { $('#gate-body').replaceChildren(h('h2', {}, 'Come back later'), h('p', {}, 'VYBORA is only for people aged 18 and over.')); });
if (!adult) gate.showModal();

// Text shared into the installed app from Android's share sheet.
async function takeShared() {
  if (!new URLSearchParams(location.search).has('shared') || !window.caches) return;
  const cache = await caches.open('vybora-share');
  const hit = await cache.match('/shared-text');
  if (hit) {
    model('analyse').conversation = (await hit.text()).slice(0, 6000);
    await cache.delete('/shared-text');
  }
  window.history.replaceState(null, '', '/#analyse');
}

takeShared().catch(() => {}).finally(render);

fetch('/api/config').then((r) => (r.ok ? r.json() : null)).then((c) => {
  if (!c) return;
  config = c;
  render(); // form values survive because they live in `drafts`
}).catch(() => {});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('service-worker.js').catch(() => {});
