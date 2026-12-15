// App shell: chrome, tabs, input routing, boot. Everything else is a screen.
import type { Settings } from '../shared/types';
import { call, onDownloadEvent, onToast } from './rpc';
import { bindHost, bindRail, goTab, go, back, registerScreen, state, toast, activeScreen, initialRoute } from './nav';
import type { ScreenName } from './nav';
import { el } from './ui/dom';
import { startInput, onIntent, padCount } from './ui/input';
import { setScroller, focusNode, focused } from './ui/focus';
import { mountBackdrop, setAmbient, ambientFromElement } from './ui/backdrop';
import { mountGlass, setGlassBackdrop, refreshGlass } from './ui/glass';
import { discoverScreen, forgetDiscover, openSearch } from './views/discover';
import { topicScreen } from './views/topic';
import { downloadsScreen } from './views/downloads';
import { libraryScreen } from './views/library';
import { settingsScreen } from './views/settings';

const TABS: Array<{ name: ScreenName; label: string }> = [
  { name: 'library', label: 'Library' },
  { name: 'discover', label: 'Discover' },
  { name: 'downloads', label: 'Downloads' },
  { name: 'settings', label: 'Settings' },
];

const tabs = new Map<ScreenName, HTMLElement>();
let downloadChip: HTMLElement | null = null;
let forumChip: HTMLElement | null = null;
let padChip: HTMLElement | null = null;
let main: HTMLElement;

function build(app: HTMLElement): void {
  // The ambient layer sits behind everything and is what the glass panels
  // refract. It is mounted first so it is the bottom of the stacking order.
  const ambient = el('div', { id: 'backdrop' });
  mountBackdrop(ambient);
  setGlassBackdrop(ambient);

  const tabBar = el('nav', { class: 'tabs' });
  for (const tab of TABS) {
    const button = el('button', { class: 'tab', type: 'button', 'data-focus': 'on', text: tab.label });
    button.addEventListener('click', () => {
      // Clicking the tab you are already on is the one way to clear what the
      // Discover screen remembers; everywhere else keeps it.
      if (tab.name === 'discover' && currentTab === 'discover') forgetDiscover();
      void goTab(tab.name);
    });
    tabs.set(tab.name, button);
    tabBar.append(button);
  }

  forumChip = el('span', { class: 'chip off', text: 'forum: offline' });
  downloadChip = el('span', { class: 'chip', text: '0 downloads' });
  padChip = el('span', { class: 'chip', text: 'no pad' });

  // The title bar is hidden, so this is the only way to close the window from
  // inside the app — with a mouse on desktop, or a controller on the couch.
  const closeButton = el('button', {
    class: 'close-btn',
    type: 'button',
    'data-focus': 'on',
    'aria-label': 'Close RinDeck',
    title: 'Close',
    html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  });
  closeButton.addEventListener('click', () => {
    void call('system.quit', undefined);
  });

  const top = el('header', { class: 'topbar' }, [
    el('div', { class: 'brand' }, [el('span', { class: 'dot' }), el('span', { text: 'RinDeck' })]),
    tabBar,
    el('div', { class: 'status' }, [forumChip, downloadChip, padChip, closeButton]),
  ]);

  main = el('main', { 'data-scroll-main': 'true' });
  const hintBar = el('footer', { class: 'hintbar' }, [
    el('span', {}, [el('kbd', { text: 'A' }), el('span', { text: 'select' })]),
    el('span', {}, [el('kbd', { text: 'B' }), el('span', { text: 'back' })]),
    el('span', {}, [el('kbd', { text: 'X' }), el('span', { text: 'ask agent' })]),
    el('span', {}, [el('kbd', { text: 'Y' }), el('span', { text: 'search' })]),
    el('span', {}, [el('kbd', { text: 'LB/RB' }), el('span', { text: 'change tab' })]),
    el('span', {}, [el('kbd', { text: 'Start' }), el('span', { text: 'settings' })]),
  ]);
  const hintsWrap = el('div', { class: 'hintwrap' }, [hintBar]);

  app.replaceChildren(ambient, top, main, hintsWrap);
  setScroller(main);
  bindRail(tabBar);

  // Chrome only: the poster wall behind glass would neither read nor pay for
  // itself, and html2canvas only capture what is visible anyway.
  mountGlass(tabBar, { shape: 'pill' });
  mountGlass(hintBar, { shape: 'pill', tint: 0.1 });
  refreshGlass(0);
  bindHost(main, (name) => {
    currentTab = name;
    const wasRail = focused();
    for (const [key, node] of tabs) node.setAttribute('aria-current', key === name ? 'page' : 'false');
    // LB/RB changes the tab from the rail, so the highlight follows to the tab
    // that is now showing instead of staying on Library.
    if (wasRail && tabBar.contains(wasRail)) focusNode(tabs.get(name) ?? null, { scroll: false });
    forumChip?.classList.toggle('on', state.forumReady);
    forumChip?.classList.toggle('off', !state.forumReady);
    if (forumChip) forumChip.textContent = state.forumReady ? `forum: ${state.forumUser ?? 'ok'}` : 'forum: offline';
  });
}

