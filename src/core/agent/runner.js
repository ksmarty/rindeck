// The agent loop: system prompt → tool calls → tool results → final answer.
const SEARCH_TOOLS = new Set(['search_games', 'search_forum_for_game_files', 'search_forum']);
const SEARCH_LIMIT = 6;
// The model is allowed to stop twice with an unexploited link in hand; after
// that, another automatic attempt would be a loop, not a rescue.
const SALVAGE_LIMIT = 2;

/** Raised at any step boundary after the caller's signal fired. */
function cancelled(signal) {
  const err = new Error('Agent run cancelled');
  err.name = 'AbortError';
  err.type = 'cancelled';
  err.cancelled = true;
  return err;
}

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
- Forum 22 threads hold one block per game, titled "SCS - <Game> [dd.mm.yyyy]". The block links to one of two source kinds, and which one a thread uses varies:
  - a filecrypt container at filecrypt.cc/Container/<CODE>.html listing one mirror per host, mirror list gated by a captcha;
  - a privatebin paste at privatebin.rinuploads.org whose text holds the host links, gated by Cloudflare.
  Take the URL from the thread's newestDownload links — never assume the thread has a filecrypt container when its links say otherwise.
- filecrypt gates the mirror list behind a captcha. resolve_source renders the container headlessly and reports blocked:"captcha" when it hits that wall — it cannot pass it. open_container is the cure: it shows the page in a real window, the user clicks the captcha, and the mirrors come back. Report to the user first ("Click the captcha in the window that opens"), then call open_container.
- privatebin pastes sit behind Cloudflare. resolve_source reports blocked:"cloudflare" when the challenge will not clear on its own — same cure: open_container with the paste url, the user clears the check once in the window, and the paste text comes back. Do not retry resolve_source on the same url first.
- Container and paste contents list file hosts (buzzheavier, 1fichier, pixeldrain, gofile, …), often with the password "cs.rin.ru".

Rules:
1. Work in small steps and use the tools. Never guess a URL you have not seen in a tool result.
2. Prefer sources that download over plain HTTP: direct file URLs, forum attachments, pixeldrain/gofile API links. Use inspect_source to check a URL before downloading it.
3. A link is one of three things, and each has one tool:
   - inspect_source says "direct" → start_download it;
   - it is a filecrypt container → open_container;
   - it is a host page (vikingfile, rootz, clicknupload, buzzheavier, 1fichier) → browser_download. That opens the page in a window, catches the file URL the page itself starts, and queues it. Do not report a game as unavailable while browser_download has not been tried on its mirrors.
3b. A container that resolves but lists no file host links means the captcha was not cleared or the container is dead. Call open_container once, then report the game as unavailable rather than retrying the same URL.
4. When a tool result carries a "next" field, do exactly that next. Never repeat a tool call with the same arguments — the previous result already answered it.
4a. open_thread returns newestDownload — the newest post that carries a download link. Start from its links, not from older posts; the newest post is also where the current password, if any, is printed.
4b. The path is: find the SCS thread → resolve_source on the newestDownload link (paste or container, whichever it is) → if blocked, report and call open_container with that url → start_download one fileCandidates entry. Do not go back to the forum index between those steps.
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

// Models get JSON wrong in the same four ways every time: a fence around it, a
// trailing comma, single-quoted strings, or bare keys. Repairing those costs
// nothing and saves a whole round trip on an endpoint that would otherwise
// receive `{}` as the tool's arguments.
export function repairJson(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return null;
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  const candidates = [text];
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // fall through to the repairs below
    }
    const repaired = candidate
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":')
      .replace(/'([^'\\]*)'/g, '"$1"')
      .replace(/\b(None|nil)\b/g, 'null');
    try {
      return JSON.parse(repaired);
    } catch {
      // not JSON at all
    }
  }
  return null;
}

function parseArgString(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return repairJson(raw);
  }
}

// Some models emit the call as text instead of a native tool_calls array.
// Accept ```json {"tool":"x","arguments":{}}``` and bare JSON of that shape.
export function extractTextToolCall(content) {
  if (typeof content !== 'string') return null;
  const trimmed = content.trim();
  if (!trimmed) return null;

  // Shape 1: a bare call the model wrote by habit — search_games({"query":"x"}).
  const callSyntax = /(?:^|\n)\s*([a-z_][a-z0-9_]*)\s*\(\s*(\{[\s\S]*?\})\s*\)/i.exec(trimmed);
  if (callSyntax) {
    const args = repairJson(callSyntax[2]);
    if (args && typeof args === 'object') return { name: callSyntax[1], arguments: args };
  }

  if (!trimmed.includes('{')) return null;
  const fenced = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  const candidates = [...fenced, trimmed];
  for (const raw of candidates) {
    // A single message may hold several objects; the first tool-shaped one wins.
    for (const obj of jsonObjectsIn(raw)) {
      const name = obj.tool ?? obj.name ?? obj.function?.name;
      const args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.input ?? obj.function?.arguments ?? {};
      if (typeof name === 'string' && name.length && typeof args === 'object' && args !== null) {
        if (!Array.isArray(args)) return { name, arguments: args };
      }
    }
  }
  return null;
}

