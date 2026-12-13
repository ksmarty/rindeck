// Non-Steam shortcuts: Steam stores them in a binary VDF list under
// userdata/<account>/config/shortcuts.vdf, keyed by a CRC32 of the launch path
// and the display name. Adding a game here makes it appear in Steam's library
// with its artwork, which is what "added as a non-Steam game" needs.
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { decodeVdf, encodeVdf, type VdfNode } from './vdf.ts';

export interface ShortcutInput {
  name: string;
  exe: string;
  startDir?: string;
  icon?: string;
  launchOptions?: string;
}

export interface ShortcutRecord {
  index: number;
  appid: number;
  name: string;
  exe: string;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let bit = 0; bit < 8; bit += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(text: string): number {
  let crc = 0xffffffff;
  for (const byte of new TextEncoder().encode(text)) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Steam's own id for a shortcut: CRC32(exe + name) with the high bit forced.
 * Returned unsigned, because that is the form Steam uses in grid file names;
 * the signed form is what the VDF stores, so entryFields converts on the way in.
 */
export function shortcutAppId(exe: string, name: string): number {
  return (crc32(`${exe}${name}`) | 0x80000000) >>> 0;
}

function toSigned(value: number): number {
  return value > 0x7fffffff ? value - 0x100000000 : value;
}

function entryFields(input: ShortcutInput, appid: number): VdfNode {
  return {
    appid: toSigned(appid >>> 0),
    AppName: input.name,
    Exe: `"${input.exe}"`,
    StartDir: `"${input.startDir ?? dirname(input.exe)}"`,
    icon: input.icon ? `"${input.icon}"` : '',
    ShortcutPath: '',
    LaunchOptions: input.launchOptions ?? '',
    IsHidden: 0,
    AllowDesktopConfig: 1,
    AllowOverlay: 1,
    OpenVR: 0,
    Devkit: 0,
    DevkitGameID: '',
    DevkitOverrideAppID: 0,
    LastPlayTime: 0,
    FlatpakAppID: '',
    tags: {},
  };
}

async function readRoot(file: string): Promise<VdfNode> {
  if (!existsSync(file)) return {};
  const bytes = await readFile(file);
  if (!bytes.length) return {};
  return decodeVdf(new Uint8Array(bytes));
}

async function writeRoot(file: string, root: VdfNode): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  // A running Steam rewrites this file on exit, so keep the previous copy: the
  // user can restore it without losing every shortcut they ever made.
  if (existsSync(file)) await copyFile(file, `${file}.rindeck.bak`);
  const temp = `${file}.rindeck.tmp`;
  await writeFile(temp, encodeVdf(root));
  await rename(temp, file);
}

/** Reads the existing list so the caller can show what is already registered. */
export async function listShortcuts(file: string): Promise<ShortcutRecord[]> {
  const entries = await readRoot(file);
  const out: ShortcutRecord[] = [];
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value !== 'object') continue;
    const stored = typeof value['appid'] === 'number' ? (value['appid'] as number) : 0;
    out.push({
      index: Number(key),
      // Reported unsigned to match shortcutAppId and the grid file names.
      appid: stored >>> 0,
      name: typeof value['AppName'] === 'string' ? (value['AppName'] as string) : '',
      exe: typeof value['Exe'] === 'string' ? (value['Exe'] as string).replace(/^"|"$/g, '') : '',
    });
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * Adds the game, or refreshes its paths if the same exe+name is already there.
 * Existing entries keep every field this module does not own, so a shortcut
 * edited inside Steam is not flattened.
 */
export async function upsertShortcut(file: string, input: ShortcutInput): Promise<{ appid: number; action: 'added' | 'updated' }> {
  const entries = await readRoot(file);
  const appid = shortcutAppId(input.exe, input.name);
  const existingKey = Object.keys(entries).find((key) => {
    const value = entries[key];
    return typeof value === 'object' && typeof value['appid'] === 'number' && (value['appid'] as number) === toSigned(appid);
  });
  if (existingKey) {
    const entry = entries[existingKey] as VdfNode;
    entries[existingKey] = { ...entry, ...entryFields(input, appid) };
    await writeRoot(file, entries);
    return { appid, action: 'updated' };
  }
  const nextIndex = Object.keys(entries).length ? Math.max(...Object.keys(entries).map((key) => Number(key) || 0)) + 1 : 0;
  entries[String(nextIndex)] = entryFields(input, appid);
  await writeRoot(file, entries);
  return { appid, action: 'added' };
}

export async function removeShortcut(file: string, appid: number): Promise<boolean> {
  const entries = await readRoot(file);
  const key = Object.keys(entries).find((candidate) => {
    const value = entries[candidate];
    return typeof value === 'object' && (value['appid'] as number) === toSigned(appid >>> 0);
  });
  if (!key) return false;
  delete entries[key];
  await writeRoot(file, entries);
  return true;
}
