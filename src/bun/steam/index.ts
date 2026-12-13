// Steam integration: find the install, find the account's shortcut list, and
// register a downloaded game as a non-Steam shortcut with artwork. Everything
// here is best-effort by design — a machine without Steam must still be able to
// download games, so the caller decides what a failure means.
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { installArtwork, type ArtworkUrls } from './artwork.ts';
import { listShortcuts, removeShortcut, shortcutAppId, upsertShortcut, type ShortcutRecord } from './shortcuts.ts';

export interface SteamStatus {
  installed: boolean;
  root: string | null;
  accounts: string[];
  account: string | null;
  shortcutsFile: string | null;
  gridDir: string | null;
  shortcutCount: number;
  error?: string;
}

export interface AddGameInput {
  name: string;
  exe: string;
  startDir?: string;
  launchOptions?: string;
  artwork?: ArtworkUrls | null;
}

export interface AddGameResult {
  ok: boolean;
  appid: number;
  action: 'added' | 'updated';
  shortcutsFile: string;
  artwork: { written: string[]; failed: Array<{ slot: string; error: string }> } | null;
  error?: string;
}

const EXE_REJECT = /(unins|setup|install|redist|vcredist|dxsetup|dotnet|crash|report|updater|unitycrash|easyanticheat|eac_|battleye|launcher_?helper)/i;

/** Candidate Steam roots, most specific first. */
function candidateRoots(): string[] {
  if (process.platform === 'win32') {
    const programFiles = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    const programFiles64 = process.env['ProgramFiles'] ?? 'C:\\Program Files';
    return [
      join(programFiles, 'Steam'),
      join(programFiles64, 'Steam'),
      join(process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), 'Steam'),
      'C:\\Program Files (x86)\\Steam',
    ];
  }
  if (process.platform === 'darwin') return [join(homedir(), 'Library', 'Application Support', 'Steam')];
  return [join(homedir(), '.steam', 'steam'), join(homedir(), '.local', 'share', 'Steam'), join(homedir(), '.steam', 'root')];
}

function looksLikeSteam(dir: string): boolean {
  return existsSync(join(dir, 'userdata')) || existsSync(join(dir, 'steamapps'));
}

export function findSteamRoot(override?: string | null): string | null {
  if (override && looksLikeSteam(override)) return override;
  const fromEnv = process.env['STEAM_ROOT'];
  if (fromEnv && looksLikeSteam(fromEnv)) return fromEnv;
  for (const candidate of candidateRoots()) {
    if (looksLikeSteam(candidate)) return candidate;
  }
  return null;
}

async function numericDirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Picks the account to write for: an explicit override, then the configured
 * one, then the most recently used account folder.
 */
async function pickAccount(root: string, preferred?: string | null): Promise<string | null> {
  const accounts = await numericDirs(join(root, 'userdata'));
  if (!accounts.length) return null;
  if (preferred && accounts.includes(preferred)) return preferred;
  const scored: Array<{ id: string; mtime: number }> = [];
  for (const id of accounts) {
    try {
      const info = await stat(join(root, 'userdata', id));
      scored.push({ id, mtime: info.mtimeMs });
    } catch {
      scored.push({ id, mtime: 0 });
    }
  }
  scored.sort((a, b) => b.mtime - a.mtime);
  return scored[0]?.id ?? accounts[0]!;
}

export class SteamService {
  constructor(
    private readonly options: {
      rootOverride?: string | null;
      accountOverride?: string | null;
      fetchImpl?: typeof fetch;
    } = {},
  ) {}

