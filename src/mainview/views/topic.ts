// A single forum thread: artwork, the actions that matter on a TV, and the
// posts with their links pulled out as buttons.
import type { Artwork, Post, PostLink, TopicDetail } from '../../shared/types';
import { call } from '../rpc';
import { back, go, state, toast } from '../nav';
import type { Screen, ScreenParams } from '../nav';
import { cleanTitle, el } from '../ui/dom';
import { focused, focusNode } from '../ui/focus';
import { agentIsRunning, runAgent } from '../ui/agentPanel';

export function topicScreen(params: ScreenParams): Screen {
  let host: HTMLElement | null = null;
  let detail: TopicDetail | null = null;
  let downloadButtons: HTMLButtonElement[] = [];
  let focusFallback: HTMLButtonElement | null = null;
  const topicId = params.topicId ?? 0;

  // While the agent is working on a download, the buttons that would start a
  // second one are disabled — a second press used to only produce a toast.
  // data-focus is parked as "off" rather than removed so it can come back.
  const syncDownloadLock = (): void => {
    const busy = agentIsRunning();
    for (const button of downloadButtons) {
      button.disabled = busy;
      button.setAttribute('data-focus', busy ? 'off' : 'on');
    }
    if (busy) {
      const active = focused();
      if (active && downloadButtons.includes(active as HTMLButtonElement) && focusFallback) {
        focusNode(focusFallback);
      }
    }
  };
  const onAgent = (): void => syncDownloadLock();

  const render = async (incoming: HTMLElement | null): Promise<void> => {
    if (incoming) host = incoming;
    if (!host) return;
    host.replaceChildren(el('div', { class: 'muted', text: 'Loading thread…' }));
    try {
      detail = await call('forum.topic', { topicId, forumId: params.forumId ?? null });
    } catch (error) {
      host.replaceChildren(el('div', { class: 'muted', text: error instanceof Error ? error.message : 'Thread failed to load' }));
      return;
    }
    host.replaceChildren();
    paint(host, detail);
  };

  const paint = (target: HTMLElement, topic: TopicDetail): void => {
    downloadButtons = [];
    window.removeEventListener('rindeck:agent', onAgent);
    window.addEventListener('rindeck:agent', onAgent);
    const art: Artwork | null = topic.art ?? state.art.get(cleanTitle(topic.title)) ?? null;
    const poster = el('div', { class: 'poster' });
    if (art?.cover) {
      const img = el('img', { src: art.cover, alt: '', loading: 'lazy' });
      img.addEventListener('error', () => img.remove());
      poster.append(img);
    }
    const findButton = actionButton('Find downloads', 'primary', () => askAgent(topic));
    downloadButtons.push(findButton);
    const browserButton = actionButton('Open in browser', '', () => {
      void call('system.openExternal', { url: topic.url });
    });
    focusFallback = browserButton;
    // The rail is what the eye lands on from across the room: the cover, the game
    // in 36 pt, and the three things a remote reaches for. It holds still while
    // the posts scroll beside it, so a thread never scrolls its own title away.
    const rail = el('div', { class: 'thread-rail' }, [
      poster,
      el('div', { class: 'rail-meta', text: `${topic.posts.length} posts · ${topic.label || 'thread'}` }),
      el('div', { class: 'rail-actions' }, [findButton, browserButton]),
    ]);

    const posts = el('div', { class: 'posts' });
    for (const post of topic.posts) posts.append(postBlock(post));
    // The thread title belongs at the top-left of the screen, the way every
    // media app puts it: the rail beside it can then be pure artwork and
    // actions, and the posts start where the reading starts.
    const head = el('div', { class: 'block-head' }, [
      el('h1', { text: cleanTitle(topic.title) }),
      el('span', { class: 'muted small', text: `#${topic.id} · cs.rin.ru` }),
    ]);
    target.append(head, el('div', { class: 'thread' }, [rail, posts]));
    syncDownloadLock();
  };

  const actionButton = (label: string, cls: string, onClick: () => void): HTMLButtonElement => {
    const button = el('button', { class: `btn ${cls}`.trim(), type: 'button', 'data-focus': 'on', text: label });
    button.addEventListener('click', onClick);
    return button;
  };

  const postBlock = (post: Post): HTMLElement => {
    const visible = collectLinks(post).slice(0, 12);
    const links = el('div', { class: 'links' });
    for (const link of visible) links.append(linkPill(link));
    const body = el('div', { class: 'body', text: post.text.slice(0, 2600) });
    const block = el('div', { class: 'post' }, [
      el('div', { class: 'meta' }, [
        el('strong', { text: post.author || 'unknown' }),
        el('span', { text: post.posted }),
        post.id ? el('span', { class: 'chip', text: `#${post.id}` }) : null,
      ]),
      body,
      links,
    ]);
    block.addEventListener('click', () => {
      block.classList.toggle('expanded');
      body.classList.toggle('open');
    });
    return block;
  };

  const linkPill = (link: PostLink): HTMLElement => {
    const label = linkLabel(link);
    const pill = el('button', {
      class: 'link-pill',
      type: 'button',
      'data-focus': 'on',
      'data-kind': link.kind,
      title: link.url,
      text: label,
    });
    pill.addEventListener('click', () => {
      if (link.kind === 'download') {
        void call('downloads.add', { url: link.url, title: detail?.title ?? 'download' }).then((result) => {
          toast(result.ok ? 'Queued download' : result.error ?? 'Could not queue', result.ok ? 'good' : 'error');
        });
        return;
      }
      void call('system.openExternal', { url: link.url });
    });
    if (link.kind === 'download') downloadButtons.push(pill);
    return pill;
  };

  const askAgent = (topic: TopicDetail): void => {
    void runAgent(
      `Find a downloadable source for the game in the thread below and start the download. ` +
        `Use search_forum_for_game_files and resolve_source before start_download. ` +
        `Game: ${cleanTitle(topic.title)} (thread ${topic.id}).`,
      { topicId: topic.id, forumId: topic.forumId, title: topic.title },
      { title: `Agent · ${cleanTitle(topic.title)}` },
    ).then((result) => {
      if (result.ok) toast('Agent finished — check Downloads', 'good');
    });
  };

  return {
    title: 'Thread',
    render,
    destroy() {
      window.removeEventListener('rindeck:agent', onAgent);
    },
    onIntent(intent) {
      if (intent.type === 'action') {
        if (!detail) return true;
        askAgent(detail);
        return true;
      }
      if (intent.type === 'back') {
        if (!back()) void go('discover', {});
        return true;
      }
      return false;
    },
  };
}

function collectLinks(post: Post): PostLink[] {
  const seen = new Set<string>();
  const out: PostLink[] = [];
  for (const link of post.links) {
    if (!link.url || seen.has(link.url)) continue;
    seen.add(link.url);
    out.push(link);
  }
  // Downloads first: on a TV the user pressed "open thread" for a reason.
  const rank = (link: PostLink): number => (link.kind === 'download' ? 0 : link.kind === 'paste' ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b));
}

// No emoji here: the pill is already colour-coded per kind by `data-kind`, and
// a glyph the viewer's font lacks renders as a tofu box on exactly the machines
// a TV box is likely to be.
function linkLabel(link: PostLink): string {
  if (link.kind === 'download') return link.text || 'attachment';
  if (link.kind === 'paste') return `paste ${shortUrl(link.url)}`;
  try {
    return `${new URL(link.url).hostname.replace(/^www\./, '')}${new URL(link.url).pathname === '/' ? '' : '…'}`;
  } catch {
    return link.url.slice(0, 40);
  }
}

function shortUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 24);
  }
}
