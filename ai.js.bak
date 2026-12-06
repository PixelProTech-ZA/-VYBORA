// AI service layer: the only code that talks to OpenRouter.

import { ApiError } from './guard.js';
import { buildMessages } from './prompts.js';

export const baseUrl = (env) => env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1';

export class UpstreamError extends ApiError {
  constructor(status, code, message, upstream) {
    super(status, code, message);
    this.upstream = upstream;
  }
}

function upstreamError(status) {
  if (status === 401 || status === 403) return new UpstreamError(503, 'ai_auth', 'The AI service is not set up correctly. The administrator needs to check it.', status);
  if (status === 402) return new UpstreamError(503, 'ai_credit', 'The AI service is out of credit right now. Try again later.', status);
  if (status === 429) return new UpstreamError(503, 'ai_busy', 'The AI is swamped. Give it a minute.', status);
  if (status === 408) return new UpstreamError(504, 'ai_timeout', 'The AI took too long. Try again.', status);
  return new UpstreamError(502, 'ai_error', 'The AI service had a problem. Try again, or the administrator can switch models.', status);
}

export async function generate(env, config, module, input) {
  if (!env.OPENROUTER_API_KEY) throw new ApiError(503, 'ai_not_configured', 'AI is not connected yet. The administrator needs to add the OpenRouter key.');
  const payload = {
    messages: buildMessages(module, input),
    max_tokens: config.maxTokens,
    temperature: module === 'wellness' ? Math.min(config.temperature, 0.4) : config.temperature,
    provider: { data_collection: config.dataCollection },
  };
  if (config.fallbackModel && config.fallbackModel !== config.model) payload.models = [config.model, config.fallbackModel];
  else payload.model = config.model;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let data;
  try {
    const res = await fetch(`${baseUrl(env)}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': env.APP_URL || 'https://pixelprotech.co.za',
        'X-Title': 'VYBORA',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) { await res.body?.cancel(); throw upstreamError(res.status); }
    data = await res.json();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (controller.signal.aborted) throw new UpstreamError(504, 'ai_timeout', 'The AI took too long. Try again.');
    throw new UpstreamError(502, 'ai_error', 'Could not reach the AI service. Try again.');
  } finally {
    clearTimeout(timer);
  }
  if (data?.error) throw upstreamError(Number(data.error.code) || 502);
  const choice = data?.choices?.[0];
  const content = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '';
  const usage = { model: data?.model || config.model, tokensIn: data?.usage?.prompt_tokens, tokensOut: data?.usage?.completion_tokens, cost: data?.usage?.cost };
  const fail = (code, message) => Object.assign(new UpstreamError(502, code, message), { usage });
  if (!content) throw fail('ai_empty', 'The AI came back empty-handed. Try rewording.');
  const result = parseResult(content, choice.finish_reason);
  if (!result) throw fail('ai_format', 'The AI answer came out garbled or cut off. Try again.');
  return { result, usage };
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

// Turns model text into a fixed, bounded shape. The browser renders it as plain text only.
export function parseResult(content, finishReason) {
  let raw = null;
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try { raw = JSON.parse(content.slice(start, end + 1)); } catch { /* handled below */ }
  }
  if (!raw) {
    // A plain-sentence answer (often a refusal) is still worth showing; broken JSON is not.
    if (finishReason === 'length' || start !== -1 || content.startsWith('```')) return null;
    raw = { note: content };
  }
  const result = {
    note: str(raw.note, 1500),
    signals: arr(raw.signals, 6).map((s) => ({
      aspect: str(s?.aspect, 60),
      label: ['clear', 'possible', 'insufficient'].includes(s?.label) ? s.label : 'insufficient',
      observation: str(s?.observation, 400),
    })).filter((s) => s.aspect),
    replies: arr(raw.replies, 8).map((r) => ({ style: str(r?.style, 40), text: str(r?.text, 700), emoji: str(r?.emoji, 700), why: str(r?.why, 300) }))
      .filter((r) => r.text || r.emoji),
    lists: arr(raw.lists, 6).map((l) => ({ heading: str(l?.heading, 60), items: arr(l?.items, 12).map((i) => str(i, 400)).filter(Boolean) }))
      .filter((l) => l.items.length),
  };
  return result.note || result.replies.length || result.lists.length || result.signals.length ? result : null;
}
