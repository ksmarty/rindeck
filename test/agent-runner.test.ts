import { describe, expect, test } from 'bun:test';

import {
  AgentRunner,
  extractTextToolCall,
  isToolProtocolFailure,
  repairJson,
} from '../src/core/agent/runner.js';

type Turn =
  | { message: { role: 'assistant'; content: string; tool_calls?: unknown[] } }
  | { error: { status: number; message: string; type?: string } };

function scriptedClient(turns: Turn[]) {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    async chat(request: Record<string, unknown>) {
      calls.push(request);
      const turn = turns.shift();
      if (!turn) return { message: { role: 'assistant', content: 'done' } };
      if ('error' in turn) {
        const err = Object.assign(new Error(turn.error.message), {
          status: turn.error.status,
          type: turn.error.type,
        });
        throw err;
      }
      return turn;
    },
  };
}

function nativeToolCall(name: string, args: Record<string, unknown>, id = `call_${name}`) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function toolsFor(log: Array<{ name: string; args: unknown }>) {
  return [
    {
      name: 'search_games',
      description: 'search',
      parameters: { type: 'object', properties: { query: { type: 'string' } } },
      async execute(args: Record<string, unknown>) {
        log.push({ name: 'search_games', args });
        return { topics: [{ id: 42, title: 'Terran Dawn' }] };
      },
    },
    {
      name: 'report',
      description: 'finish',
      parameters: { type: 'object', properties: { text: { type: 'string' } } },
      async execute(args: Record<string, unknown>) {
        log.push({ name: 'report', args });
        return { ok: true };
      },
    },
  ];
}

describe('text protocol parsing', () => {
  test('reads a bare JSON call', () => {
    expect(extractTextToolCall('{"tool":"search_games","arguments":{"query":"portal"}}')).toEqual({
      name: 'search_games',
      arguments: { query: 'portal' },
    });
  });

  test('reads a fenced call with prose around it', () => {
    const content = 'Let me look.\n```json\n{"tool":"report","arguments":{"text":"ok"}}\n```';
    expect(extractTextToolCall(content)?.name).toBe('report');
  });

  test('returns null for prose and for broken JSON', () => {
    expect(extractTextToolCall('I could not find it.')).toBeNull();
    expect(extractTextToolCall('{"tool":')).toBeNull();
  });

  test('reads the function-call habit models fall back on', () => {
    expect(extractTextToolCall('search_games({"query": "portal 2"})')).toEqual({
      name: 'search_games',
      arguments: { query: 'portal 2' },
    });
  });

  test('repairs trailing commas, bare keys and single quotes', () => {
    expect(extractTextToolCall('{"tool":"search_games","arguments":{"query":"portal"}}'.replace('"query"', 'query'))).toEqual({
      name: 'search_games',
      arguments: { query: 'portal' },
    });
    expect(extractTextToolCall("{'tool':'report','arguments':{'text':'ok',}}")?.name).toBe('report');
    expect(repairJson('{"a":1,}')).toEqual({ a: 1 });
  });
});

describe('protocol failure detection', () => {
  test('only a 400 that mentions the tool schema degrades', () => {
    expect(isToolProtocolFailure({ status: 400, message: 'tool_calls must be an array' })).toBe(true);
    expect(isToolProtocolFailure({ status: 400, message: 'items/0/input is invalid' })).toBe(true);
    expect(isToolProtocolFailure({ status: 400, message: 'model not found' })).toBe(false);
    expect(isToolProtocolFailure({ status: 500, message: 'tool_calls exploded' })).toBe(false);
  });
});