function registerScreens(): void {
  registerScreen('library', () => libraryScreen());
  registerScreen('discover', (params) => discoverScreen(params));
  registerScreen('topic', (params) => topicScreen(params));
  registerScreen('downloads', () => downloadsScreen());
  registerScreen('settings', () => settingsScreen());
}

function cycleTab(delta: 1 | -1): void {
  const names = TABS.map((tab) => tab.name);
  const currentIndex = Math.max(0, names.indexOf(currentTab));
  const next = names[(currentIndex + delta + names.length) % names.length] ?? 'library';
  void goTab(next);
}

let currentTab: ScreenName = 'library';

function routeIntent(): void {
  onIntent((intent) => {
    if (intent.type === 'menu') {
      void goTab('settings');
      return;
    }
    if (intent.type === 'search') {
      openSearch();
      return;
    }
    if (intent.type === 'page') {
      cycleTab(intent.delta);
      return;
    }
    if (intent.type === 'back') {
      if (back()) return;
      if (currentTab !== 'library') void goTab('library');
      return;
    }
    const screen = activeScreen();
    if (screen?.onIntent?.(intent)) return;
    if (intent.type === 'move' || intent.type === 'accept') {
      import('./ui/focus').then((focus) => {
        if (intent.type === 'move') focus.move(intent.dir);
        else document.querySelector<HTMLElement>('[data-focused]')?.click();
      });
    }
  });
}

function watchDownloads(): void {
  const paint = (): void => {
    const active = state.downloads.filter((item) => item.status === 'downloading' || item.status === 'queued').length;
    if (downloadChip) downloadChip.textContent = active ? `${active} downloading` : `${state.downloads.length} downloads`;
  };
  onDownloadEvent((item) => {
    const index = state.downloads.findIndex((entry) => entry.id === item.id);
    if (index >= 0) state.downloads[index] = item;
    else state.downloads.push(item);
    paint();
    if (item.status === 'done') toast(`${item.title || item.filename} finished`, 'good');
    if (item.status === 'error') toast(`${item.title || item.filename}: ${item.error ?? 'failed'}`, 'error');
  });
  onToast((payload) => toast(payload.message, payload.level === 'warn' ? 'info' : payload.level));
}

async function boot(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) throw new Error('#app missing');
  build(app);
  registerScreens();
  watchDownloads();
  routeIntent();
  startInput();

  let ambientToken = 0;
  window.addEventListener('rindeck:focus', (event) => {
    const node = (event as CustomEvent<{ node: HTMLElement }>).detail?.node;
    const cover = ambientFromElement(node ?? null);
    if (!cover) return;
    // Focus fires on every keypress; only a changed cover is worth a capture.
    const mine = ++ambientToken;
    window.setTimeout(() => {
      if (mine !== ambientToken) return;
      setAmbient(cover);
      refreshGlass(60);
    }, 90);
  });

  try {
    const settings: Settings = await call('settings.get', undefined);
    state.settings = settings;
    document.documentElement.style.setProperty('--cards', String(settings.ui.cardsPerRow || 6));
    document.documentElement.classList.toggle('reduce-motion', settings.ui.reduceMotion);
  } catch (error) {
    toast(`Settings failed to load: ${error instanceof Error ? error.message : String(error)}`, 'error');
  }

  const route = initialRoute();
  await go(route.name, route.params);

  // Forum readiness and the queue are fetched after the first paint: the UI is
  // usable the moment the window appears, even on a cold network.
  void call('forum.status', undefined)
    .then((status) => {
      state.forumReady = status.ready;
      state.forumUser = status.username;
      if (forumChip) {
        forumChip.textContent = status.ready ? `forum: ${status.username ?? 'ok'}` : 'forum: offline';
        forumChip.classList.toggle('on', status.ready);
        forumChip.classList.toggle('off', !status.ready);
      }
    })
    .catch(() => {
      if (forumChip) forumChip.textContent = 'forum: offline';
    });

  void call('downloads.list', undefined)
    .then((items) => {
      state.downloads = items;
      const active = items.filter((item) => item.status === 'downloading' || item.status === 'queued').length;
      if (downloadChip) downloadChip.textContent = active ? `${active} downloading` : `${items.length} downloads`;
    })
    .catch(() => undefined);

  setInterval(() => {
    if (padChip) padChip.textContent = padCount() ? `${padCount()} pad` : 'no pad';
  }, 2000);

  document.getElementById('boot')?.classList.add('gone');
}

void boot().catch((error: unknown) => {
  const boot = document.getElementById('boot');
  if (boot) boot.textContent = `RinDeck failed to start: ${error instanceof Error ? error.message : String(error)}`;
});

export { currentTab };
