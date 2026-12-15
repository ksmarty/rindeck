// Settings persistence. One JSON file under the app data dir, written
// atomically so a crash mid-save cannot leave an unreadable config.
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import type { Settings } from '../shared/types.ts';

const DEFAULTS: Settings = {
  installDir: '',
  libraryDirs: [],
  agent: {
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    // The free lane needs its own session header and rejects display names, so
    // the model id is the exact value the endpoint accepts. The key is not a
    // default: it is typed into Settings on first run, because anything in this
    // file ships in every release and this repository is public.
    apiKey: '',
    model: 'subq-savant-1.4-free',
    temperature: 0.2,
    maxSteps: 20,
    toolMode: 'auto',
  },
  forum: {
    // The forum account is the user's own, entered in Settings and kept in the
    // app data dir. No default: a login committed to the source is a login in
    // every release and in the whole history.
    username: '',
    password: '',
  },
  art: {
    // SteamGridDB is an optional fallback for titles the Steam store has no
    // cover for. The key is the user's own and lives in the settings file.
    steamGridDbKey: '',
  },
  ui: {
    fullscreen: true,
    cardsPerRow: 6,
    reduceMotion: false,
    theme: 'rin',
  },
  steam: {
    // On by default: the point of the integration is that a finished download
    // shows up in Steam without the user touching a file dialog.
    addShortcut: true,
    shortcutName: 'RinDeck',
    rootOverride: null,
  },
  lastForumId: 22,
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function merge(base: Settings, patch: Partial<Settings>): Settings {
  const out = clone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const k = key as keyof Settings;
    const existing = out[k];
    if (existing && typeof existing === 'object' && !Array.isArray(existing) && typeof value === 'object') {
      Object.assign(existing as object, value as object);
    } else {
      (out as unknown as Record<string, unknown>)[k] = value;
    }
  }
  return out;
}

/**
 * Where the app keeps its files, without asking the native runtime. The app
 * passes the runtime's own paths in; this is the fallback that keeps the store
 * usable from tests and from a plain Bun process.
 */
export function platformDirs(): { appData: string; downloads: string } {
  const home = homedir();
  const os = platform();
  const appData =
    os === 'win32'
      ? process.env['APPDATA'] || join(home, 'AppData', 'Roaming')
      : os === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : process.env['XDG_DATA_HOME'] || join(home, '.local', 'share');
  const downloads = join(home, 'Downloads');
  return { appData: join(appData, 'RinDeck'), downloads };
}

export class SettingsStore {
  readonly dir: string;
  readonly file: string;
  private value: Settings;

  constructor(dirOverride: string | null = null, downloadsDir: string | null = null) {
    const fallback = platformDirs();
    this.dir = dirOverride ?? fallback.appData;
    this.downloadsDir = downloadsDir ?? fallback.downloads;
    this.file = join(this.dir, 'settings.json');
    this.value = this.load();
  }

  private readonly downloadsDir: string;

  private load(): Settings {
    const base = clone(DEFAULTS);
    base.installDir = join(this.downloadsDir, 'RinDeck Games');
    try {
      mkdirSync(this.dir, { recursive: true });
    } catch {
      /* the app data dir is created by the runtime; a failure here is reported on first save */
    }
    if (!existsSync(this.file)) return base;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Settings>;
      return merge(base, parsed);
    } catch (err) {
      // A corrupt settings file must not stop the app from starting.
      console.error(`settings unreadable, using defaults: ${String(err)}`);
      return base;
    }
  }

  get(): Settings {
    return clone(this.value);
  }

  save(patch: Partial<Settings>): Settings {
    this.value = merge(this.value, patch);
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.value, null, 2), 'utf8');
    renameSync(tmp, this.file);
    return clone(this.value);
  }

  pathFor(name: string): string {
    return join(this.dir, name);
  }
}