  async status(): Promise<SteamStatus> {
    const root = findSteamRoot(this.options.rootOverride);
    if (!root) {
      return { installed: false, root: null, accounts: [], account: null, shortcutsFile: null, gridDir: null, shortcutCount: 0 };
    }
    const accounts = await numericDirs(join(root, 'userdata'));
    const account = await pickAccount(root, this.options.accountOverride);
    if (!account) {
      return {
        installed: true,
        root,
        accounts,
        account: null,
        shortcutsFile: null,
        gridDir: null,
        shortcutCount: 0,
        error: 'Steam has no account folders yet — sign in to Steam once, then retry',
      };
    }
    const configDir = join(root, 'userdata', account, 'config');
    const shortcutsFile = join(configDir, 'shortcuts.vdf');
    const gridDir = join(configDir, 'grid');
    let shortcutCount = 0;
    try {
      if (existsSync(shortcutsFile)) shortcutCount = (await listShortcuts(shortcutsFile)).length;
    } catch (error) {
      return {
        installed: true,
        root,
        accounts,
        account,
        shortcutsFile,
        gridDir,
        shortcutCount: 0,
        error: `shortcuts.vdf could not be read: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return { installed: true, root, accounts, account, shortcutsFile, gridDir, shortcutCount };
  }

  async list(): Promise<ShortcutRecord[]> {
    const status = await this.status();
    if (!status.shortcutsFile) return [];
    return listShortcuts(status.shortcutsFile);
  }

  /** Registers the game and installs artwork. Steam must be restarted to see it. */
  async addGame(input: AddGameInput): Promise<AddGameResult> {
    const status = await this.status();
    if (!status.shortcutsFile || !status.gridDir) {
      return {
        ok: false,
        appid: shortcutAppId(input.exe, input.name),
        action: 'added',
        shortcutsFile: '',
        artwork: null,
        error: status.error ?? 'Steam was not found on this machine',
      };
    }
    const { appid, action } = await upsertShortcut(status.shortcutsFile, {
      name: input.name,
      exe: input.exe,
      startDir: input.startDir,
      launchOptions: input.launchOptions,
    });
    let artwork: AddGameResult['artwork'] = null;
    if (input.artwork) {
      artwork = await installArtwork({ gridDir: status.gridDir, appid, urls: input.artwork, fetchImpl: this.options.fetchImpl });
    }
    return { ok: true, appid, action, shortcutsFile: status.shortcutsFile, artwork };
  }

  async removeGame(appid: number): Promise<boolean> {
    const status = await this.status();
    if (!status.shortcutsFile) return false;
    return removeShortcut(status.shortcutsFile, appid);
  }

  /**
   * Finds the exe to launch inside an installed game folder. Unity and Unreal
   * builds both ship helper executables, so this prefers the largest exe whose
   * name resembles the folder and ignores installers, crash reporters and
   * anti-cheat bootstrappers.
   */
  async findLaunchExe(dir: string): Promise<string | null> {
    const folder = basename(dir);
    const found: Array<{ path: string; size: number; score: number }> = [];
    const walk = async (current: string, depth: number): Promise<void> => {
      if (depth > 3 || found.length > 400) return;
      let entries;
      try {
        entries = await readdir(current, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const path = join(current, entry.name);
        if (entry.isDirectory()) {
          if (/^(redist|redistributables|_commonredist|support|docs|manual|tools|engine|thirdparty)$/i.test(entry.name)) continue;
          await walk(path, depth + 1);
          continue;
        }
        if (!/\.exe$/i.test(entry.name) || EXE_REJECT.test(entry.name)) continue;
        let size = 0;
        try {
          size = (await stat(path)).size;
        } catch {
          continue;
        }
        if (size < 64 * 1024) continue;
        const stem = entry.name.replace(/\.exe$/i, '').toLowerCase();
        const target = folder.toLowerCase().replace(/[^a-z0-9]/g, '');
        const normalized = stem.replace(/[^a-z0-9]/g, '');
        let score = Math.min(size / 1_000_000, 400);
        if (normalized.includes(target) || target.includes(normalized)) score += 1000;
        if (depth === 0) score += 150;
        found.push({ path, size, score });
      }
    };
    await walk(dir, 0);
    found.sort((a, b) => b.score - a.score);
    return found[0]?.path ?? null;
  }
}
