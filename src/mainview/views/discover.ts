// Store wall: one endless shelf of poster cards. The forum is the source, not
// the interface — no categories, no topic tables, no page numbers. Scroll loads
// more, the search field swaps the shelf for results, and the chips narrow the
// source feed. Everything is a real button so a gamepad can walk it.
import type { Artwork, Topic, TopicPage } from '../../shared/types';
import { call } from '../rpc';
import { go, state, toast } from '../nav';
import type { Screen, ScreenParams } from '../nav';
import { cleanTitle, el } from '../ui/dom';
import { posterCard, setCardArt } from './cards';
import { openKeyboard } from '../ui/osk';
import { ensureFocus, focusNode } from '../ui/focus';

interface Shelf {
  id: number;
  label: string;
}

// Ordered by what a person wants on a TV first: the forum where release files
// are actually posted, then the main discussion forum, then the platform splits.
// The old default was Releases (f=29), which is almost entirely emulators and
// unlocker tools — six covers in a hundred rows, so the wall looked broken.
const SHELVES: Shelf[] = [
  { id: 22, label: 'Game files' },
  { id: 10, label: 'Main forum' },
  { id: 29, label: 'Tools & emus' },
  { id: 32, label: 'Standalone' },
  { id: 38, label: 'Other platforms' },
];

type SortKey = 'newest' | 'replies' | 'title';

const SORT_LABEL: Record<SortKey, string> = { newest: 'Newest', replies: 'Popular', title: 'A–Z' };

// Drawn, not a font glyph: at ten feet a missing glyph is a blank circle, and
// the icon has to sit inside the search capsule without nudging the baseline.
const MAGNIFIER =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.4"/><path d="M15.4 15.4 21 21"/></svg>';

function keyOf(topic: Topic): string {
  return cleanTitle(topic.title) || topic.title;
}

// Steam's store lookup is a network round trip per unknown title, so it never
// blocks the wall: cards paint from the cache, and covers patch in afterwards.
async function fetchArt(titles: string[]): Promise<void> {
  const wanted = titles.filter((key) => !state.art.has(key));
  if (!wanted.length) return;
  try {
    const found = await Promise.race([
      call('steam.art', { titles: wanted }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('art timeout')), 12_000)),
    ]);
    for (const [title, art] of Object.entries(found)) state.art.set(title, art);
  } catch {
    for (const key of wanted) state.art.set(key, null);
  }
}

function shelfCard(topic: Topic, art: Artwork | null): HTMLElement {
  return posterCard({
    title: topic.title,
    art,
    badge: topic.label ?? undefined,
    important: Boolean(topic.label),
    onActivate: () => void go('topic', { topicId: topic.id, forumId: topic.forumId ?? undefined }),
  });
}

// What the Discover tab remembers while the app runs: the shelf, the search,
// the pages loaded so far and the scroll position. Leaving for another tab or a
// game page keeps it; re-clicking the Discover tab while on it clears it.
interface DiscoverMemory {
  shelfId: number;
  sort: SortKey;
  query: string;
  start: number;
  exhausted: boolean;
  total: number | null;
  topics: Topic[];
  scrollTop: number;
}

let memory: DiscoverMemory | null = null;
// Set when the user re-clicks the Discover tab while already on it: the screen
// being torn down must not write its state back over the deliberate forget.
let skipSave = false;

export function forgetDiscover(): void {
  memory = null;
  skipSave = true;
}

