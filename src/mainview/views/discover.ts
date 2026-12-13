// Store wall: one endless shelf of poster cards. The forum is the source, not
// the interface — no categories, no topic tables, no page numbers. Scroll loads
// more, the search field swaps the shelf for results, and the chips narrow the
// source feed. Everything is a real button so a gamepad can walk it.
import type { Artwork, Topic, TopicPage } from '../../shared/types';
import { call } from '../rpc';
import { go, state, toast } from '../nav';
import type { Screen, ScreenParams } from '../nav';
import { cleanTitle, el } from '../ui/dom';
import { posterCard } from './cards';
import { openKeyboard } from '../ui/osk';
import { focusNode, focusables } from '../ui/focus';

interface Shelf {
  id: number;
  label: string;
}

const SHELVES: Shelf[] = [
  { id: 29, label: 'New games' },
  { id: 32, label: 'Standalone' },
  { id: 38, label: 'Other platforms' },
  { id: 22, label: 'Updates' },
  { id: 10, label: 'Discussions' },
];

type SortKey = 'newest' | 'replies' | 'title';

const SORT_LABEL: Record<SortKey, string> = { newest: 'Newest', replies: 'Popular', title: 'A–Z' };

function keyOf(topic: Topic): string {
  return cleanTitle(topic.title) || topic.title;
}

async function artFor(topics: Topic[]): Promise<Map<string, Artwork>> {
  const wanted = topics.map(keyOf).filter((key) => !state.art.has(key));
  if (wanted.length) {
    try {
      const found = await call('steam.art', { titles: wanted });
      for (const [title, art] of Object.entries(found)) state.art.set(title, art);
    } catch {
      for (const key of wanted) state.art.set(key, null);
    }
  }
  const map = new Map<string, Artwork>();
  for (const topic of topics) {
    const art = state.art.get(keyOf(topic));
    if (art) map.set(keyOf(topic), art);
  }
  return map;
}

function shelfCard(topic: Topic, art: Map<string, Artwork>): HTMLElement {
  return posterCard({
    title: topic.title,
    art: art.get(keyOf(topic)) ?? null,
    badge: topic.label ?? undefined,
    important: Boolean(topic.label),
    onActivate: () => void go('topic', { topicId: topic.id, forumId: topic.forumId ?? undefined }),
  });
}

