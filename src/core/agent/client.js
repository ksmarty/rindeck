// OpenAI-compatible chat client. Tuned for the OpenCode gateway this app ships
// with: it requires an x-opencode-session header, rejects unknown model ids, and
// answers 429 with a free-tier message rather than a generic error.
import { randomUUID } from 'node:crypto';

export class AgentError extends Error {
  constructor(message, { status, type, body, retryable = false } = {}) {
    super(message);
    this.name = 'AgentError';
    this.status = status;
    this.type = type;
    this.body = body;
    this.retryable = retryable;
  }
}

export const DEFAULT_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
export const DEFAULT_MODEL = 'subq-savant-1.4-free';

/** Thrown when the caller aborted the run; carries type 'cancelled' so nothing retries it. */
function cancelled() {
  return new AgentError('Agent run cancelled', { type: 'cancelled' });
}

export class AgentClient {
  /**
   * @param {{baseUrl?: string, apiKey?: string, model?: string, sessionId?: string,
   *          temperature?: number, timeoutMs?: number,
   *          logger?: (message: string) => void}} [options]
   */
  constructor({
    baseUrl = DEFAULT_BASE_URL,
    apiKey,
    model = DEFAULT_MODEL,
    sessionId = randomUUID(),
    temperature = 0.2,
    timeoutMs = 180000,
    logger = () => {},
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.model = model;
    this.sessionId = sessionId;
    this.temperature = temperature;
    this.timeoutMs = timeoutMs;
    this.log = logger;
    this.lastUsage = null;
  }

  async #post(path, payload, { signal } = {}) {
    if (!this.apiKey) throw new AgentError('No API key configured in Settings → Agent');
    if (signal?.aborted) throw cancelled();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'x-opencode-session': this.sessionId,
          accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
      if (!res.ok) {
        const err = json?.error ?? json ?? {};
        const type = err.type || err.code || `http_${res.status}`;
        const message = err.message || text.slice(0, 300) || `HTTP ${res.status}`;
        throw new AgentError(message, {
          status: res.status,
          type,
          body: text.slice(0, 1200),
          retryable: res.status === 429 || res.status >= 500,
        });
      }
      if (!json) throw new AgentError('Endpoint returned a non-JSON body', { status: res.status, body: text.slice(0, 300) });
      return json;
    } catch (err) {
      if (err?.name === 'AbortError') {
        // A user cancel is not a timeout: it must not be retried, and it must
        // not read as a slow endpoint when the UI reports why the run stopped.
        if (signal?.aborted) throw cancelled();
        throw new AgentError(`Agent request timed out after ${this.timeoutMs}ms`, { type: 'timeout', retryable: true });
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async chat({ messages, tools, toolChoice = 'auto', temperature = this.temperature, maxTokens = 2048, signal, retries = 3 }) {
    const payload = {
      model: this.model,
      messages,
      max_tokens: maxTokens,
      temperature,
      stream: false,
    };
    if (tools?.length) {
      payload.tools = tools;
      payload.tool_choice = toolChoice;
    }

    let attempt = 0;
    for (;;) {
      if (signal?.aborted) throw cancelled();
      try {
        const json = await this.#post('/chat/completions', payload, { signal });
        const choice = json.choices?.[0];
        if (!choice) throw new AgentError('Endpoint returned no choices', { body: JSON.stringify(json).slice(0, 400) });
        this.lastUsage = json.usage ?? null;
        return {
          message: choice.message ?? { role: 'assistant', content: '' },
          finishReason: choice.finish_reason ?? null,
          usage: json.usage ?? null,
          model: json.model ?? this.model,
          raw: json,
        };
      } catch (err) {
        attempt += 1;
        if (!(err instanceof AgentError) || !err.retryable || attempt > retries) throw err;
        const backoff = Math.min(8000, 600 * 2 ** attempt);
        this.log('agent retry', { attempt, status: err.status, backoff });
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
  }

  async listModels() {
    const res = await fetch(`${this.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${this.apiKey}`, 'x-opencode-session': this.sessionId },
    });
    if (!res.ok) throw new AgentError(`Model list failed: HTTP ${res.status}`, { status: res.status });
    const json = await res.json();
    return (json.data ?? []).map((m) => ({ id: m.id, name: m.name ?? m.id, context: m.limit?.context ?? null, tools: m.capabilities?.tools?.supported ?? null }));
  }

  async ping() {
    const out = await this.chat({ messages: [{ role: 'user', content: 'Reply with the single word: PONG' }], maxTokens: 16, temperature: 0 });
    return { ok: true, text: (out.message.content ?? '').trim(), model: out.model };
  }
}
