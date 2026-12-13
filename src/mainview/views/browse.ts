// Forum browsing: categories → forums → topic grid, plus the search results
// grid. Both grids share the card renderer and the same pagination controls.
import type { Artwork, ForumRef, Topic, TopicPage } from '../../shared/types';
import { call } from '../rpc';
import { go, state, toast } from '../nav';
import type { Screen, ScreenParams } from '../nav';
import { cleanTitle, el, formatBytes } from '../ui/dom';
import { focusables, focusNode, focusSelector } from '../ui/focus';
import { openKeyboard } from '../ui/osk';
import { posterCard, skeletonRow } from './cards';

const FORUM_TABS: Array<{ id: number; label: string }> = [
  { id: 29, label: 'Releases' },
  { id: 32, label: 'Standalones' },
  { id: 38, label: 'Other Platforms' },
  { id: 22, label: 'Steam Content' },
  { id: 10, label: 'Main Forum' },
];

type SortKey = 'date' | 'replies' | 'views' | 'title';

/** Artwork lookup for a page of topics, cached by cleaned title. */
async function loadArt(titles: string[]): Promise<Map<string, Artwork>> {
  const wanted = titles.filter((title) => !state.art.has(title));
  if (wanted.length) {
    try {
      const result = await call('steam.art', { titles: wanted });
      for (const [title, art] of Object.entries(result)) state.art.set(title, art);
    } catch {
      for (const title of wanted) state.art.set(title, null);
    }
  }
  const map = new Map<string, Artwork>();
  for (const title of titles) {
    const art = state.art.get(title);
    if (art) map.set(title, art);
  }
  return map;
}

function topicCard(topic: Topic, art: Map<string, Artwork>, onAlt: () => void): HTMLElement {
  const art2 = art.get(cleanTitle(topic.title)) ?? art.get(topic.title) ?? null;
  return posterCard({
    title: topic.title,
    sub: `${topic.replies ?? 0} replies · ${topic.views ?? 0} views`,
    badge: topic.label ?? undefined,
    important: Boolean(topic.label),
    art: art2,
    onActivate: () => go('topic', { topicId: topic.id, forumId: topic.forumId ?? undefined }),
    onAlt,
  });
}