export function discoverScreen(params: ScreenParams): Screen {
  let shelfId = params.forumId ?? SHELVES[0]!.id;
  let sort: SortKey = 'newest';
  let query = params.query ?? '';
  let start = 0;
  let loading = false;
  let exhausted = false;
  let page: TopicPage | null = null;
  const seen = new Set<number>();
  let host: HTMLElement | null = null;
  let wall: HTMLElement | null = null;
  let status: HTMLElement | null = null;
  let input: HTMLInputElement | null = null;
  let sentinel: HTMLElement | null = null;
  let observer: IntersectionObserver | null = null;
  let generation = 0;

  const sortTopics = (topics: Topic[]): Topic[] => {
    const copy = [...topics];
    if (sort === 'replies') copy.sort((a, b) => (b.replies ?? 0) - (a.replies ?? 0));
    else if (sort === 'title') copy.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
    return copy;
  };

  const paint = (topics: Topic[], art: Map<string, Artwork>): void => {
    if (!wall) return;
    for (const topic of sortTopics(topics)) {
      if (seen.has(topic.id)) continue;
      seen.add(topic.id);
      wall.append(shelfCard(topic, art));
    }
    if (!seen.size) {
      wall.append(
        el('div', { class: 'empty' }, [
          el('h2', { text: query ? 'Nothing matched that name' : 'This shelf is quiet' }),
          el('p', { text: query ? 'Try fewer words, or a different spelling.' : 'Try another shelf above.' }),
        ]),
      );
    }
  };

  const skeletons = (): void => {
    if (!wall) return;
    for (let i = 0; i < 12; i += 1) wall.append(el('div', { class: 'skeleton' }));
  };

  const load = async (): Promise<void> => {
    if (loading || exhausted || !wall) return;
    loading = true;
    const mine = ++generation;
    status?.replaceChildren(el('span', { text: 'Loading…' }));
    try {
      page = query
        ? await call('forum.search', { query })
        : await call('forum.topics', { forumId: shelfId, start });
    } catch (error) {
      status?.replaceChildren(el('span', { text: error instanceof Error ? error.message : 'Could not reach the forum' }));
      loading = false;
      return;
    }
    if (mine !== generation || !wall) {
      loading = false;
      return;
    }
    const fresh = page.topics.filter((topic) => !seen.has(topic.id));
    if (!page.topics.length || (query && start === 0 && fresh.length === 0)) exhausted = true;
    if (query) exhausted = true;
    if (!page.topics.length) exhausted = true;
    const art = await artFor(page.topics);
    paint(page.topics, art);
    const total = page.total ?? page.pagination?.total ?? null;
    status?.replaceChildren(
      el('span', {
        text: query
          ? `${total ?? seen.size} result${(total ?? seen.size) === 1 ? '' : 's'} for “${query}”`
          : `${seen.size} title${seen.size === 1 ? '' : 's'}${total ? ` of ${total}` : ''}`,
      }),
    );
    if (exhausted) sentinel?.remove();
    loading = false;
  };

  const loadMore = async (): Promise<void> => {
    if (query || exhausted) return;
    const pageSize = page?.perPage ?? 50;
    start += pageSize;
    await load();
  };

  const watchScroll = (): void => {
    if (!wall) return;
    sentinel = el('div', { class: 'wall-sentinel' });
    wall.after(sentinel);
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { root: host, rootMargin: '800px 0px' },
    );
    observer.observe(sentinel);
  };

  const reset = (next: { query?: string; shelfId?: number } = {}): void => {
    if (next.query !== undefined) query = next.query;
    if (next.shelfId !== undefined) shelfId = next.shelfId;
    start = 0;
    exhausted = false;
    seen.clear();
    observer?.disconnect();
    observer = null;
    if (wall) wall.replaceChildren();
    if (sentinel) sentinel.remove();
    skeletons();
    if (wall) {
      watchScroll();
    }
    void load();
  };

  const submitSearch = (raw: string): void => {
    const next = raw.trim();
    if (!next) {
      if (input) input.value = '';
      reset({ query: '' });
      return;
    }
    reset({ query: next });
  };

  return {
    title: 'Discover',
    async render(container) {
      host = container;
      container.replaceChildren();
      const toolbar = el('form', { class: 'store-toolbar', role: 'search' });
      input = el('input', {
        class: 'store-search',
        type: 'search',
        placeholder: 'Search games…',
        'aria-label': 'Search games',
        autocomplete: 'off',
        'data-focus': 'on',
        value: query,
      });
      const clearButton = el('button', {
        class: 'btn ghost store-clear',
        type: 'button',
        'data-focus': 'on',
        text: 'Clear',
        'aria-label': 'Clear search',
      });
      clearButton.addEventListener('click', () => submitSearch(''));
      toolbar.append(input, clearButton);
      toolbar.addEventListener('submit', (event) => {
        event.preventDefault();
        submitSearch(input?.value ?? '');
      });

      const chips = el('div', { class: 'store-chips' });
      for (const shelf of SHELVES) {
        const chip = el('button', {
          class: `chip-btn${shelf.id === shelfId && !query ? ' active' : ''}`,
          type: 'button',
          'data-focus': 'on',
          text: shelf.label,
        });
        chip.addEventListener('click', () => {
          if (input) input.value = '';
          for (const node of chips.querySelectorAll('.chip-btn')) node.classList.remove('active');
          chip.classList.add('active');
          reset({ query: '', shelfId: shelf.id });
        });
        chips.append(chip);
      }
      const sortChip = el('button', {
        class: 'chip-btn sort',
        type: 'button',
        'data-focus': 'on',
        text: `Sort: ${SORT_LABEL[sort]}`,
      });
      sortChip.addEventListener('click', () => {
        sort = sort === 'newest' ? 'replies' : sort === 'replies' ? 'title' : 'newest';
        sortChip.textContent = `Sort: ${SORT_LABEL[sort]}`;
        // A re-sort spans pages already fetched, whose topic rows are no longer in
        // scope as data, so the wall rebuilds from the first page instead.
        reset({});
      });
      chips.append(sortChip);

      status = el('div', { class: 'store-status' });
      wall = el('div', { class: 'wall', 'data-focus-region': 'wall' });

      const head = el('div', { class: 'store-head' }, [
        el('h1', { class: 'store-title', text: 'Discover' }),
        status,
      ]);
      container.append(head, toolbar, chips, wall);
      skeletons();
      watchScroll();
      await load();

      container.addEventListener('scroll', () => {
        if (!host || exhausted || loading) return;
        if (host.scrollTop + host.clientHeight > host.scrollHeight - 900) void loadMore();
      });
    },
    onIntent(intent) {
      if (intent.type === 'search') {
        openKeyboard({
          title: 'Search games',
          value: query,
          onSubmit: (next) => {
            if (input) input.value = next;
            submitSearch(next);
          },
          onCancel: () => focusNode(focusables()[0] ?? null),
        });
        return true;
      }
      if (intent.type === 'back' && query) {
        if (input) input.value = '';
        reset({ query: '' });
        return true;
      }
      return false;
    },
    destroy() {
      observer?.disconnect();
      observer = null;
    },
  };
}

export function openSearch(prefill = ''): void {
  openKeyboard({
    title: 'Search games',
    value: prefill,
    onSubmit: (query) => {
      void go('discover', { query });
    },
    onCancel: () => focusNode(focusables()[0] ?? null),
  });
}

export function shelves(): Shelf[] {
  return SHELVES;
}

export function announceEmpty(): void {
  toast('Nothing to show', 'info');
}
