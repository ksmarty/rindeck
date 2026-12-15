// RinDeck main process. Owns every service, exposes them over typed RPC, and
// keeps exactly one window (a TV has one screen).
import { join } from 'node:path';
import { BrowserWindow, Utils } from 'electrobun/main';
import { defineElectrobunRPC } from 'electrobun/rpc';
import { SettingsStore } from './store.ts';
import { BrowseService } from './browse.ts';
import { ForumApi } from './forum.ts';
import { SourceResolver } from './resolver.ts';
import { DownloadService } from './downloads.ts';
import { scanLibraries, launchGame } from './library.ts';
import { AgentService } from './agent.ts';
import { PageReader } from './pageReader.ts';
import { SteamService } from './steam/index.ts';
import type { AppRPC } from '../shared/rpc.ts';
import type { AgentEvent, DownloadItem, InstalledGame, Settings } from '../shared/types.ts';
import { gameTitleFromDownload } from '../shared/titles.ts';
import type { CookieJar } from '../core/rin/cookiejar.js';

const store = new SettingsStore(Utils.paths.appData, Utils.paths.downloads);
let settings = store.get();

// SteamGridDB is optional: the settings field wins, and an env var covers a
// machine whose settings file has not been opened yet. Never a default.
function artKey(s: Settings): string {
  return (s.art.steamGridDbKey || process.env['STEAMGRIDDB_KEY'] || '').trim();
}

const browse = new BrowseService(settings, {
  artCachePath: join(Utils.paths.userData, 'steam-art.json'),
  steamGridDbKey: artKey(settings),
});
browse.setCredentials(settings.forum.username, settings.forum.password);
const steam = new SteamService({ rootOverride: settings.steam.rootOverride });
const forum = new ForumApi(browse.session as never);
const resolver = new SourceResolver({ jar: (browse.session as unknown as { http: { jar: CookieJar } }).http.jar });
const pageReader = new PageReader();
resolver.attachBrowser(pageReader);
resolver.attachInteractive(pageReader);
const downloads = new DownloadService({
  stateFile: join(Utils.paths.userData, 'downloads.json'),
  defaultDir: settings.installDir,
  forward: (event, payload) => {
    if (event === 'log') return;
    try {
      rpc.send['download.event'](payload as never);
    } catch {
      /* the window can close mid-download; the state file still has the truth */
    }
    if (event === 'done') void registerWithSteam(payload as DownloadItem);
  },
});

let window: BrowserWindow<typeof rpc> | null = null;

const agent = new AgentService({
  forum,
  resolver,
  downloads,
  settings: () => settings,
  emit: (event: AgentEvent) => {
    try {
      rpc.send['agent.event'](event as never);
    } catch {
      /* no window yet: the renderer will pull the transcript via agent.run's result */
    }
  },
});

function toast(level: 'info' | 'warn' | 'error', message: string): void {
  try {
    rpc.send['app.toast']({ level, message } as never);
  } catch {
    /* pre-window toasts are not worth persisting */
  }
}

/**
 * Adds a finished download to Steam as a non-Steam shortcut with artwork. Runs
 * after the transfer is complete so the exe is already on disk; every failure is
 * a toast, never an exception, because a missing Steam must not break a download.
 */