function* jsonObjectsIn(raw) {
  const text = String(raw ?? '');
  let index = text.indexOf('{');
  while (index >= 0) {
    const slice = text.slice(index);
    const parsed = repairJson(slice);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) yield parsed;
    const next = text.indexOf('{', index + 1);
    if (next < 0) break;
    index = next;
  }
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
    maxSteps = 20,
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

  async #summarise(messages, signal) {
    const turn = await this.client.chat({
      messages: [
        ...messages,
        {
          role: 'user',
          content:
            'Stop using tools. In one short paragraph: the game, the best source you found, the filename if known, and anything the user must do by hand. No JSON, no markdown.',
        },
      ],
      signal,
      maxTokens: 400,
    });
    if (turn.usage) {
      // Usage still counts toward the run report.
      this.lastUsage = turn.usage;
    }
    return typeof turn.message?.content === 'string' ? turn.message.content : '';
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
      if (signal?.aborted) throw cancelled(signal);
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

  // Mechanical last step: the model read a thread, saw the paste or the container
  // in the result, and wrote a summary instead of downloading from it. Every URL
  // here came out of a tool result, so this cannot invent a source the model never
  // found — and start_download resolves a paste, a container or a host page by
  // itself, so one call covers all three shapes.
  #salvageCall(steps, task) {
    const tried = new Set(
      steps
        .filter((step) => step.kind === 'tool' && step.name === 'start_download')
        .map((step) => String(step.args?.url ?? '')),
    );
    const strong = [];
    const weak = [];
    const add = (list, url) => {
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
      if (strong.includes(url) || weak.includes(url)) return;
      list.push(url);
    };
    for (const step of steps) {
      if (step.kind !== 'tool') continue;
      let parsed;
      try {
        parsed = JSON.parse(step.result);
      } catch {
        continue;
      }
      for (const paste of Array.isArray(parsed?.pastes) ? parsed.pastes : []) add(strong, paste?.url);
      for (const file of Array.isArray(parsed?.files) ? parsed.files : []) add(strong, file?.url);
      for (const file of Array.isArray(parsed?.fileCandidates) ? parsed.fileCandidates : []) add(strong, file?.url);
      for (const link of Array.isArray(parsed?.links) ? parsed.links : []) {
        if (link?.kind === 'paste' || link?.kind === 'container') add(strong, link.url);
        else if (link?.kind === 'file' || link?.kind === 'host') add(weak, link.url);
      }
    }
    const url = [...strong, ...weak].find((candidate) => !tried.has(candidate));
    if (!url) return null;
    return { name: 'start_download', args: { url, title: String(task ?? '').slice(0, 80) } };
  }

  #queuedIn(steps) {
    return steps.some(
      (step) =>
        step.kind === 'tool' && step.name === 'start_download' &&
        /"queued":\s*[1-9]/.test(String(step.result ?? '')),
    );
  }

  // Executes the salvage call and feeds its result back as if the model had made
  // it. Returns false when there is nothing to salvage, so the caller can fall
  // through to the nudge or the final answer.
  async #attemptSalvage({ steps, task, context, messages, mode, content, onEvent, index, callId }) {
    const forced = this.#salvageCall(steps, task);
    if (!forced) return false;
    const tool = this.tools.find((t) => t.name === forced.name);
    if (!tool) return false;
    onEvent({ type: 'tool', name: forced.name, args: forced.args, step: index });
    let result;
    try {
      result = await tool.execute(forced.args, context);
    } catch (err) {
      result = { error: err?.message ? String(err.message) : String(err) };
    }
    let serialized = JSON.stringify(result ?? null);
    if (serialized.length > this.maxToolResultChars) {
      serialized = `${serialized.slice(0, this.maxToolResultChars)}… [truncated]`;
    }
    steps.push({ index, kind: 'tool', name: forced.name, args: forced.args, result: serialized });
    onEvent({ type: 'toolResult', name: forced.name, result, step: index });
    steps.push({
      index,
      kind: 'note',
      text: `the app ran ${forced.name} itself — the model stopped with that step still open`,
    });
    if (mode === 'native') {
      messages.push({
        role: 'assistant',
        content: content || null,
        tool_calls: [
          { id: callId, type: 'function', function: { name: forced.name, arguments: JSON.stringify(forced.args) } },
        ],
      });
      messages.push({ role: 'tool', tool_call_id: callId, name: forced.name, content: serialized });
    } else {
      messages.push({ role: 'assistant', content: String(content ?? '').trim() || '(stopped early)' });
      messages.push({ role: 'user', content: `TOOL RESULT ${forced.name}\n${serialized}` });
      messages.push({
        role: 'user',
        content: `${forced.name} was called for you on the link you already had. Continue from that result: say what was queued, or what blocked it.`,
      });
    }
    return true;
  }

  async #loop({ task, context, signal, onEvent, history }) {
    const mode = this.#resolveMode();
    // The roster is prose, not schema. SubQ Savant answered "none of my tools can
    // search the forum" with search_games sitting in the request's tool list, so
    // the names go where a weak model actually reads them.
    const roster =
      `\n\nYour tools in this session, every one of them present and callable: ${this.tools.map((t) => t.name).join(', ')}. ` +
      'search_games searches the forum by title and is the first call for any game name. ' +
      'Never report a capability as missing before you have tried the tool that provides it.';
    const system = mode === 'text' ? `${SYSTEM_PROMPT}\n\n${TOOL_PROTOCOL}${roster}` : `${SYSTEM_PROMPT}${roster}`;
    const messages = [{ role: 'system', content: system }, ...history, { role: 'user', content: task }];
    const steps = [];
    let finalText = '';
    const usageTotal = { prompt_tokens: 0, completion_tokens: 0 };
    const seen = new Map();
    // A weak model will rephrase the same search instead of using the results it
    // already has: SubQ Savant ran search_forum_for_game_files six times with
    // "Witcher", "Wild Hunt", "CD Projekt" and spent its whole budget. The exact
    // repeated-call guard cannot see those, so the search tools get a shared
    // budget and the refusal carries the thread ids the model already found.
    const searchCalls = { count: 0, ids: [] };
    let nudged = false;
    let salvaged = 0;
    let truncated = false;

    for (let i = 0; i < this.maxSteps; i += 1) {
      if (signal?.aborted) throw cancelled(signal);
      // The last two steps are for closing out, not for exploring: a wander that
      // ends at the step limit with no download and no summary helps nobody.
      if (i === this.maxSteps - 2 && steps.some((s) => s.kind === 'tool')) {
        messages.push({
          role: 'user',
          content:
            'Two steps left. If a tool result already contains a plausible file URL, call start_download now. Otherwise finish with one short paragraph saying what you checked and what the user must open by hand.',
        });
      }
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

      // A reply cut off at the token cap is not an answer: half a JSON call parses
      // as broken arguments and half a summary reads like a dead end. Ask for the
      // rest once, then let the normal paths deal with it.
      if (turn.finishReason === 'length' && !truncated) {
        truncated = true;
        messages.push({ role: 'assistant', content: content.trim() || '(cut off)' });
        messages.push({
          role: 'user',
          content:
            'That reply was cut off by the output limit. Continue from the exact point it stopped and keep it short. If you meant to call a tool, emit the call now instead of prose.',
        });
        steps.push({ index: i, kind: 'note', text: 'reply truncated; asked to continue' });
        onEvent({ type: 'note', text: 'reply hit the output limit; asked the agent to continue', step: i });
        continue;
      }
      const nativeCalls = mode === 'native' && Array.isArray(message.tool_calls) ? message.tool_calls : [];
      const fallback = nativeCalls.length ? null : extractTextToolCall(content);
      const calls = nativeCalls.length
        ? nativeCalls.map((c) => {
            const parsed = parseArgString(c.function?.arguments);
            return {
              id: c.id,
              name: c.function?.name,
              args: parsed ?? {},
              brokenArgs: parsed === null,
            };
          })
        : fallback
          ? [{ id: `text_${i}`, name: fallback.name, args: fallback.arguments, brokenArgs: false }]
          : [];

      if (!calls.length) {
        // Weaker models declare defeat while the answer is sitting in a tool
        // result they have already seen — SubQ Savant did exactly that after one
        // search, having never opened the thread it was given. One nudge, once,
        // catches that without letting a stubborn model loop.
        const queued = this.#queuedIn(steps);
        // The last resort before giving up: the model stops with a paste or a host
        // page in a tool result it already read, and never calls start_download on
        // it. Two runs of the free model did exactly that, so the app takes the
        // step itself. It uses only URLs a tool returned, and start_download
        // resolves a paste, a container or a landing page on its own.
        if (!queued && salvaged < SALVAGE_LIMIT) {
          const callId = `salvage_${i}_${salvaged + 1}`;
          const ran = await this.#attemptSalvage({
            steps,
            task,
            context,
            messages,
            mode,
            content,
            onEvent,
            index: i,
            callId,
          });
          if (ran) {
            salvaged += 1;
            continue;
          }
        }
        // Only worth a nudge when a tool result actually holds a lead: a topic id,
        // a file candidate or a link. Otherwise the model already looked and found
        // nothing, and a second look costs steps without changing the answer.
        const lead = steps.some(
          (step) =>
            step.kind === 'tool' && /"topicId":|"fileCandidates":|"links":\[/.test(String(step.result ?? '')),
        );
        // A refusal that names a missing capability is a hallucination when the
        // roster above lists it — worth one nudge even with no lead yet.
        const refused =
          /\b(I ca(?:n|')?n?o?t|cannot|can't|unable to|no tool|none of (?:the|these|them|my) tools|not available (?:here|in this session))\b/i.test(
            content,
          );
        if (!queued && (lead || refused) && !nudged) {
          nudged = true;
          messages.push({ role: 'assistant', content: content.trim() || '(no answer yet)' });
          messages.push({
            role: 'user',
            content:
              `You have not queued a download yet, and nothing is missing from your tool list: ${this.tools.map((t) => t.name).join(', ')}. ` +
              'Do not finish: take the next step on a result you already have — open_thread with a topicId from the search, then resolve_source on the paste or container it lists, then start_download on one file candidate. Use only ids and URLs that appeared in a tool result; never invent a URL. If the results truly contain no thread for this game, reply with plain prose naming what is missing.',
          });
          steps.push({ index: i, kind: 'note', text: 'nudged: answer came before a download' });
          onEvent({ type: 'note', text: 'nudged the agent to keep going', step: i });
          continue;
        }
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
        if (signal?.aborted) throw cancelled(signal);
        const signature = `${call.name}:${JSON.stringify(call.args ?? {})}`;
        const count = (seen.get(signature) ?? 0) + 1;
        seen.set(signature, count);

        onEvent({ type: 'tool', name: call.name, args: call.args, step: i });
        let result;
        if (call.brokenArgs) {
          // Executing with `{}` looks like a tool bug to the model; naming the
          // real problem gets a corrected call on the next turn.
          result = {
            error: 'The arguments were not valid JSON, so nothing ran. Call the tool again with a plain JSON object.',
          };
        } else if (SEARCH_TOOLS.has(call.name) && searchCalls.count >= SEARCH_LIMIT) {
          result = {
            error: `search budget spent (${SEARCH_LIMIT} searches). Stop searching and use a thread you already opened.`,
            next: searchCalls.ids.length
              ? `call open_thread with topicId ${searchCalls.ids[0]}, or browser_download on a mirror inside it`
              : 'call open_thread on the forum thread from the first search result',
          };
        } else if (count > this.repeats) {
          result = { error: 'This exact call was already made and will not be repeated. Use the earlier result, try different arguments, or finish.' };
        } else if (!this.tools.some((t) => t.name === call.name)) {
          result = { error: `Unknown tool "${call.name}". Available: ${this.tools.map((t) => t.name).join(', ')}` };
        } else {
          const tool = this.tools.find((t) => t.name === call.name);
          try {
            result = await tool.execute(call.args ?? {}, context, { signal });
          } catch (err) {
            if (signal?.aborted) throw cancelled(signal);
            result = { error: err?.message ? String(err.message) : String(err) };
          }
        }
        if (signal?.aborted) throw cancelled(signal);

        if (SEARCH_TOOLS.has(call.name)) {
          searchCalls.count += 1;
          const text = JSON.stringify(result ?? null);
          for (const match of text.matchAll(/"topicId":(\d+)/g)) {
            if (!searchCalls.ids.includes(match[1])) searchCalls.ids.push(match[1]);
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

    if (signal?.aborted) throw cancelled(signal);
    if (!finalText) {
      // The budget ran out mid-search with a usable link already in hand — the
      // third live run spent twelve steps rephrasing searches and never got to
      // the paste it had read. Take the mechanical step before writing the
      // closing paragraph, so the paragraph describes a queued download.
      if (salvaged < SALVAGE_LIMIT && !this.#queuedIn(steps)) {
        const ran = await this.#attemptSalvage({
          steps,
          task,
          context,
          messages,
          mode,
          content: '',
          onEvent,
          index: this.maxSteps,
          callId: `salvage_${this.maxSteps}_${salvaged + 1}`,
        });
        if (ran) salvaged += 1;
      }
      // Out of steps with the tool loop still open: ask for the closing paragraph
      // without tools. A real answer beats "step limit reached" on a TV.
      const summary = await this.#summarise(messages, signal).catch(() => '');
      const lastNote = steps.filter((s) => s.kind === 'note').pop();
      finalText =
        summary.trim() ||
        lastNote?.text ||
        'I ran out of steps before a download could be confirmed. Open the game thread and pick a mirror by hand.';
      steps.push({ index: this.maxSteps, kind: 'answer', text: finalText });
      onEvent({ type: 'answer', text: finalText, step: this.maxSteps });
    }

    return { text: finalText, steps, usage: usageTotal, messages, mode };
  }
}
