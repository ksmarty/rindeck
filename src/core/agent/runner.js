// The agent loop: system prompt → tool calls → tool results → final answer.
// Bounded by maxSteps; every step is reported so the TV UI can show what it is
// doing instead of a spinner.
//
// Two tool protocols, because they are not interchangeable in practice:
// - "native": assistant messages carry a tool_calls array and results come
//   back as role:"tool" messages. Correct per spec, but some OpenAI-compatible
//   proxies cannot round-trip it. The opencode.ai /inference/go/ gateway in
//   particular rejects every follow-up turn with
//   "validation_error: input/N/output: must be string | array | match a schema"
//   no matter how the tool message is shaped.
// - "text": no tools are sent; the model emits one JSON object per message and
//   results go back as plain user messages. Works on every chat-completions
//   endpoint, including the one that cannot do native calls.

export const SYSTEM_PROMPT = `You are the download agent inside RinDeck, a TV app that installs games from the CS.RIN.RU forum (cs.rin.ru). The user picked a game; your job is to end up with a working download for it.

How the forum is laid out:
- Game threads live in forum 10 (Main Forum) and its subforums. Titles look like "[Info] Game Name".
- The first post of a game thread usually has a "Downloads:" section linking to a thread in forum 22 (Steam Content Sharing), or straight at a mirror.
- Forum 22 threads hold one block per game. Two shapes exist:
  - newer: "Mirror 1 → filecrypt.cc link" — a container page at filecrypt.cc/Container/<CODE>.html listing one mirror per host;
  - older: "Mirror 1 → privatebin link" — a paste at privatebin.rinuploads.org whose text holds the host links.
  Both are Cloudflare-protected. Call resolve_source with the container or paste URL: it renders the page in a real browser engine and returns the mirrors it found. If it answers needsUserAction, the user has to open that URL themselves.
- Container and paste contents list file hosts (buzzheavier, 1fichier, pixeldrain, gofile, …), often with the password "cs.rin.ru".

Rules:
1. Work in small steps and use the tools. Never guess a URL you have not seen in a tool result.
2. Prefer sources that download over plain HTTP: direct file URLs, forum attachments, pixeldrain/gofile API links. Use inspect_link to check a URL before downloading it.
3. If a host needs JavaScript, a captcha or an account, do not fight it: call start_download for the page URL only if inspect_source says it is direct, otherwise call resolve_source or report which link the user must open by hand.
4. When a tool result carries a "next" field, do exactly that next. Never repeat a tool call with the same arguments — the previous result already answered it.
5. Match the game the user asked for. Do not pick a DLC, a soundtrack, a trainer or a different region unless nothing else exists.
6. When a download has started, stop and summarise: game, source host, filename, destination, and anything the user must do by hand.
7. Keep replies short — this is read on a TV. No markdown tables, no long paragraphs.
8. If you cannot find any source, say what you checked and what was missing.`;

// Used only in text mode: the exact wire format the loop parses.
export const TOOL_PROTOCOL = `Tool protocol for this conversation — read carefully, it overrides any habit of calling functions natively:
- When you need a tool, reply with exactly one JSON object and nothing else, on one line:
  {"tool":"<tool name>","arguments":{...}}
- One tool call per message. Do not wrap it in prose, do not use markdown fences, do not add a second object.
- The tool's result arrives as the next user message. Then call the next tool, or finish.
- When you are done, reply in plain prose with no JSON at all. That final message is what the user sees.`;

function parseArgString(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Some models emit the call as text instead of a native tool_calls array.
// Accept ```json {"tool":"x","arguments":{}}``` and bare JSON of that shape.
export function extractTextToolCall(content) {
  if (typeof content !== 'string' || !content.includes('{')) return null;
  const fenced = [...content.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  const candidates = [...fenced, content];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) continue;
    const slice = trimmed.slice(start, end + 1);
    try {
      const obj = JSON.parse(slice);
      const name = obj.tool ?? obj.name ?? obj.function?.name;
      const args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.function?.arguments ?? {};
      if (typeof name === 'string' && name.length && typeof args === 'object') {
        return { name, arguments: args };
      }
    } catch {
      // Not JSON: keep looking.
    }
  }
  return null;
}

// A 400 that mentions the tool-input schema means the proxy cannot carry a
// native tool round-trip; anything else is a normal failure worth surfacing.
export function isToolProtocolFailure(err) {
  if (err?.status !== 400) return false;
  const text = `${err?.message ?? ''} ${err?.type ?? ''} ${err?.body ?? ''}`;
  return /validation_error|\binput\b|tool_calls|upstream_error|function.*schema/i.test(text);
}

export class AgentRunner {
  /**
   * @param {{client: any, tools: Array<{name: string, description: string,
   *          parameters: unknown, execute: (args: Record<string, unknown>) => unknown}>,
   *          logger?: (message: string) => void, maxSteps?: number,
   *          maxToolResultChars?: number, toolMode?: 'auto' | 'native' | 'text'}} options
   */
  constructor({
    client,
    tools,
    logger = () => {},
    maxSteps = 14,
    maxToolResultChars = 6000,
    toolMode = 'auto',
  } = {}) {
    this.client = client;
    this.tools = tools;
    this.log = logger;
    this.maxSteps = maxSteps;
    this.maxToolResultChars = maxToolResultChars;
    this.toolMode = toolMode;
    this.repeats = 3;
    this.degraded = false;
  }