export function browseScreen(params: ScreenParams): Screen {
  let sort: SortKey = 'date';
  let forumId = params.forumId ?? 0;
  let start = params.start ?? 0;
  let page: TopicPage | null = null;
  let host: HTMLElement | null = null;

  const goForum = (id: number): void => {
    forumId = id;
    start = 0;
    void render(null);
  };

  const render = async (incoming: HTMLElement | null): Promise<void> => {
    if (incoming) host = incoming;
    if (!host) return;
    host.replaceChildren();

    if (!forumId) {
      await renderForums(host);
      return;
    }

    const heading = el('h1', { text: 'Loading…' });
    const meta = el('span', { class: 'muted small', text: '' });
    const head = el('div', { class: 'block-head' }, [heading, meta]);
    host.append(head);

    const tabs = el('div', { class: 'actions' });
    for (const tab of FORUM_TABS) {
      const button = el('button', {
        class: `btn${tab.id === forumId ? ' primary' : ''}`,
        type: 'button',
        'data-focus': 'on',
        text: tab.label,
      });
      button.addEventListener('click', () => goForum(tab.id));
      tabs.append(button);
    }
    const searchButton = el('button', { class: 'btn', type: 'button', 'data-focus': 'on', text: 'Search… (Y)' });
    searchButton.addEventListener('click', () => openSearch());
    tabs.append(searchButton);
    const sortChip = el('button', {
      class: 'btn',
      type: 'button',
      'data-focus': 'on',
      text: `Sort: ${sort === 'date' ? 'newest' : sort === 'replies' ? 'most replies' : sort === 'views' ? 'most viewed' : 'A–Z'}`,
    });
    sortChip.addEventListener('click', () => {
      sort = sort === 'date' ? 'replies' : sort === 'replies' ? 'views' : sort === 'views' ? 'title' : 'date';
      sortChip.textContent = `Sort: ${sort === 'date' ? 'newest' : sort === 'replies' ? 'most replies' : sort === 'views' ? 'most viewed' : 'A–Z'}`;
      void paintGrid();
    });
    tabs.append(sortChip);
    host.append(tabs);

    const grid = el('div', { class: 'grid', 'data-focus-region': 'topics' });
    host.append(grid);
    const footer = el('div', { class: 'actions' });
    host.append(footer);

    const paintGrid = async (): Promise<void> => {
      grid.replaceChildren(...Array.from({ length: 6 }, () => el('div', { class: 'skeleton' })));
      try {
        page = await call('forum.topics', { forumId, start });
      } catch (error) {
        grid.replaceChildren();
        toast(error instanceof Error ? error.message : 'Could not load topics', 'error');
        return;
      }
      const topics = sorted(page.topics);
      const art = await loadArt(topics.map((topic) => topic.title));
      grid.replaceChildren();
      for (const topic of topics) {
        grid.append(topicCard(topic, art, () => askAgentForTopic(topic)));
      }
      if (!topics.length) grid.append(el('div', { class: 'muted', text: 'No topics on this page.' }));
      heading.textContent = page.forumName ? cleanTitle(page.forumName) : `Forum ${forumId}`;
      meta.textContent = page.pagination ? `page ${page.pagination.current} of ${page.pagination.total}` : `${page.total ?? topics.length} topics`;
      paintFooter();
    };

    const sorted = (topics: Topic[]): Topic[] => {
      const copy = [...topics];
      if (sort === 'replies') copy.sort((a, b) => (b.replies ?? 0) - (a.replies ?? 0));
      else if (sort === 'views') copy.sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
      else if (sort === 'title') copy.sort((a, b) => cleanTitle(a.title).localeCompare(cleanTitle(b.title)));
      return copy;
    };

    const paintFooter = (): void => {
      footer.replaceChildren();
      if (!page) return;
      const pageSize = page.perPage ?? 50;
      const prev = el('button', { class: 'btn', type: 'button', 'data-focus': 'on', text: '◀ Previous page' });
      const next = el('button', { class: 'btn', type: 'button', 'data-focus': 'on', text: 'Next page ▶' });
      if (start <= 0 || (page.pagination?.current ?? 1) <= 1) prev.setAttribute('disabled', '');
      prev.addEventListener('click', () => {
        start = Math.max(0, start - pageSize);
        void render(null);
      });
      next.addEventListener('click', () => {
        start += pageSize;
        void render(null);
      });
      footer.append(
        prev,
        el('span', { class: 'muted small', text: `Page ${page.pagination?.current || 1} of ${page.pagination?.total || 1}` }),
        next,
      );
    };

    await paintGrid();
  };

  const askAgentForTopic = (topic: Topic): void => {
    void go('topic', { topicId: topic.id, forumId: topic.forumId ?? undefined });
  };

  return {
    title: 'Browse',
    render,
    onIntent(intent) {
      if (intent.type === 'search') {
        openSearch();
        return true;
      }
      if (intent.type === 'action') {
        const node = document.querySelector<HTMLElement>('.card[data-focused]');
        if (node) {
          const label = node.querySelector('.label')?.textContent ?? '';
          toast(`Selected: ${label}`);
        }
        return true;
      }
      if (intent.type === 'back' && forumId) {
        forumId = 0;
        start = 0;
        page = null;
        void render(null);
        return true;
      }
      return false;
    },
  };
}

