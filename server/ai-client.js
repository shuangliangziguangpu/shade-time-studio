import { AiError } from './ai-protocol.js';

export function createAiClient({ apiKey = '', baseUrl = 'https://api.deepseek.com',
  model = 'deepseek-flash', fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  let endpoint;
  try {
    const url = new URL(baseUrl);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash)
      endpoint = `${url.href.replace(/\/$/, '')}/chat/completions`;
  } catch { /* Invalid server configuration leaves the offline solver intact. */ }
  const configured = Boolean(apiKey.trim() && endpoint && /^[\w.-]{1,64}$/.test(model) && !model.includes(apiKey.trim()));
  async function complete(system, facts, signal) {
    if (!configured) throw new AiError('AI_UNAVAILABLE', 503);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST', redirect: 'error', signal: combined,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey.trim()}` },
        body: JSON.stringify({ model, stream: false, response_format: { type: 'json_object' },
          max_tokens: 1800, messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(facts) }] }),
      });
      if (!response.ok) {
        const { status } = response;
        if (Number.isInteger(status) && status >= 100 && status <= 599) console.warn(`[ai] upstream HTTP ${status}`);
        throw new AiError('AI_UNAVAILABLE', 503);
      }
      const content = (await response.json())?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.length > 16384 || content.includes(apiKey.trim()))
        throw new AiError('AI_PROTOCOL_REJECTED');
      return JSON.parse(content);
    } catch (e) {
      if (signal?.aborted) throw new AiError('AI_CANCELLED', 499);
      if (controller.signal.aborted) throw new AiError('AI_TIMEOUT', 504);
      if (e instanceof AiError) throw e;
      if (e instanceof SyntaxError) throw new AiError('AI_PROTOCOL_REJECTED');
      throw new AiError('AI_UNAVAILABLE', 503);
    } finally {
      clearTimeout(timer);
    }
  }
  return { configured, model: configured ? model : null, complete };
}