export function discoverScreen(params: ScreenParams): Screen {
  const explicit = params.query !== undefined || params.forumId !== undefined;
  const restore = !explicit && memory ? memory : null;
  let shelfId = params.forumId ?? restore?.shelfId ?? SHELVES[0]!.id;
  let sort: SortKey = restore?.sort ?? 'newest';
  let query = params.query ?? restore?.query ?? '';
  let start = restore?.start ?? 0;
  let loading = false;
  let exhausted = restore?.exhausted ?? false;
  let lastTotal: number | null = restore?.total ?? null;
  const loaded: Topic[] = restore ? [...restore.topics] : [];
  let page: TopicPage | null = null;
  const seen = new Set<number>();
  let host: HTMLElement | null = null;
  let scroller: HTMLElement | null = null;
  let onScroll: (() => void) | null = null;
  let wall: HTMLElement | null = null;
  let status: HTMLElement | null = null;
  let input: HTMLInputElement | null = null;
  let sentinel: HTMLElement | null = null;
  let clearNode: HTMLElement | null = null;
  let observer: IntersectionObserver | null = null;
  let generation = 0;
  const cards = new Map<number, HTMLElement>();

  const sortTopics = (topics: Topic[]): Topic[] => {
    const copy = [...topics];
    if (sort === 'replies') copy.sort((a, b) => (b.replies ?? 0) - (a.replies ?? 0));
    else if (sort === 'title') copy.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
    return copy;
  };

  const paint = (topics: Topic[]): void => {
    if (!wall) return;
    const sorted = sortTopics(topics);
    if (sorted.length) wall.querySelectorAll('.skeleton').forEach((node) => node.remove());
    for (const topic of sorted) {
      if (seen.has(topic.id)) continue;
      seen.add(topic.id);
      const card = shelfCard(topic, state.art.get(keyOf(topic)) ?? null);
      cards.set(topic.id, card);
      wall.append(card);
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

  // Covers arrive after the wall is already on screen; patching beats a stall.
  const patchArt = async (topics: Topic[]): Promise<void> => {
    await fetchArt(topics.map(keyOf));
    for (const topic of topics) {
      const card = cards.get(topic.id);
      const art = state.art.get(keyOf(topic));
      if (card && art) setCardArt(card, art);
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
      const message = error instanceof Error ? error.message : 'Could not reach the forum';
      if (/sign|log ?in/i.test(message)) {
        status?.replaceChildren(el('span', { text: '' }));
        wall.replaceChildren(
          el('div', { class: 'empty' }, [
            el('h2', { text: 'Sign in to see this shelf' }),
            el('p', { text: 'Steam Content Sharing is members-only. Add your forum account in Settings.' }),
            (() => {
              const button = el('button', { class: 'btn', type: 'button', 'data-focus': 'on', text: 'Open Settings' });
              button.addEventListener('click', () => void go('settings', {}));
              return button;
            })(),
          ]),
        );
      } else {
        status?.replaceChildren(el('span', { text: message }));
      }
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
    if (fresh.length) loaded.push(...fresh);
    paint(page.topics);
    void patchArt(page.topics);
    const total = page.total ?? page.pagination?.total ?? null;
    lastTotal = total;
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
      { root: scroller, rootMargin: '800px 0px' },
    );
    observer.observe(sentinel);
  };

  const reset = (next: { query?: string; shelfId?: number } = {}): void => {
    if (next.query !== undefined) query = next.query;
    if (next.shelfId !== undefined) shelfId = next.shelfId;
    start = 0;
    exhausted = false;
    lastTotal = null;
    loaded.length = 0;
    seen.clear();
    observer?.disconnect();
    observer = null;
    if (wall) wall.replaceChildren();
    cards.clear();
    if (sentinel) sentinel.remove();
    skeletons();
    if (wall) {
      watchScroll();
    }
    void load();
  };

  // The Clear button is furniture around an empty field, so it only exists while
  // there is something to clear. Every path that rewrites the field re-syncs it.
  const syncClear = (): void => {
    if (clearNode) clearNode.hidden = !(input?.value.trim() ?? '');
  };

  const submitSearch = (raw: string): void => {
    const next = raw.trim();
    if (!next) {
      if (input) input.value = '';
      syncClear();
      reset({ query: '' });
      return;
    }
    if (input) input.value = next;
    syncClear();
    reset({ query: next });
  };

  return {
    title: 'Discover',
    async render(container) {
      host = container;
      scroller = container.closest<HTMLElement>('[data-scroll-main]') ?? container;
      container.replaceChildren();
      const bar = el('form', { class: 'store-searchbar', role: 'search' });
      const toolbar = el('div', { class: 'store-toolbar' }, [bar]);
      const glyph = el('span', { class: 'search-glyph', 'aria-hidden': 'true', html: MAGNIFIER });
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
        class: 'btn store-clear',
        type: 'button',
        'data-focus': 'on',
        text: 'Clear',
        'aria-label': 'Clear search',
      });
      clearNode = clearButton;
      clearButton.addEventListener('click', () => {
        submitSearch('');
        focusNode(input);
      });
      input.addEventListener('input', syncClear);
      bar.append(glyph, input, clearButton);
      bar.addEventListener('submit', (event) => {
        event.preventDefault();
        submitSearch(input?.value ?? '');
        syncClear();
      });
      syncClear();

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
          syncClear();
          for (const node of chips.querySelectorAll('.chip-btn')) node.classList.remove('active');
          chip.classList.add('active');
          reset({ query: '', shelfId: shelf.id });
        });
        chips.append(chip);
      }
      const sortChip = el('button', {
        class: 'chip-btn',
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
      toolbar.append(sortChip);

      status = el('div', { class: 'store-status' });
      wall = el('div', { class: 'wall', 'data-focus-region': 'wall' });

      const head = el('div', { class: 'store-head' }, [
        el('h1', { class: 'store-title', text: 'Discover' }),
        status,
      ]);
      container.append(head, toolbar, chips, wall);
      watchScroll();
      if (restore) {
        // Coming back to a shelf the user already scrolled: repaint what was
        // loaded and put the scroll back before lighting a card in that row.
        paint(loaded);
        void patchArt(loaded);
        const total = lastTotal ?? loaded.length;
        status?.replaceChildren(
          el('span', {
            text: query
              ? `${lastTotal ?? loaded.length} result${total === 1 ? '' : 's'} for “${query}”`
              : `${loaded.length} title${loaded.length === 1 ? '' : 's'}${lastTotal ? ` of ${lastTotal}` : ''}`,
          }),
        );
        if (exhausted) sentinel?.remove();
        requestAnimationFrame(() => {
          if (!host || !scroller) return;
          scroller.scrollTop = restore.scrollTop;
          const top = host.getBoundingClientRect().top;
          const target = [...cards.values()].find((node) => node.getBoundingClientRect().bottom > top + 80);
          focusNode(target ?? input, { scroll: false });
        });
      } else {
        skeletons();
        await load();
      }
      // The wall paints after an RPC, so focus has to be re-asserted once the
      // shelf is really there — otherwise the screen opens with no stop lit.
      ensureFocus();

      onScroll = (): void => {
        if (!scroller || exhausted || loading) return;
        if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 900) void loadMore();
      };
      scroller.addEventListener('scroll', onScroll);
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
          onCancel: () => focusNode(input),
        });
        return true;
      }
      if (intent.type === 'back' && query) {
        if (input) input.value = '';
        syncClear();
        reset({ query: '' });
        return true;
      }
      return false;
    },
    destroy() {
      if (host && !skipSave) {
        memory = {
          shelfId,
          sort,
          query,
          start,
          exhausted,
          total: lastTotal,
          topics: [...loaded],
          scrollTop: scroller?.scrollTop ?? 0,
        };
      }
      skipSave = false;
      if (scroller && onScroll) scroller.removeEventListener('scroll', onScroll);
      onScroll = null;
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
    onCancel: () => ensureFocus(),
  });
}

export function shelves(): Shelf[] {
  return SHELVES;
}

export function announceEmpty(): void {
  toast('Nothing to show', 'info');
}