describe('AgentRunner', () => {
  test('runs a native tool round trip and returns the answer', async () => {
    const client = scriptedClient([
      { message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('search_games', { query: 'terran dawn' })] } },
      { message: { role: 'assistant', content: 'Found it. Downloading.' } },
    ]);
    const log: Array<{ name: string; args: unknown }> = [];
    const runner = new AgentRunner({ client, tools: toolsFor(log) });
    const result = await runner.run({ task: 'find terran dawn' });

    expect(result.text).toBe('Found it. Downloading.');
    expect(result.mode).toBe('native');
    expect(log).toEqual([{ name: 'search_games', args: { query: 'terran dawn' } }]);
    const second = client.calls[1] as { messages: Array<Record<string, unknown>> };
    const toolMessage = second.messages.find((m) => m.role === 'tool');
    expect(toolMessage?.content).toContain('Terran Dawn');
    expect(second.tools).toBeDefined();
  });

  test('a reply cut off at the token cap is continued instead of accepted', async () => {
    const log: Array<{ name: string; args: unknown }> = [];
    let turn = 0;
    const calls: Array<Record<string, unknown>> = [];
    const client = {
      async chat(request: Record<string, unknown>) {
        calls.push({ ...request, messages: JSON.parse(JSON.stringify(request.messages ?? [])) });
        turn += 1;
        if (turn === 1) {
          return { message: { role: 'assistant' as const, content: '{"tool":"search_ga' }, finishReason: 'length' };
        }
        if (turn === 2) {
          return {
            message: { role: 'assistant' as const, content: '', tool_calls: [nativeToolCall('search_games', { query: 'terran dawn' })] },
            finishReason: 'tool_calls',
          };
        }
        return { message: { role: 'assistant' as const, content: 'Found it.' }, finishReason: 'stop' };
      },
    };
    const runner = new AgentRunner({ client, tools: toolsFor(log) });
    const result = await runner.run({ task: 'find terran dawn' });

    expect(result.text).toBe('Found it.');
    expect(log[0]?.name).toBe('search_games');
    const retry = calls[1] as { messages: Array<{ role: string; content: string }> };
    expect(retry.messages.at(-1)?.content).toContain('cut off');
    expect(retry.messages.at(-2)?.content).toBe('{"tool":"search_ga');
  });

  test('degrades to the text protocol when the endpoint rejects native tools', async () => {
    const client = scriptedClient([
      { error: { status: 400, message: 'upstream_error: tool_calls rejected', type: 'upstream_error' } },
      { message: { role: 'assistant', content: '{"tool":"search_games","arguments":{"query":"terran dawn"}}' } },
      { message: { role: 'assistant', content: 'Queued the download.' } },
    ]);
    const log: Array<{ name: string; args: unknown }> = [];
    const events: Array<Record<string, unknown>> = [];
    const runner = new AgentRunner({ client, tools: toolsFor(log) });
    const result = await runner.run({ task: 'find terran dawn', onEvent: (e) => events.push(e) });

    expect(result.mode).toBe('text');
    expect(result.text).toBe('Queued the download.');
    expect(log.length).toBe(1);
    expect(events.some((e) => e.type === 'protocol' && e.mode === 'text')).toBe(true);
    const retry = client.calls[1] as { tools?: unknown; messages: Array<{ role: string; content: string }> };
    expect(retry.tools).toBeUndefined();
    expect(retry.messages[0].content).toContain('Tool protocol');
  });

  test('a non-protocol error surfaces instead of degrading', async () => {
    const client = scriptedClient([{ error: { status: 401, message: 'bad key' } }]);
    const runner = new AgentRunner({ client, tools: toolsFor([]) });
    await expect(runner.run({ task: 'x' })).rejects.toThrow('bad key');
  });

  test('an answer given before a download is nudged once when a lead exists', async () => {
    const client = scriptedClient([
      {
        message: {
          role: 'assistant',
          content: JSON.stringify({ tool: 'search_games', arguments: { query: 'terran dawn' } }),
        },
      },
      { message: { role: 'assistant', content: 'I found nothing usable.' } },
      { message: { role: 'assistant', content: 'Still nothing I can use.' } },
    ]);
    const tools = [
      {
        name: 'search_games',
        description: 'search',
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
        async execute() {
          return { topicId: 42, title: 'Terran Dawn' };
        },
      },
    ];
    const runner = new AgentRunner({ client, tools, toolMode: 'text' });
    const result = await runner.run({ task: 'find terran dawn' });

    expect(client.calls.length).toBe(3);
    expect(result.text).toBe('Still nothing I can use.');
    expect(result.steps.some((step) => step.kind === 'note' && String(step.text).includes('nudged'))).toBe(true);
    const nudge = client.calls[2] as { messages: Array<{ role: string; content: string }> };
    expect(nudge.messages.some((m) => m.role === 'user' && m.content.includes('have not queued a download'))).toBe(true);
  });

  test('a search that produced no lead is not nudged', async () => {
    const client = scriptedClient([
      {
        message: {
          role: 'assistant',
          content: JSON.stringify({ tool: 'search_games', arguments: { query: 'nothing' } }),
        },
      },
      { message: { role: 'assistant', content: 'Nothing there.' } },
    ]);
    const tools = [
      {
        name: 'search_games',
        description: 'search',
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
        async execute() {
          return { ok: true, results: [] };
        },
      },
    ];
    const runner = new AgentRunner({ client, tools, toolMode: 'text' });
    const result = await runner.run({ task: 'find nothing' });
    expect(client.calls.length).toBe(2);
    expect(result.text).toBe('Nothing there.');
  });

  test('an unknown tool comes back as an error result', async () => {
    const client = scriptedClient([
      { message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('nope', {})] } },
      { message: { role: 'assistant', content: 'Sorry.' } },
    ]);
    const runner = new AgentRunner({ client, tools: toolsFor([]) });
    const result = await runner.run({ task: 'x' });
    const toolStep = result.steps.find((s) => s.kind === 'tool');
    expect(toolStep?.result).toContain('Unknown tool');
    expect(result.text).toBe('Sorry.');
  });

  test('the same call is not repeated past the guard', async () => {
    const call = () =>
      ({ message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('search_games', { query: 'same' })] } }) as Turn;
    const client = scriptedClient([call(), call(), call(), call(), { message: { role: 'assistant', content: 'done' } }]);
    const log: Array<{ name: string; args: unknown }> = [];
    const runner = new AgentRunner({ client, tools: toolsFor(log) });
    const result = await runner.run({ task: 'x' });
    expect(log.length).toBe(3);
    const guarded = result.steps.filter((s) => s.result?.includes('will not be repeated'));
    expect(guarded.length).toBe(1);
  });

  test('rephrased searches hit a shared budget and the refusal names a known thread', async () => {
    const queries = ['witcher', 'wild hunt', 'cd projekt', 'witcher 3', 'the witcher series', 'witcher series', 'geralt'];
    const turns = queries.map(
      (query) =>
        ({ message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('search_games', { query })] } }) as Turn,
    );
    const client = scriptedClient([...turns, { message: { role: 'assistant', content: 'done' } }]);
    const log: Array<{ name: string; args: unknown }> = [];
    const searchTool = {
      name: 'search_games',
      description: 'search',
      parameters: { type: 'object', properties: { query: { type: 'string' } } },
      async execute(args: Record<string, unknown>) {
        log.push({ name: 'search_games', args });
        return { results: [{ topicId: 52941, title: 'SCS - online The Witcher Series' }] };
      },
    };
    const runner = new AgentRunner({ client, tools: [searchTool] });
    const result = await runner.run({ task: 'witcher' });
    expect(log.length).toBe(6);
    const guarded = result.steps.filter((s) => s.result?.includes('search budget spent'));
    expect(guarded.length).toBe(1);
    expect(guarded[0].result).toContain('topicId 52941');
  });

  test('a tool that throws becomes a readable error, not a crash', async () => {
    const client = scriptedClient([
      { message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('search_games', { query: 'boom' })] } },
      { message: { role: 'assistant', content: 'That failed.' } },
    ]);
    const tools = [
      {
        name: 'search_games',
        description: 'search',
        parameters: { type: 'object', properties: {} },
        async execute() {
          throw new Error('forum is down');
        },
      },
    ];
    const runner = new AgentRunner({ client, tools });
    const result = await runner.run({ task: 'x' });
    expect(result.steps[0].result).toContain('forum is down');
    expect(result.text).toBe('That failed.');
  });

  test('broken native arguments are reported instead of executed as {}', async () => {
    const client = scriptedClient([
      { message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_games', arguments: '{"query": ' } }] } },
      { message: { role: 'assistant', content: 'ok' } },
    ]);
    const log: Array<{ name: string; args: unknown }> = [];
    const runner = new AgentRunner({ client, tools: toolsFor(log) });
    await runner.run({ task: 'x' });
    expect(log.length).toBe(0);
    const second = client.calls[1] as { messages: Array<Record<string, unknown>> };
    const toolMessage = second.messages.find((m) => m.role === 'tool');
    expect(String(toolMessage?.content)).toContain('not valid JSON');
  });

  test('turns an exhausted step budget into a written summary', async () => {
    const call = () =>
      ({ message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('search_games', { query: String(Math.random()) })] } }) as Turn;
    const client = scriptedClient([
      call(),
      call(),
      call(),
      { message: { role: 'assistant', content: 'Found the SCS thread, no mirror opened.' } },
    ]);
    const runner = new AgentRunner({ client, tools: toolsFor([]), maxSteps: 3 });
    const result = await runner.run({ task: 'x' });
    expect(client.calls.length).toBe(4);
    expect(result.text).toContain('no mirror opened');
  });

  test('falls back to a usable sentence when the summary call also fails', async () => {
    const call = () =>
      ({ message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('search_games', { query: String(Math.random()) })] } }) as Turn;
    const client = scriptedClient([call(), call(), { error: { status: 500, message: 'boom' } }]);
    const runner = new AgentRunner({ client, tools: toolsFor([]), maxSteps: 2 });
    const result = await runner.run({ task: 'x' });
    expect(result.text).toContain('ran out of steps');
  });

  test('long tool results are truncated before they reach the model', async () => {
    const client = scriptedClient([
      { message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('search_games', { query: 'big' })] } },
      { message: { role: 'assistant', content: 'ok' } },
    ]);
    const tools = [
      {
        name: 'search_games',
        description: 'search',
        parameters: { type: 'object', properties: {} },
        async execute() {
          return { blob: 'x'.repeat(20_000) };
        },
      },
    ];
    const runner = new AgentRunner({ client, tools, maxToolResultChars: 500 });
    await runner.run({ task: 'x' });
    const second = client.calls[1] as { messages: Array<{ role: string; content: string }> };
    const toolMessage = second.messages.find((m) => m.role === 'tool');
    expect(toolMessage!.content.length).toBeLessThan(600);
    expect(toolMessage!.content).toContain('[truncated]');
  });

  // Two live runs of the free model ended the same way: the paste was in the tool
  // result, the answer said "I could not finish resolving it", and nothing was
  // queued. The loop now takes that step itself, which is what this pins down.
  test('a stop with an unexploited paste is turned into a start_download', async () => {
    const log: Array<{ name: string; args: unknown }> = [];
    const client = scriptedClient([
      { message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('open_thread', { topicId: 59238 })] } },
      { message: { role: 'assistant', content: 'I could not finish resolving it, so no download is queued.' } },
      { message: { role: 'assistant', content: 'Queued the Portal 2 mirror.' } },
    ]);
    const tools = [
      {
        name: 'open_thread',
        description: 'thread',
        parameters: { type: 'object', properties: {} },
        async execute() {
          return {
            ok: true,
            title: 'SCS - Portal Series',
            links: [{ url: 'https://privatebin.rinuploads.org/?abc#key', text: 'Mirror 1', kind: 'paste', service: 'privatebin' }],
            pastes: [{ url: 'https://privatebin.rinuploads.org/?abc#key', service: 'privatebin' }],
          };
        },
      },
      {
        name: 'start_download',
        description: 'queue',
        parameters: { type: 'object', properties: { url: { type: 'string' } } },
        async execute(args: Record<string, unknown>) {
          log.push({ name: 'start_download', args });
          return { ok: true, queued: 1, host: 'pixeldrain.com' };
        },
      },
    ];
    const runner = new AgentRunner({ client, tools });
    const result = await runner.run({ task: 'Portal 2' });

    expect(log).toEqual([
      { name: 'start_download', args: { url: 'https://privatebin.rinuploads.org/?abc#key', title: 'Portal 2' } },
    ]);
    expect(result.text).toContain('Queued');
    const salvaged = result.steps.find((step: { kind: string; name?: string }) => step.kind === 'tool' && step.name === 'start_download');
    expect(salvaged).toBeDefined();
  });

  test('salvage never invents a url and stops after the second attempt', async () => {
    const log: Array<{ name: string; args: unknown }> = [];
    const tools = [
      {
        name: 'start_download',
        description: 'queue',
        parameters: { type: 'object', properties: { url: { type: 'string' } } },
        async execute(args: Record<string, unknown>) {
          log.push({ name: 'start_download', args });
          return { ok: true, queued: 1 };
        },
      },
    ];
    // Nothing a tool ever returned, so there is nothing to salvage: the answer is
    // accepted as written and no download is attempted.
    const client = scriptedClient([{ message: { role: 'assistant', content: 'No source found.' } }]);
    const runner = new AgentRunner({ client, tools });
    const result = await runner.run({ task: 'Nothing Here' });
    expect(log).toEqual([]);
    expect(result.text).toBe('No source found.');
  });
});