async function renderForums(host: HTMLElement): Promise<void> {
  host.append(
    el('div', { class: 'block-head' }, [
      el('h1', { text: 'Browse the forum' }),
      el('span', { class: 'muted small', text: 'cs.rin.ru' }),
    ]),
  );
  // The fast lanes are local, so they render even when the forum listing fails.
  const quick = el('section', { class: 'block' }, [el('div', { class: 'block-head' }, [el('h2', { text: 'Quick jump' })])]);
  const quickRow = el('div', { class: 'actions' });
  for (const tab of FORUM_TABS) {
    const button = el('button', { class: 'btn primary', type: 'button', 'data-focus': 'on', text: tab.label });
    button.addEventListener('click', () => go('browse', { forumId: tab.id }));
    quickRow.append(button);
  }
  const search = el('button', { class: 'btn', type: 'button', 'data-focus': 'on', text: 'Search… (Y)' });
  search.addEventListener('click', () => openSearch());
  quickRow.append(search);
  quick.append(quickRow);
  host.append(quick);

  if (!state.categories.length) {
    try {
      const { categories } = await call('forum.forums', undefined);
      state.categories = categories;
    } catch (error) {
      host.append(el('div', { class: 'muted', text: error instanceof Error ? error.message : 'Forum unreachable' }));
      return;
    }
  }
  for (const category of state.categories) {
    const block = el('section', { class: 'block' }, [el('div', { class: 'block-head' }, [el('h2', { text: category.name })])]);
    const list = el('div', { class: 'list' });
    for (const forum of flatten(category.forums)) {
      const row = el('button', { class: 'list-row', type: 'button', 'data-focus': 'on' }, [
        el('div', { class: 'grow' }, [
          el('div', { class: 'name', text: `${'· '.repeat(forum.depth ?? 0)}${forum.name}` }),
          el('div', { class: 'hint', text: `${forum.topics ?? 0} topics · ${forum.posts ?? 0} posts` }),
        ]),
        el('span', { class: 'chip', text: `f=${forum.id}` }),
      ]);
      row.addEventListener('click', () => go('browse', { forumId: forum.id }));
      list.append(row);
    }
    block.append(list);
    host.append(block);
  }
}

function flatten(forums: ForumRef[], depth = 0): Array<ForumRef & { depth: number }> {
  const out: Array<ForumRef & { depth: number }> = [];
  for (const forum of forums) {
    out.push({ ...forum, depth });
    if (forum.subforums?.length) out.push(...flatten(forum.subforums, depth + 1));
  }
  return out;
}

export function openSearch(prefill = ''): void {
  openKeyboard({
    title: 'Search games',
    value: prefill,
    onSubmit: (query) => {
      void go('search', { query });
    },
    onCancel: () => focusSelector('.tab[data-focus]') ?? focusNode(focusables()[0] ?? null),
  });
}

export function searchScreen(params: ScreenParams): Screen {
  let page: TopicPage | null = null;
  let query = params.query ?? '';
  let host: HTMLElement | null = null;

  const render = async (incoming: HTMLElement | null): Promise<void> => {
    if (incoming) host = incoming;
    if (!host) return;
    host.replaceChildren();
    const head = el('div', { class: 'block-head' }, [
      el('h1', { text: query ? `Results for “${query}”` : 'Search' }),
      el('span', { class: 'muted small', text: page ? `${page.total ?? page.topics.length} matches` : '' }),
    ]);
    const again = el('button', { class: 'btn', type: 'button', 'data-focus': 'on', text: 'Search again…' });
    again.addEventListener('click', () => openSearch(query));
    head.append(again);
    host.append(head);

    const grid = el('div', { class: 'grid' });
    host.append(grid);
    grid.append(skeletonRow(1).firstElementChild ?? el('div', { class: 'skeleton' }));

    if (!query) {
      grid.replaceChildren(el('div', { class: 'muted', text: 'Press Y or pick Search to type a game name.' }));
      return;
    }
    try {
      page = await call('forum.search', { query });
    } catch (error) {
      grid.replaceChildren(el('div', { class: 'muted', text: error instanceof Error ? error.message : 'Search failed' }));
      return;
    }
    const topics = page.topics;
    const art = await loadArt(topics.map((topic) => topic.title));
    grid.replaceChildren();
    for (const topic of topics) grid.append(topicCard(topic, art, () => go('topic', { topicId: topic.id, forumId: topic.forumId ?? undefined })));
    if (!topics.length) grid.append(el('div', { class: 'muted', text: 'Nothing matched. Try fewer words.' }));
  };

  return {
    title: 'Search',
    render,
    onIntent(intent) {
      if (intent.type === 'search') {
        openSearch(query);
        return true;
      }
      if (intent.type === 'key' && intent.key.length === 1) {
        openSearch(query + intent.key);
        return true;
      }
      return false;
    },
  };
}

export function forumTabs(): Array<{ id: number; label: string }> {
  return FORUM_TABS;
}

export function sizeLabel(bytes: number | null | undefined): string {
  return formatBytes(bytes);
}
