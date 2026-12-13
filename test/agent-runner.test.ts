import { describe, expect, test } from 'bun:test';

import {
  AgentRunner,
  extractTextToolCall,
  isToolProtocolFailure,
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

  test('stops at maxSteps with a usable message', async () => {
    const call = () =>
      ({ message: { role: 'assistant', content: '', tool_calls: [nativeToolCall('search_games', { query: String(Math.random()) })] } }) as Turn;
    const client = scriptedClient([call(), call(), call()]);
    const runner = new AgentRunner({ client, tools: toolsFor([]), maxSteps: 3 });
    const result = await runner.run({ task: 'x' });
    expect(client.calls.length).toBe(3);
    expect(result.text).toContain('Step limit reached');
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
});
