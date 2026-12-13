// Installed-game discovery and launching. A folder becomes a game when it
// contains a plausible executable; the picker prefers an exe whose name matches
// the folder so "Portal 2/Portal2.exe" wins over "Portal 2/vcredist_x64.exe".
import { existsSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { spawn } from 'node:child_process';
import type { InstalledGame } from '../shared/types.ts';

const EXE_SKIP = /^(unins|setup|install|vcredist|vc_redist|dxsetup|dxwebsetup|directx|dotnet|ndp\d|oalinst|physx|crash|unitycrash|ue4prereq|ue5prereq|epicgameslauncher|steamsetup|redist)/i;
const ARCHIVE_EXT = new Set(['.zip', '.7z', '.rar', '.tar', '.gz', '.gz2', '.iso', '.001']);

function normalise(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function walkForExes(root: string, depth: number, budget: { files: number }): string[] {
  const out: string[] = [];
  if (depth < 0 || budget.files <= 0) return out;
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (budget.files <= 0) break;
    if (name.startsWith('.')) continue;
    const full = join(root, name);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) {
      out.push(...walkForExes(full, depth - 1, budget));
      continue;
    }
    budget.files -= 1;
    if (extname(name).toLowerCase() !== '.exe') continue;
    if (EXE_SKIP.test(name)) continue;
    if (info.size < 64 * 1024) continue;
    out.push(full);
  }
  return out;
}

function sizeOf(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

function scoreExe(exe: string, folder: string): number {
  const exeName = normalise(basename(exe, extname(exe)));
  const folderName = normalise(basename(folder));
  let score = Math.min(sizeOf(exe) / (1024 * 1024), 60);
  if (exeName === folderName) score += 120;
  else if (folderName.includes(exeName) || exeName.includes(folderName)) score += 80;
  const depth = exe.split(/[\\/]/).length - folder.split(/[\\/]/).length;
  score -= depth * 12;
  if (/launcher$/i.test(exeName)) score -= 40;
  return score;
}

export function isArchive(path: string): boolean {
  return ARCHIVE_EXT.has(extname(path).toLowerCase());
}

export function scanLibraries(dirs: string[]): InstalledGame[] {
  const games: InstalledGame[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!dir || !existsSync(dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const folder = join(dir, name);
      let info;
      try {
        info = statSync(folder);
      } catch {
        continue;
      }
      if (!info.isDirectory()) continue;
      if (seen.has(folder)) continue;
      const exes = walkForExes(folder, 3, { files: 4000 });
      if (!exes.length) continue;
      const best = exes
        .map((exe) => ({ exe, score: scoreExe(exe, folder) }))
        .sort((a, b) => b.score - a.score)[0];
      seen.add(folder);
      games.push({
        name,
        folder,
        path: best.exe,
        executable: best.exe,
        sizeBytes: directorySize(folder, 0, { total: 0 }),
        modified: new Date(info.mtimeMs).toISOString(),
      });
    }
  }
  return games.sort((a, b) => a.name.localeCompare(b.name));
}

function directorySize(dir: string, depth: number, acc: { total: number }): number {
  if (depth > 3 || acc.total > 200 * 1024 ** 3) return acc.total;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return acc.total;
  }
  for (const name of entries) {
    const full = join(dir, name);
    try {
      const info = statSync(full);
      if (info.isDirectory()) directorySize(full, depth + 1, acc);
      else acc.total += info.size;
    } catch {
      /* a file that vanished mid-scan simply does not count */
    }
  }
  return acc.total;
}

export type LaunchResult = { ok: boolean; pid?: number; error?: string };

export function launchGame(exe: string): LaunchResult {
  if (!existsSync(exe)) return { ok: false, error: `missing executable: ${exe}` };
  try {
    const child = spawn(exe, [], {
      cwd: dirname(exe),
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: false,
    });
    child.unref();
    return { ok: true, pid: child.pid };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export type ExtractResult = { ok: boolean; target?: string; error?: string };

/** Extracts an archive next to itself using the bsdtar that ships with Windows 10+. */
export async function extractArchive(archivePath: string, targetDir: string | null): Promise<ExtractResult> {
  if (!isArchive(archivePath)) return { ok: false, error: 'not an archive this app can unpack' };
  const ext = extname(archivePath).toLowerCase();
  const target = targetDir ?? join(dirname(archivePath), basename(archivePath, ext));
  mkdirSync(target, { recursive: true });
  const tarArgs = ['-xf', archivePath, '-C', target];
  const attempt = (cmd: string, args: string[]): Promise<ExtractResult> =>
    new Promise((resolve) => {
      let stderr = '';
      const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
        if (stderr.length > 4000) stderr = stderr.slice(-4000);
      });
      child.on('error', (err) => resolve({ ok: false, error: `${cmd}: ${err.message}` }));
      child.on('close', (code) =>
        resolve(code === 0 ? { ok: true, target } : { ok: false, error: `${cmd} exited ${code}: ${stderr.trim().slice(0, 300)}` }),
      );
    });

  const viaTar = await attempt('tar', tarArgs);
  if (viaTar.ok) return viaTar;
  if (ext === '.zip' && process.platform === 'win32') {
    const ps = await attempt('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${target.replace(/'/g, "''")}' -Force`,
    ]);
    if (ps.ok) return ps;
    return { ok: false, error: `tar failed (${viaTar.error}); PowerShell failed (${ps.error})` };
  }
  return { ok: false, error: `${ext} archives need 7-Zip on this machine (${viaTar.error})` };
}