  #toolSpecs() {
    return this.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }

  #resolveMode() {
    if (this.toolMode === 'native' || this.toolMode === 'text') return this.toolMode;
    // "auto" starts native: it is the format that carries tool structure best.
    // The degrade path below switches to text on the first protocol rejection.
    return 'native';
  }

  /**
   * @param {{task: string, context?: Record<string, unknown>, signal?: AbortSignal,
   *          onEvent?: (event: Record<string, unknown>) => void,
   *          history?: Array<Record<string, unknown>>}} input
   */
  async run({ task, context = {}, signal, onEvent = () => {}, history = [] }) {
    try {
      return await this.#loop({ task, context, signal, onEvent, history });
    } catch (err) {
      if (!this.degraded && this.#resolveMode() === 'native' && isToolProtocolFailure(err)) {
        this.degraded = true;
        this.toolMode = 'text';
        this.log('endpoint rejected the native tool round-trip; retrying with the text protocol');
        onEvent({ type: 'protocol', mode: 'text', reason: String(err?.message ?? err) });
        return this.#loop({ task, context, signal, onEvent, history });
      }
      throw err;
    }
  }

  async #loop({ task, context, signal, onEvent, history }) {
    const mode = this.#resolveMode();
    const system = mode === 'text' ? `${SYSTEM_PROMPT}\n\n${TOOL_PROTOCOL}` : SYSTEM_PROMPT;
    const messages = [{ role: 'system', content: system }, ...history, { role: 'user', content: task }];
    const steps = [];
    let finalText = '';
    const usageTotal = { prompt_tokens: 0, completion_tokens: 0 };
    const seen = new Map();

    for (let i = 0; i < this.maxSteps; i += 1) {
      onEvent({ type: 'thinking', step: i });
      const turn = await this.client.chat({
        messages,
        tools: mode === 'native' ? this.#toolSpecs() : undefined,
        toolChoice: mode === 'native' ? 'auto' : undefined,
        signal,
        maxTokens: 2048,
      });
      if (turn.usage) {
        usageTotal.prompt_tokens += turn.usage.prompt_tokens ?? 0;
        usageTotal.completion_tokens += turn.usage.completion_tokens ?? 0;
      }

      const message = turn.message;
      const content = typeof message.content === 'string' ? message.content : '';
      const nativeCalls = mode === 'native' && Array.isArray(message.tool_calls) ? message.tool_calls : [];
      const fallback = nativeCalls.length ? null : extractTextToolCall(content);
      const calls = nativeCalls.length
        ? nativeCalls.map((c) => ({
            id: c.id,
            name: c.function?.name,
            args: parseArgString(c.function?.arguments) ?? {},
          }))
        : fallback
          ? [{ id: `text_${i}`, name: fallback.name, args: fallback.arguments }]
          : [];

      if (!calls.length) {
        finalText = content.trim();
        steps.push({ index: i, kind: 'answer', text: finalText });
        onEvent({ type: 'answer', text: finalText, step: i });
        break;
      }

      if (mode === 'native') {
        messages.push({
          role: 'assistant',
          content: content || null,
          tool_calls: nativeCalls.length
            ? nativeCalls
            : [
                {
                  id: calls[0].id,
                  type: 'function',
                  function: { name: calls[0].name, arguments: JSON.stringify(calls[0].args) },
                },
              ],
        });
      } else if (content.trim()) {
        messages.push({ role: 'assistant', content: content.trim() });
      }

      const requested = calls.filter((c) => typeof c.name === 'string' && c.name.length);
      if (!requested.length) {
        // Text mode produced JSON we cannot read as a call: ask for a better one.
        messages.push({
          role: 'user',
          content: `That was not a usable tool call. Reply with exactly {"tool":"<name>","arguments":{...}} using one of: ${this.tools
            .map((t) => t.name)
            .join(', ')} — or, if you are done, plain prose with no JSON.`,
        });
        continue;
      }

      for (const call of requested) {
        const signature = `${call.name}:${JSON.stringify(call.args ?? {})}`;
        const count = (seen.get(signature) ?? 0) + 1;
        seen.set(signature, count);

        onEvent({ type: 'tool', name: call.name, args: call.args, step: i });
        let result;
        if (count > this.repeats) {
          result = { error: 'This exact call was already made and will not be repeated. Use the earlier result, try different arguments, or finish.' };
        } else if (!this.tools.some((t) => t.name === call.name)) {
          result = { error: `Unknown tool "${call.name}". Available: ${this.tools.map((t) => t.name).join(', ')}` };
        } else {
          const tool = this.tools.find((t) => t.name === call.name);
          try {
            result = await tool.execute(call.args ?? {}, context);
          } catch (err) {
            result = { error: err?.message ? String(err.message) : String(err) };
          }
        }

        let serialized = JSON.stringify(result ?? null);
        if (serialized.length > this.maxToolResultChars) {
          serialized = `${serialized.slice(0, this.maxToolResultChars)}… [truncated]`;
        }
        steps.push({ index: i, kind: 'tool', name: call.name, args: call.args, result: serialized });
        onEvent({ type: 'toolResult', name: call.name, result, step: i });

        if (mode === 'native') {
          messages.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: serialized });
        } else {
          messages.push({ role: 'user', content: `TOOL RESULT ${call.name}\n${serialized}` });
        }
      }

      if (content.trim() && mode === 'native') {
        steps.push({ index: i, kind: 'note', text: content.trim() });
        onEvent({ type: 'note', text: content.trim(), step: i });
      }
    }

    if (!finalText) {
      const lastNote = steps.filter((s) => s.kind === 'note').pop();
      finalText = lastNote?.text
        ? `${lastNote.text}\n\n(Step limit reached.)`
        : 'Step limit reached before a source was confirmed.';
    }

    return { text: finalText, steps, usage: usageTotal, messages, mode };
  }
}
