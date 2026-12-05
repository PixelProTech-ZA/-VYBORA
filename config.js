// Default configuration. Environment variables override these; the admin panel
// (when a D1 database is bound) overrides both.

export const FEATURES = ['charts', 'analyse', 'digital', 'coach', 'practice', 'wellness', 'date', 'emoji'];

// key: [env var, default, type, min, max]
const SPEC = {
  model:           ['AI_MODEL', 'anthropic/claude-haiku-5.5', 'model'],
  fallbackModel:   ['AI_FALLBACK_MODEL', 'google/gemini-3.1-flash-lite', 'model?'],
  maxTokens:       ['AI_MAX_TOKENS', 1400, 'int', 200, 8000],
  temperature:     ['AI_TEMPERATURE', 0.8, 'num', 0, 1.5],
  timeoutMs:       ['AI_TIMEOUT_MS', 30000, 'int', 3000, 90000],
  dataCollection:  ['AI_DATA_COLLECTION', 'deny', 'enum', ['deny', 'allow']],
  dailyPerVisitor: ['LIMIT_DAILY_PER_VISITOR', 25, 'int', 0, 10000],
  dailyGlobal:     ['LIMIT_DAILY_GLOBAL', 500, 'int', 0, 1000000],
  perMinute:       ['LIMIT_PER_MINUTE', 8, 'int', 1, 600],
  maxInputChars:   ['LIMIT_INPUT_CHARS', 6000, 'int', 500, 20000],
  announcement:    ['ANNOUNCEMENT', '', 'text', 0, 240],
  maintenance:     ['MAINTENANCE', false, 'bool'],
};

export const CONFIG_KEYS = [...Object.keys(SPEC), 'features'];

// Returns the cleaned value, or undefined if the value is not acceptable.
export function coerce(key, value) {
  if (key === 'features') {
    if (!value || typeof value !== 'object') return undefined;
    return Object.fromEntries(FEATURES.map((f) => [f, value[f] !== false]));
  }
  if (!Object.hasOwn(SPEC, key)) return undefined;
  const [, , type, a, b] = SPEC[key];
  if (type === 'bool') {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    return undefined;
  }
  if (type === 'int' || type === 'num') {
    if (value === '' || value === null || typeof value === 'boolean') return undefined;
    const n = Number(value);
    if (!Number.isFinite(n) || n < a || n > b) return undefined;
    return type === 'int' ? Math.round(n) : n;
  }
  if (typeof value !== 'string') return undefined;
  const s = value.trim();
  if (type === 'enum') return a.includes(s) ? s : undefined;
  if (type === 'text') return s.length <= b ? s : undefined;
  if (type === 'model?' && s === '') return '';
  return /^[a-z0-9~@][\w.\-/:~]{2,120}$/i.test(s) ? s : undefined;
}

export function baseConfig(env) {
  const out = {};
  for (const [key, [envName, def]] of Object.entries(SPEC)) {
    const fromEnv = env[envName] === undefined ? undefined : coerce(key, env[envName]);
    out[key] = fromEnv === undefined ? def : fromEnv;
  }
  out.features = coerce('features', {});
  return out;
}
