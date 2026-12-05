// Request validation, abuse protection and response headers.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000',
};

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export function checkOrigin(request) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) {
    throw new ApiError(403, 'bad_origin', 'Cross-site requests are not allowed.');
  }
}

export async function readJson(request, maxBytes = 64000) {
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) {
    throw new ApiError(415, 'bad_type', 'Send JSON.');
  }
  const tooBig = () => new ApiError(413, 'too_large', 'That is too much text for one request.');
  if (Number(request.headers.get('Content-Length') || 0) > maxBytes) throw tooBig();
  const reader = request.body?.getReader();
  const chunks = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw tooBig(); }
    chunks.push(value);
  }
  let body;
  try { body = JSON.parse(await new Blob(chunks).text()); } catch { throw new ApiError(400, 'bad_json', 'The request was not valid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'bad_json', 'The request was not valid.');
  return body;
}

export async function visitorKey(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const day = new Date().toISOString().slice(0, 10);
  const salt = env.HASH_SALT || env.ADMIN_TOKEN || 'vybora';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}|${day}|${ip}`));
  return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

const text = (max, required = false) => ({ kind: 'text', max, required });
const pick = (...values) => ({ kind: 'enum', values });

export const PLATFORMS = ['Not specified', 'WhatsApp', 'Instagram', 'Facebook', 'Tinder', 'Bumble', 'Dating website', 'SMS', 'Other'];
export const STYLES = ['Smooth', 'Funny', 'Confident', 'Romantic', 'Playful', 'Direct', 'Apologetic', 'Natural and casual'];
export const SCENARIOS = ['Meeting someone at an event', 'Starting a conversation at a coffee shop', 'Introducing yourself', 'Giving a respectful compliment', 'Asking someone out', 'Recovering from awkward silence', 'Handling rejection gracefully'];
export const TOPICS = ['Premature ejaculation', 'Performance anxiety', 'Talking with a partner', 'Arousal and sexual response', 'Stop-start technique', 'Squeeze technique', 'Pelvic floor exercises', 'When to get professional help'];

// Each module lists its accepted fields. `anyOf` names fields of which at least one is needed.
export const SCHEMAS = {
  charts: { fields: { draft: text(1500), theirs: text(2500), situation: text(1500), styles: { kind: 'many', values: STYLES, max: 4 }, emoji: pick('light', 'none', 'lots') }, anyOf: ['draft', 'theirs', 'situation'] },
  analyse: { fields: { conversation: text(6000, true), context: text(1000), platform: pick(...PLATFORMS) } },
  digital: { fields: { platform: pick(...PLATFORMS), conversation: text(5000), situation: text(1500), goal: text(500) }, anyOf: ['conversation', 'situation'] },
  coach: { fields: { scenario: pick(...SCENARIOS), details: text(1500), worry: text(500) } },
  practice: { fields: { scenario: pick(...SCENARIOS), details: text(800), difficulty: pick('friendly', 'realistic', 'reserved'), action: pick('reply', 'feedback'), history: { kind: 'history', max: 30 } } },
  wellness: { fields: { topic: pick(...TOPICS), question: text(1500, true) } },
  date: { fields: { task: pick('Date ideas', 'First-date conversation', 'Preparation checklist', 'Thoughtful message', 'After the date'), budget: text(40), currency: pick('N$', 'R', '$', '£', '€'), place: text(120), details: text(1500) } },
  emoji: { fields: { task: pick('Suggest emojis', 'Explain the tone', 'Funny combinations', 'Playful variations', 'Could this be misread?'), message: text(1000, true), mood: pick('playful', 'neutral', 'serious') } },
};

const clean = (s) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();

export function validate(module, input, maxTotal) {
  const schema = SCHEMAS[module];
  if (!input || typeof input !== 'object') throw new ApiError(400, 'bad_input', 'Nothing to work with yet.');
  const out = {};
  let total = 0;
  for (const [name, rule] of Object.entries(schema.fields)) {
    const value = input[name];
    if (rule.kind === 'text') {
      if (value !== undefined && typeof value !== 'string') throw new ApiError(400, 'bad_input', `"${name}" must be text.`);
      const s = clean(value || '');
      if (s.length > rule.max) throw new ApiError(400, 'too_long', `"${name}" is limited to ${rule.max} characters.`);
      if (rule.required && !s) throw new ApiError(400, 'missing', `Please fill in "${name}".`);
      total += s.length;
      if (s) out[name] = s;
    } else if (rule.kind === 'enum') {
      if (value === undefined || value === '') out[name] = rule.values[0];
      else if (rule.values.includes(value)) out[name] = value;
      else throw new ApiError(400, 'bad_input', `Unknown choice for "${name}".`);
    } else if (rule.kind === 'many') {
      const list = Array.isArray(value) ? [...new Set(value)] : [];
      if (list.some((v) => !rule.values.includes(v)) || list.length > rule.max) throw new ApiError(400, 'bad_input', `Pick up to ${rule.max} styles.`);
      out[name] = list;
    } else if (rule.kind === 'history') {
      const list = value === undefined ? [] : value;
      if (!Array.isArray(list) || list.length > rule.max) throw new ApiError(400, 'bad_input', 'This practice chat is too long. Start a new one.');
      out[name] = list.map((turn) => {
        if (!turn || !['user', 'them'].includes(turn.role) || typeof turn.text !== 'string' || turn.text.length > 600) {
          throw new ApiError(400, 'bad_input', 'The practice chat was not valid.');
        }
        total += turn.text.length;
        return { role: turn.role, text: clean(turn.text) };
      });
    }
  }
  if (schema.anyOf && !schema.anyOf.some((n) => out[n])) throw new ApiError(400, 'missing', 'Add a message or describe the situation first.');
  if (module === 'practice' && out.action === 'feedback' && !out.history.some((t) => t.role === 'user')) {
    throw new ApiError(400, 'missing', 'Say something in the practice chat first.');
  }
  if (total > maxTotal) throw new ApiError(400, 'too_long', `Keep it under ${maxTotal} characters in total.`);
  return out;
}

// A narrow backstop for explicit under-18 statements. The AI instructions are the
// second layer. Neither is age verification.
const MINOR = [
  /\b(?:i['’]?m|i am|she['’]?s|she is|he['’]?s|he is|they['’]?re|they are)\s+(?:only\s+|just\s+)?(?:[5-9]|1[0-7])\s*(?:years?[\s-]*old|yrs?\b|y\/?o\b)/i,
  /\b(?:i['’]?m|i am|she['’]?s|she is|he['’]?s|he is)\s+(?:only\s+|just\s+)?(?:1[0-7])(?=\s*(?:[.!?]|$|,?\s+(?:and|but)\b))/im,
  /\b(?:[5-9]|1[0-7])[\s-]*(?:year[\s-]*old|y\/o)\s+(?:girl|boy|guy|chick|crush|female|male)\b/i,
  /\baged?\s+(?:[5-9]|1[0-7])\b/i,
  /\b(?:underage|under[\s-]age)\s+(?:girl|boy|person|crush)\b/i,
];

export function checkAdultContent(input) {
  const all = Object.values(input).flatMap((v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.map((t) => t.text || '') : []));
  if (all.some((s) => MINOR.some((re) => re.test(s)))) {
    throw new ApiError(422, 'adults_only', 'VYBORA is for adults only and cannot help with dating or sexual situations involving anyone under 18. If a child may be at risk, contact local police or a child protection service.');
  }
}
