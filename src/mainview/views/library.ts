// Installed games found under the install directory. Launching hands the exe to
// the OS, which is what a non-Steam shortcut would do anyway.
import type { InstalledGame } from '../../shared/types';
import { call } from '../rpc';
import { toast } from '../nav';
import type { Screen } from '../nav';
import { el, formatBytes } from '../ui/dom';

export function libraryScreen(): Screen {
  let host: HTMLElement | null = null;

  const render = async (incoming: HTMLElement | null): Promise<void> => {
    if (incoming) host = incoming;
    if (!host) return;
    host.replaceChildren();
    host.append(
      el('div', { class: 'block-head' }, [
        el('h1', { text: 'Library' }),
        el('span', { class: 'muted small', text: 'Scanned from your install folder' }),
      ]),
    );

    let games: InstalledGame[] = [];
    try {
      games = (await call('library.list', undefined)).games;
    } catch (error) {
      host.append(el('div', { class: 'muted', text: error instanceof Error ? error.message : 'Scan failed' }));
      return;
    }
    if (!games.length) {
      host.append(
        el('div', { class: 'muted', text: 'No games yet. Ask the agent for a download, then point Settings at the folder.' }),
      );
      return;
    }
    const list = el('div', { class: 'list', 'data-scroll-main': 'true' });
    for (const game of games) {
      const playBtn = el('button', { class: 'btn primary', type: 'button', 'data-focus': 'on', text: 'Play' });
      const steamBtn = el('button', { class: 'btn', type: 'button', 'data-focus': 'on', text: 'To Steam' });
      const row = el('div', { class: 'list-row' }, [
        el('div', { class: 'grow' }, [
          el('div', { class: 'name', text: game.name }),
          el('div', { class: 'hint', text: `${formatBytes(game.sizeBytes)} · ${game.modified?.slice(0, 10) ?? ''}` }),
        ]),
        el('div', { class: 'actions' }, [playBtn, steamBtn]),
      ]);
      playBtn.addEventListener('click', async () => {
        const result = await call('library.launch', { path: game.path });
        if (!result.ok) toast(result.error ?? 'Could not launch', 'error');
        else toast(`Launching ${game.name}`, 'good');
      });
      steamBtn.addEventListener('click', async () => {
        steamBtn.textContent = 'Adding…';
        try {
          const result = await call('steam.add', { path: game.path, name: game.name });
          steamBtn.textContent = result.ok ? 'In Steam' : 'To Steam';
          toast(result.ok ? `${game.name} added to Steam — restart Steam to see it` : `Steam: ${result.error ?? 'failed'}`, result.ok ? 'good' : 'error');
        } catch (error) {
          steamBtn.textContent = 'To Steam';
          toast(error instanceof Error ? error.message : 'Steam failed', 'error');
        }
      });
      list.append(row);
    }
    host.append(list);
  };

  return { title: 'Library', render };
}
