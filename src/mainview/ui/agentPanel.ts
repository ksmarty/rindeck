// Live view of what the agent is doing. It is deliberately chatty: on a TV the
// user has no console, so every tool call and note is visible in the corner.
import type { AgentEvent, AgentResult } from '../../shared/types';
import { el } from './dom';
import { call, onAgentEvent } from '../rpc';
import { toast } from '../nav';

let panel: HTMLElement | null = null;
let log: HTMLElement | null = null;
let unsubscribe: (() => void) | null = null;
let running = false;
let runningTopicId: number | null = null;

function announce(): void {
  window.dispatchEvent(new CustomEvent('rindeck:agent', { detail: { running, topicId: runningTopicId } }));
}

function ensurePanel(title: string): void {
  if (panel) {
    panel.querySelector('.agent-title')!.textContent = title;
    return;
  }
  log = el('div', { class: 'agent-log' });
  const cancel = el('button', { class: 'btn danger', type: 'button', 'data-focus': 'on', text: 'Stop' });
  cancel.addEventListener('click', () => {
    void call('agent.cancel', undefined).then(() => push({ type: 'log', message: 'Cancelling…' }));
  });
  const close = el('button', { class: 'btn', type: 'button', 'data-focus': 'on', text: 'Hide' });
  close.addEventListener('click', () => panel?.remove());
  panel = el('div', { class: 'agent-panel' }, [
    el('header', {}, [el('span', { class: 'agent-title', text: title }), el('span', { class: 'spacer' }), close, cancel]),
    log,
  ]);
  document.body.append(panel);
}

function push(event: AgentEvent): void {
  if (!log) return;
  const kind = event.type === 'error' ? 'error' : event.type === 'done' ? 'done' : event.type === 'tool' ? 'tool' : 'note';
  const text = describe(event);
  if (!text) return;
  log.append(el('div', { class: `line ${kind}`, text }));
  log.scrollTop = log.scrollHeight;
  while (log.childElementCount > 120) log.firstElementChild?.remove();
}

function describe(event: AgentEvent): string {
  switch (event.type) {
    case 'thinking':
      return event.text ? `… ${event.text.slice(0, 220)}` : '';
    case 'note':
      return event.message ?? '';
    case 'tool':
      return `→ ${event.name}${event.args ? ` ${preview(event.args as Record<string, unknown>)}` : ''}`;
    case 'toolResult':
      return event.text ? `← ${event.text.slice(0, 240)}` : '';
    case 'answer':
      return event.text ?? '';
    case 'done':
      return `✔ ${event.text ?? 'Done'}`;
    case 'error':
      return `✖ ${event.message ?? 'Failed'}`;
    case 'cancelled':
      return '■ Cancelled';
    default:
      return event.message ?? '';
  }
}

function preview(args: Record<string, unknown>): string {
  const entries = Object.entries(args).slice(0, 3);
  return entries
    .map(([key, value]) => `${key}=${typeof value === 'string' ? value.slice(0, 60) : JSON.stringify(value)?.slice(0, 40)}`)
    .join(' ');
}

export async function runAgent(
  task: string,
  context: Record<string, unknown>,
  options: { title?: string } = {},
): Promise<AgentResult> {
  if (running) {
    toast('The agent is already working on something', 'error');
    return { ok: false, text: '', steps: 0, error: 'busy' };
  }
  running = true;
  const topicId = context['topicId'];
  runningTopicId = typeof topicId === 'number' ? topicId : null;
  announce();
  ensurePanel(options.title ?? 'Download agent');
  push({ type: 'log', message: task });
  unsubscribe ??= onAgentEvent(push);
  try {
    const result = await call('agent.run', { task, context });
    if (result.error === 'cancelled') {
      // The cancelled line already arrived over the event stream; a second
      // error toast for a stop the user asked for would read as a failure.
      return result;
    }
    push({ type: result.ok ? 'done' : 'error', text: result.text, message: result.error ?? result.text });
    if (!result.ok) toast(result.error ?? 'Agent failed', 'error');
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    push({ type: 'error', message });
    toast(message, 'error');
    return { ok: false, text: '', steps: 0, error: message };
  } finally {
    running = false;
    runningTopicId = null;
    announce();
  }
}

export function agentIsRunning(): boolean {
  return running;
}

/** Topic id of the game the agent is working on, if any. */
export function agentTopic(): number | null {
  return runningTopicId;
}

export function closeAgentPanel(): void {
  panel?.remove();
  panel = null;
  log = null;
}
