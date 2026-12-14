// The download agent: one conversation per game, kept alive so a follow-up
// ("here are the links from the paste") continues the same thread instead of
// starting over.
import { AgentClient } from '../core/agent/client.js';
import { AgentRunner } from '../core/agent/runner.js';
import { createAgentTools } from '../core/agent/tools.js';
import type { ForumApi } from './forum.ts';
import type { SourceResolver } from './resolver.ts';
import type { DownloadService } from './downloads.ts';
import type { Settings, AgentResult, AgentEvent } from '../shared/types.ts';

type ChatMessage = { role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string; name?: string };

export type AgentRunInput = {
  task: string;
  /** Continue the current thread instead of starting a new one. */
  followUp?: boolean;
  gameTitle?: string | null;
  topicId?: number | null;
};

export class AgentService {
  private readonly forum: ForumApi;
  private readonly resolver: SourceResolver;
  private readonly downloads: DownloadService;
  private settings: Settings;
  private readonly emit: (event: AgentEvent) => void;
  private history: ChatMessage[] = [];
  private controller: AbortController | null = null;
  private running = false;

  constructor(opts: {
    forum: ForumApi;
    resolver: SourceResolver;
    downloads: DownloadService;
    settings: () => Settings;
    emit: (event: AgentEvent) => void;
  }) {
    this.forum = opts.forum;
    this.resolver = opts.resolver;
    this.downloads = opts.downloads;
    this.settings = opts.settings();
    this.emit = opts.emit;
  }

  updateSettings(settings: Settings): void {
    this.settings = settings;
  }

  isRunning(): boolean {
    return this.running;
  }

  resetThread(): void {
    this.history = [];
  }

  cancel(): { ok: boolean } {
    if (!this.controller) return { ok: false };
    this.controller.abort();
    return { ok: true };
  }

  async models(): Promise<{ ok: boolean; models: string[]; error?: string }> {
    const client = this.client();
    try {
      const list = await client.listModels();
      return { ok: true, models: list.map((m: unknown) => String((m as { id?: string }).id ?? '')).filter(Boolean) };
    } catch (err) {
      return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  private client(): AgentClient {
    const { baseUrl, apiKey, model, temperature } = this.settings.agent;
    return new AgentClient({ baseUrl, apiKey, model, temperature, timeoutMs: 120000 });
  }

  async run(input: AgentRunInput): Promise<AgentResult> {
    if (this.running) return { ok: false, error: 'the agent is already running', steps: 0, text: '' };
    const { apiKey, maxSteps } = this.settings.agent;
    if (!apiKey) return { ok: false, error: 'no agent API key configured — open Settings first', steps: 0, text: '' };
    if (!this.settings.installDir) return { ok: false, error: 'no install folder configured — open Settings first', steps: 0, text: '' };

    this.running = true;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    if (!input.followUp) this.history = [];

    const tools = createAgentTools({
      session: this.forum,
      resolver: this.resolver,
      downloads: this.downloads.manager,
      installDir: () => this.settings.installDir,
      signal,
      emit: (note: { type: string; message?: string }) =>
        this.emit({ type: 'note', message: note.message ?? '' }),
    });

    const runner = new AgentRunner({
      client: this.client(),
      tools: tools.definitions
        .filter((d: { function: { name: string } }) => tools.has(d.function.name))
        .map((d: { function: { name: string; description: string; parameters: unknown } }) => ({
          name: d.function.name,
          description: d.function.description,
          parameters: d.function.parameters,
          execute: (args: Record<string, unknown>) => tools.execute(d.function.name, args),
        })),
      maxSteps,
      toolMode: this.settings.agent.toolMode ?? 'auto',
      logger: (message: string) => this.emit({ type: 'log', message }),
    });

    const task = this.buildTask(input);
    try {
      const result = await runner.run({
        task,
        history: this.history,
        signal,
        onEvent: (event: Record<string, unknown>) => {
          const kind = String(event['type'] ?? 'log');
          if (kind === 'protocol') {
            this.emit({ type: 'note', message: 'Endpoint cannot carry native tool calls — switched to the text tool protocol.' });
            return;
          }
          const allowed = ['thinking', 'note', 'tool', 'toolResult', 'answer', 'done', 'error', 'log', 'cancelled'];
          this.emit({
            type: (allowed.includes(kind) ? kind : 'log') as AgentEvent['type'],
            step: Number(event['step'] ?? 0),
            name: event['name'] ? String(event['name']) : undefined,
            text: event['text'] ? String(event['text']) : undefined,
            args: event['args'],
          });
        },
      });
      this.history = (result.messages as ChatMessage[]).slice(1);
      const text = String(result.text ?? '');
      this.emit({ type: 'done', text });
      return {
        ok: true,
        text,
        steps: Array.isArray(result.steps) ? result.steps.length : 0,
        usage: result.usage as { prompt_tokens: number; completion_tokens: number } | undefined,
      };
    } catch (err) {
      const aborted =
        (err as { cancelled?: boolean; type?: string } | null)?.cancelled === true ||
        (err as { type?: string } | null)?.type === 'cancelled' ||
        (err instanceof Error && err.name === 'AbortError');
      if (aborted) {
        this.emit({ type: 'cancelled' });
        return { ok: false, error: 'cancelled', steps: 0, text: '' };
      }
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ type: 'error', message });
      return { ok: false, error: message, steps: 0, text: '' };
    } finally {
      this.running = false;
      this.controller = null;
    }
  }

  private buildTask(input: AgentRunInput): string {
    const lines = [input.task.trim()];
    if (input.gameTitle) lines.push(`Game: ${input.gameTitle}`);
    if (input.topicId) lines.push(`Chosen thread: https://cs.rin.ru/forum/viewtopic.php?t=${input.topicId}`);
    lines.push(`Install folder: ${this.settings.installDir}`);
    lines.push(
      'Work until you have either started a download for the real game files or you need the user to open a link in a browser. Report what you found in one short paragraph.',
    );
    return lines.join('\n');
  }
}