async function registerWithSteam(item: DownloadItem): Promise<void> {
  if (!settings.steam.addShortcut) return;
  const dir = item.dir || settings.installDir;
  if (!dir) return;
  const name = gameTitleFromDownload(item) || settings.steam.shortcutName || 'RinDeck game';
  try {
    const exe = await steam.findLaunchExe(dir);
    if (!exe) {
      toast('warn', `Steam: no game exe found in ${dir} — add the shortcut by hand`);
      return;
    }
    const art = await browse.artForTitles([name]);
    const found = Object.values(art)[0] ?? null;
    const result = await steam.addGame({
      name,
      exe,
      startDir: dir,
      artwork: found ? { cover: found.cover, header: found.wide, hero: found.hero, logo: found.logo } : null,
    });
    if (!result.ok) {
      toast('warn', `Steam: ${result.error ?? 'shortcut not added'}`);
      return;
    }
    const images = result.artwork?.written.length ?? 0;
    toast('info', `${name} added to Steam (${result.action}, ${images} image${images === 1 ? '' : 's'}) — restart Steam to see it`);
  } catch (error) {
    toast('warn', `Steam: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function applySettings(next: Settings): Settings {
  settings = next;
  downloads.setDefaultDir(next.installDir);
  agent.updateSettings(next);
  browse.setCredentials(next.forum.username, next.forum.password);
  browse.setArtKey(artKey(next));
  return settings;
}

function libraryGames(): InstalledGame[] {
  const dirs = [settings.installDir, ...settings.libraryDirs].filter(Boolean);
  return scanLibraries(dirs);
}

const rpc = defineElectrobunRPC<AppRPC, 'bun'>('bun', {
  maxRequestTime: 180000,
  handlers: {
    requests: {
      'settings.get': () => settings,
      'settings.save': (patch) => applySettings(store.save(patch)),

      'forum.forums': () => browse.forums(),
      'forum.login': async ({ username, password }) => {
        const user = username ?? settings.forum.username;
        const pass = password ?? settings.forum.password;
        if (!user || !pass) return { ok: false, username: null, error: 'username and password are required' };
        applySettings(store.save({ forum: { ...settings.forum, username: user, password: pass } }));
        return browse.login(user, pass, true);
      },
      'forum.status': async () => {
        if (settings.forum.username && settings.forum.password) {
          const state = browse.status();
          if (!state.username) {
            const result = await browse.login(settings.forum.username, settings.forum.password);
            return { ready: result.ok, username: result.username, error: result.error };
          }
          return { ready: true, username: state.username };
        }
        return { ready: false, username: null };
      },
      'forum.topics': ({ forumId, start }) => browse.topics(forumId, start ?? 0),
      'forum.search': ({ query, forumId }) => browse.search(query, forumId ?? null),
      'forum.topic': ({ topicId, forumId }) => browse.topic(topicId, forumId ?? null),
      'steam.art': ({ titles }) => browse.artForTitles(titles),
      'steam.status': () => steam.status(),
      'steam.add': async ({ path, name }) => {
        const dir = path || settings.installDir;
        const exe = await steam.findLaunchExe(dir);
        if (!exe) return { ok: false, appid: 0, error: `no game exe found in ${dir}` } as never;
        const title = name?.trim() || gameTitleFromDownload({ path: dir });
        const art = await browse.artForTitles([title]);
        const found = Object.values(art)[0] ?? null;
        const result = await steam.addGame({
          name: title,
          exe,
          startDir: dir,
          artwork: found ? { cover: found.cover, header: found.wide, hero: found.hero, logo: found.logo } : null,
        });
        return { ok: result.ok, appid: result.appid, error: result.error } as never;
      },
      'steam.override': ({ root }) => {
        applySettings(store.save({ steam: { ...settings.steam, rootOverride: root } }));
        return { ok: true } as never;
      },

      'agent.run': ({ task, context }) => {
        const ctx = (context ?? {}) as { gameTitle?: string; topicId?: number; followUp?: boolean };
        return agent.run({ task, gameTitle: ctx.gameTitle ?? null, topicId: ctx.topicId ?? null, followUp: ctx.followUp });
      },
      'agent.cancel': () => agent.cancel(),
      'agent.models': async () => {
        const result = await agent.models();
        return { ok: result.ok, models: result.models.map((id) => ({ id, name: id })), error: result.error };
      },

      'downloads.list': () => downloads.list(),
      'downloads.action': ({ id, action }) => {
        const result = downloads.action(id, action);
        return { ok: result.ok };
      },
      'downloads.openFolder': ({ id }) => {
        const item = id ? downloads.list().find((entry) => entry.id === id) : null;
        const target = item?.path ?? item?.dir ?? settings.installDir;
        return { ok: target ? Utils.openPath(target) : false };
      },
      'downloads.add': ({ url, filename, title }) => {
        try {
          const item = downloads.add({ url, filename, title, referer: 'https://cs.rin.ru/forum/' });
          toast('info', `Queued ${item.filename ?? item.title ?? url}`);
          return { ok: true, id: item.id };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      },

      'library.list': () => ({ games: libraryGames() }),
      'library.launch': ({ path }) => {
        try {
          launchGame(path);
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      },

      'system.pickFolder': async () => {
        const picked = await Utils.openFileDialog({
          startingFolder: settings.installDir || Utils.paths.downloads,
          canChooseFiles: false,
          canChooseDirectory: true,
          allowsMultipleSelection: false,
        });
        return { path: picked[0] ?? null };
      },
      'system.openExternal': ({ url }) => ({ ok: Utils.openExternal(url) }),
      'system.fullscreen': ({ on }) => {
        window?.setFullScreen(on);
        return { ok: true };
      },
      'system.info': () => ({
        platform: process.platform,
        version: String((Utils as unknown as { version?: string }).version ?? '2.0.8'),
        appData: Utils.paths.userData,
        canBuild: process.platform === 'win32',
      }),
      'system.quit': async () => {
        // Persist paused state before the process goes away, or a transfer that
        // was mid-flight is lost from the queue.
        await downloads.manager.shutdown();
        Utils.quit();
        return { ok: true };
      },
    },
  },
});

const win = new BrowserWindow({
  title: 'RinDeck',
  url: 'views://mainview/index.html',
  frame: { width: 1600, height: 900 },
  titleBarStyle: 'hidden',
  rpc,
});
window = win;

// A Steam shortcut can force either mode for one launch without touching the
// saved setting, which is what a TV user needs after a resolution change.
const argv = process.argv.slice(1);
const startFullscreen = argv.includes('--windowed') ? false : settings.ui.fullscreen || argv.includes('--fullscreen');
if (startFullscreen) {
  // A window manager drops the fullscreen request when it arrives before the
  // window is mapped (Windows does), so the request is replayed once the page
  // is live. Applying twice is harmless — the second call is a no-op.
  const apply = (): void => {
    try {
      win.setFullScreen(true);
    } catch {
      /* the native window is not registered yet */
    }
  };
  apply();
  win.webview.on('dom-ready', () => {
    apply();
    setTimeout(apply, 180);
  });
}
