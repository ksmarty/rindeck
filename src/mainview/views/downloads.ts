// Download queue. Rows update in place from push events, so a 4 GB download
// never re-renders the screen under the user's focus.
import type { DownloadItem } from '../../shared/types';
import { call, onDownloadEvent } from '../rpc';
import { state, toast } from '../nav';
import type { Screen } from '../nav';
import { el, formatBytes, formatEta, formatSpeed } from '../ui/dom';
import { focusables, ensureFocus } from '../ui/focus';

type Row = {
  root: HTMLElement;
  bar: HTMLElement;
  meta: HTMLElement;
  buttons: HTMLElement;
  thumb: HTMLElement;
};

const rows = new Map<string, Row>();

export function downloadsScreen(): Screen {
  let host: HTMLElement | null = null;
  let unsubscribe: (() => void) | null = null;

  const render = async (incoming: HTMLElement | null): Promise<void> => {
    if (incoming) host = incoming;
    if (!host) return;
    host.replaceChildren();
    host.append(
      el('div', { class: 'block-head' }, [
        el('h1', { text: 'Downloads' }),
        el('span', { class: 'muted small', text: 'Right where you left them — the queue survives a restart.' }),
      ]),
    );
    const list = el('div', { class: 'list', 'data-scroll-main': 'true' });
    host.append(list);

    try {
      state.downloads = await call('downloads.list', undefined);
    } catch (error) {
      list.append(el('div', { class: 'muted', text: error instanceof Error ? error.message : 'Queue unavailable' }));
      return;
    }
    if (!state.downloads.length) {
      list.append(el('div', { class: 'muted', text: 'Nothing queued yet. Open a game and ask the agent.' }));
    }
    for (const item of state.downloads) list.append(row(list, item));
    ensureFocus();
    void paintThumbs();

    unsubscribe ??= onDownloadEvent((item) => {
      const index = state.downloads.findIndex((entry) => entry.id === item.id);
      if (index >= 0) state.downloads[index] = item;
      else state.downloads.push(item);
      const existing = rows.get(item.id);
      if (existing) updateRow(existing, item);
      else if (host) {
        const list2 = host.querySelector('.list');
        if (list2) list2.append(row(list2, item));
      }
    });
  };

  // One batched store lookup for the whole queue: a per-row call would send the
  // same request once per download and stall the screen on a five-item queue.
  const paintThumbs = async (): Promise<void> => {
    const titles = state.downloads.map((entry) => (entry.title || entry.filename || '').trim()).filter(Boolean);
    if (!titles.length) return;
    try {
      const art = await call('steam.art', { titles });
      for (const item of state.downloads) {
        const handle = rows.get(item.id);
        const cover = art?.[item.title || item.filename];
        if (handle && cover?.cover) handle.thumb.style.setProperty('--cover', `url("${cover.cover}")`);
      }
    } catch {
      // Artwork is decoration; a failed lookup leaves the fallback glyph.
    }
  };

  const row = (_parent: Element, item: DownloadItem): HTMLElement => {
    const bar = el('div', { class: 'bar' }, [el('i', { style: 'width:0%' })]);
    const meta = el('div', { class: 'hint' });
    const buttons = el('div', { class: 'actions' });
    const thumb = el('div', { class: 'thumb' });
    const root = el('div', { class: 'download-row', 'data-focus': 'on', tabindex: '0' }, [
      thumb,
      el('div', { class: 'grow' }, [el('div', { class: 'name', text: item.title || item.filename }), meta]),
      buttons,
      bar,
    ]);
    const handle = { root, bar, meta, buttons, thumb };
    rows.set(item.id, handle);
    updateRow(handle, item);
    root.addEventListener('click', () => {
      if (item.status === 'downloading') void act(item.id, 'pause');
      else if (item.status === 'paused' || item.status === 'error') void act(item.id, 'resume');
      else void call('downloads.openFolder', { id: item.id });
    });
    return root;
  };

  const updateRow = (handle: Row, item: DownloadItem): void => {
    const fill = handle.bar.firstElementChild as HTMLElement | null;
    const pct = item.total ? Math.min(100, (item.received / item.total) * 100) : 0;
    if (fill) fill.style.width = `${pct.toFixed(1)}%`;
    handle.bar.classList.toggle('indeterminate', !item.total && item.status === 'downloading');
    const parts = [
      statusLabel(item.status),
      `${formatBytes(item.received)}${item.total ? ` / ${formatBytes(item.total)}` : ''}`,
      formatSpeed(item.speed),
      formatEta(item.etaSeconds),
      item.error ? `· ${item.error}` : '',
    ].filter(Boolean);
    handle.meta.textContent = parts.join(' · ');
    handle.root.dataset['status'] = item.status;

    handle.buttons.replaceChildren();
    const addButton = (label: string, action: 'pause' | 'resume' | 'cancel' | 'remove' | 'folder'): void => {
      const button = el('button', { class: 'btn', type: 'button', 'data-focus': 'on', text: label });
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (action === 'folder') void call('downloads.openFolder', { id: item.id });
        else void act(item.id, action);
      });
      handle.buttons.append(button);
    };
    if (item.status === 'downloading' || item.status === 'queued') addButton('Pause', 'pause');
    if (item.status === 'paused' || item.status === 'error') addButton('Resume', 'resume');
    if (item.status === 'downloading' || item.status === 'queued' || item.status === 'paused') addButton('Cancel', 'cancel');
    addButton('Folder', 'folder');
    if (item.status === 'done' || item.status === 'cancelled') addButton('Remove', 'remove');
  };

  const act = async (id: string, action: 'pause' | 'resume' | 'cancel' | 'remove'): Promise<void> => {
    try {
      const result = await call('downloads.action', { id, action });
      if (!result.ok) toast('That action did not stick', 'error');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Action failed', 'error');
    }
  };

  return {
    title: 'Downloads',
    render,
    onIntent(intent) {
      if (intent.type === 'action') {
        const node = focusables().find((entry) => entry.classList.contains('download-row'));
        if (node) node.click();
        return true;
      }
      return false;
    },
    destroy() {
      unsubscribe?.();
      unsubscribe = null;
      rows.clear();
      // No focus call here: the onward screen owns where focus lands, and the
      // old global fallback handed it to the first tab in the document.
    },
  };
}

function statusLabel(status: DownloadItem['status']): string {
  switch (status) {
    case 'downloading':
      return 'downloading';
    case 'queued':
      return 'queued';
    case 'paused':
      return 'paused';
    case 'done':
      return 'done';
    case 'error':
      return 'failed';
    default:
      return 'cancelled';
  }
}
