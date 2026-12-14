// Navigation and shared renderer state. Views import this; this imports no view,
// so the screen modules stay free of cycles.
import type { Artwork, DownloadItem, ForumCategory, Settings } from '../shared/types';
import type { Intent } from './ui/input';
import { clear, el } from './ui/dom';
import { ensureFocus, focusFirst, focused } from './ui/focus';

export type ScreenName = 'library' | 'discover' | 'topic' | 'downloads' | 'settings';

export interface ScreenParams {
  forumId?: number;
  topicId?: number;
  query?: string;
  start?: number;
}

export interface Screen {
  title: string;
  render(host: HTMLElement): Promise<void> | void;
  onIntent?(intent: Intent): boolean;
  destroy?(): void;
}

type Factory = (params: ScreenParams) => Screen;

const factories = new Map<ScreenName, Factory>();
const stack: Array<{ name: ScreenName; params: ScreenParams }> = [];
let active: Screen | null = null;
let host: HTMLElement | null = null;
let onTabChange: ((name: ScreenName) => void) | null = null;
let rail: HTMLElement | null = null;

export const state = {
  settings: null as Settings | null,
  categories: [] as ForumCategory[],
  downloads: [] as DownloadItem[],
  art: new Map<string, Artwork | null>(),
  forumUser: null as string | null,
  forumReady: false,
  agentBusy: false,
};

export function registerScreen(name: ScreenName, factory: Factory): void {
  factories.set(name, factory);
}

export function bindHost(node: HTMLElement, tabCallback: (name: ScreenName) => void): void {
  host = node;
  onTabChange = tabCallback;
}

/** The tab rail is chrome, not a screen: a tab switch made from it keeps focus
 *  there, so the highlight lands on the tab the user just chose. */
export function bindRail(node: HTMLElement): void {
  rail = node;
}

function focusScreen(): void {
  if (!host) return;
  const node = focused();
  if (rail && node && rail.contains(node)) return;
  focusFirst(host);
}

export function activeScreen(): Screen | null {
  return active;
}

export async function go(name: ScreenName, params: ScreenParams = {}, options: { replace?: boolean } = {}): Promise<void> {
  const factory = factories.get(name);
  if (!factory || !host) return;
  active?.destroy?.();
  if (options.replace && stack.length) stack.pop();
  if (stack.length === 0 || stack[stack.length - 1]!.name !== name) stack.push({ name, params });
  active = factory(params);
  const screen = active;
  onTabChange?.(name);
  writeHash(name, params);
  clear(host);
  host.scrollTop = 0;
  // Each render paints into its own stage. A screen that awaits RPC before it
  // appends would otherwise land on top of the screen the user already moved
  // to — the Downloads tab ended up with the Library poster wall under it.
  const stage = el('div', { class: 'stage' });
  host.append(stage);
  const pending = screen.render(stage);
  if (pending instanceof Promise) {
    try {
      await pending;
    } catch (error) {
      stage.append(
        el('div', { class: 'list' }, [
          el('div', { class: 'list-row' }, [
            el('div', { class: 'grow' }, [
              el('div', { class: 'name', text: 'That screen failed to load' }),
              el('div', { class: 'hint', text: error instanceof Error ? error.message : String(error) }),
            ]),
          ]),
        ]),
      );
    }
  }
  if (active !== screen) {
    stage.remove();
    return;
  }
  focusScreen();
}

export function back(): boolean {
  if (stack.length <= 1) return false;
  stack.pop();
  const previous = stack[stack.length - 1]!;
  const factory = factories.get(previous.name);
  if (!factory || !host) return false;
  const target = previous;
  void go(target.name, target.params, { replace: true }).then(() => {
    focusScreen();
  });
  return true;
}

export function goTab(name: ScreenName): Promise<void> {
  stack.length = 0;
  return go(name, {});
}

export function historyDepth(): number {
  return stack.length;
}

/** Deep links: #browse, #browse?forumId=29, #topic?topicId=59237 . */
export function initialRoute(): { name: ScreenName; params: ScreenParams } {
  const raw = window.location.hash.replace(/^#/, '');
  const [name, query] = raw.split('?');
  const params: ScreenParams = {};
  if (query) {
    const search = new URLSearchParams(query);
    const forumId = Number(search.get('forumId'));
    const topicId = Number(search.get('topicId'));
    const start = Number(search.get('start'));
    if (Number.isFinite(forumId) && forumId > 0) params.forumId = forumId;
    if (Number.isFinite(topicId) && topicId > 0) params.topicId = topicId;
    if (Number.isFinite(start) && start > 0) params.start = start;
    const q = search.get('q');
    if (q) params.query = q;
  }
  const known: ScreenName[] = ['library', 'discover', 'topic', 'downloads', 'settings'];
  return { name: known.includes(name as ScreenName) ? (name as ScreenName) : 'library', params };
}

function writeHash(name: ScreenName, params: ScreenParams): void {
  const search = new URLSearchParams();
  if (params.forumId) search.set('forumId', String(params.forumId));
  if (params.topicId) search.set('topicId', String(params.topicId));
  if (params.start) search.set('start', String(params.start));
  if (params.query) search.set('q', params.query);
  const suffix = search.toString();
  window.history.replaceState(null, '', `#${name}${suffix ? `?${suffix}` : ''}`);
}

export function toast(message: string, level: 'info' | 'good' | 'error' = 'info'): void {
  const box = document.getElementById('toasts');
  if (!box) return;
  const node = el('div', { class: `toast ${level}`, text: message });
  box.append(node);
  setTimeout(() => node.remove(), level === 'error' ? 8000 : 5200);
  ensureFocus();
}
