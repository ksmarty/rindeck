// Installed games under the install directory, on the same poster wall as
// Discover: a TV is read from three metres away, so a table of file names is the
// wrong shape for this screen. Activating a card launches the game; the alt
// action (gamepad X / right-click) registers it with Steam.
import type { Artwork, InstalledGame } from '../../shared/types';
import { call } from '../rpc';
import { toast } from '../nav';
import type { Screen } from '../nav';
import { cleanTitle, el, formatBytes } from '../ui/dom';
import { posterCard, setCardArt } from './cards';
import { focusNode, focusables } from '../ui/focus';

// Steam's store lookup is a round trip per unknown title, so the wall paints
// first and covers fade in over it.
async function fetchCovers(titles: string[]): Promise<Record<string, Artwork | null>> {
  if (!titles.length) return {};
  try {
    const found = await Promise.race([
      call('steam.art', { titles }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('art timeout')), 12_000)),
    ]);
    return found ?? {};
  } catch {
    return {};
  }
}

// Size and date share one line under a poster the width of a fist on a phone and
// a dinner plate on a TV, so the date is month-and-year: the full ISO string
// truncates to "2026-12-…", which reads as a bug.
function shortDate(iso: string | undefined): string {
  if (!iso) return 'installed';
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return iso.slice(0, 10);
  return when.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
}

export function libraryScreen(): Screen {
  let host: HTMLElement | null = null;
  let games: InstalledGame[] = [];

  const launch = async (game: InstalledGame): Promise<void> => {
    try {
      const result = await call('library.launch', { path: game.path });
      if (!result.ok) toast(result.error ?? 'Could not launch', 'error');
      else toast(`Launching ${game.name}`, 'good');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not launch', 'error');
    }
  };

  const addToSteam = async (game: InstalledGame): Promise<void> => {
    try {
      const result = await call('steam.add', { path: game.path, name: game.name });
      toast(
        result.ok
          ? `${game.name} added to Steam — restart Steam to see it`
          : `Steam: ${result.error ?? 'failed'}`,
        result.ok ? 'good' : 'error',
      );
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Steam failed', 'error');
    }
  };

  const render = async (incoming: HTMLElement | null): Promise<void> => {
    if (incoming) host = incoming;
    if (!host) return;
    host.replaceChildren();

    const head = el('div', { class: 'block-head' }, [
      el('h1', { text: 'Library' }),
      el('span', {
        class: 'muted small',
        text: games.length ? `${games.length} game${games.length === 1 ? '' : 's'} installed` : 'Scanned from your install folder',
      }),
    ]);
    host.append(head);

    try {
      games = (await call('library.list', undefined)).games ?? [];
    } catch (error) {
      host.append(el('div', { class: 'muted', text: error instanceof Error ? error.message : 'Scan failed' }));
      return;
    }

    if (!games.length) {
      host.append(
        el('div', { class: 'empty-state' }, [
          el('h2', { text: 'Nothing installed yet' }),
          el('p', {
            class: 'muted',
            text: 'Ask the agent for a game on the Discover screen, or point Settings at a folder that already has your games.',
          }),
        ]),
      );
      return;
    }

    const grid = el('div', { class: 'grid', 'data-focus-region': 'library' });
    const cards: Array<{ game: InstalledGame; card: HTMLElement }> = [];
    for (const game of games) {
      const card = posterCard({
        title: cleanTitle(game.name) || game.name,
        sub: `${formatBytes(game.sizeBytes)} · ${shortDate(game.modified)}`,
        onActivate: () => void launch(game),
        onAlt: () => void addToSteam(game),
      });
      cards.push({ game, card });
      grid.append(card);
    }
    host.append(grid);
    focusNode(cards[0]?.card ?? focusables()[0] ?? null, { scroll: false });

    const covers = await fetchCovers(games.map((game) => cleanTitle(game.name) || game.name));
    for (const { game, card } of cards) {
      const art = covers[cleanTitle(game.name) || game.name];
      if (art?.cover) setCardArt(card, art);
    }
  };

  return {
    title: 'Library',
    render,
    onIntent(intent) {
      if (intent.type !== 'action') return false;
      const focused = document.querySelector<HTMLElement>('.grid .card[data-focused]');
      const index = focused ? [...document.querySelectorAll('.grid .card')].indexOf(focused) : -1;
      const game = games[index];
      if (!game) return false;
      void addToSteam(game);
      return true;
    },
  };
}
