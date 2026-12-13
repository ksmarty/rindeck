import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { decodeVdf, encodeVdf } from '../src/bun/steam/vdf.ts';
import { crc32, listShortcuts, removeShortcut, shortcutAppId, upsertShortcut } from '../src/bun/steam/shortcuts.ts';
import { installArtwork } from '../src/bun/steam/artwork.ts';
import { SteamService, findSteamRoot } from '../src/bun/steam/index.ts';
import { normalizeTitle, searchTerms } from '../src/core/steam/art.js';

const temps = [];
async function tempDir(prefix = 'rindeck-steam-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
afterEach(async () => {
  while (temps.length) await rm(temps.pop(), { recursive: true, force: true });
});

function sampleRoot() {
  return {
    '0': {
      appid: -1234567890,
      AppName: 'Old Game',
      Exe: '"/games/old/game.exe"',
      StartDir: '"/games/old"',
      icon: '',
      LaunchOptions: '-windowed',
      IsHidden: 0,
      tags: {},
    },
  };
}

describe('binary vdf', () => {
  test('round-trips nested maps, strings and ints', () => {
    const decoded = decodeVdf(encodeVdf(sampleRoot()));
    expect(decoded['0'].AppName).toBe('Old Game');
    expect(decoded['0'].appid).toBe(-1234567890);
    expect(decoded['0'].LaunchOptions).toBe('-windowed');
    expect(decoded['0'].tags).toEqual({});
  });

  test('rejects a file whose root key is not shortcuts', () => {
    const name = new TextEncoder().encode('games');
    const bytes = new Uint8Array([0x00, ...name, 0, 0x08, 0x08]);
    expect(() => decodeVdf(bytes)).toThrow(/unexpected root key/i);
  });

  test('rejects a truncated buffer instead of inventing data', () => {
    const bytes = encodeVdf(sampleRoot());
    expect(() => decodeVdf(bytes.subarray(0, 12))).toThrow(/unexpected end|unterminated/i);
  });

  test('rejects an unknown value type', () => {
    const bytes = new Uint8Array([0x00, ...new TextEncoder().encode('shortcuts'), 0, 0x07, ...new TextEncoder().encode('key'), 0, 0x08]);
    expect(() => decodeVdf(bytes)).toThrow(/unsupported VDF type/i);
  });
});

describe('shortcut appid', () => {
  test('crc32 matches the reference value for "The quick brown fox"', () => {
    expect(crc32('The quick brown fox jumps over the lazy dog')).toBe(0x414fa339);
  });

  test('appid has the non-steam high bit and is stable', () => {
    const id = shortcutAppId('/games/portal/portal.exe', 'Portal');
    expect(id).toBe(shortcutAppId('/games/portal/portal.exe', 'Portal'));
    expect(id >>> 0).toBeGreaterThanOrEqual(0x80000000);
  });

  test('different names for the same exe produce different ids', () => {
    expect(shortcutAppId('/g/a.exe', 'A')).not.toBe(shortcutAppId('/g/a.exe', 'B'));
  });
});

describe('shortcuts.vdf editing', () => {
  test('adds a new shortcut without disturbing the rest of the file', async () => {
    const dir = await tempDir();
    const file = join(dir, 'shortcuts.vdf');
    await writeFile(file, encodeVdf(sampleRoot()));
    const { appid, action } = await upsertShortcut(file, { name: 'Portal 2', exe: '/games/portal2/portal2.exe', startDir: '/games/portal2' });
    expect(action).toBe('added');
    const records = await listShortcuts(file);
    expect(records).toHaveLength(2);
    expect(records.map((record) => record.name).sort()).toEqual(['Old Game', 'Portal 2']);
    expect(records.find((record) => record.appid === appid)?.exe).toBe('/games/portal2/portal2.exe');
  });

  test('re-adding the same game updates in place and keeps foreign fields', async () => {
    const dir = await tempDir();
    const file = join(dir, 'shortcuts.vdf');
    await writeFile(file, encodeVdf(sampleRoot()));
    const input = { name: 'Portal 2', exe: '/games/portal2/portal2.exe' };
    await upsertShortcut(file, input);
    const again = await upsertShortcut(file, { ...input, startDir: '/moved/portal2' });
    expect(again.action).toBe('updated');
    const decoded = decodeVdf(new Uint8Array(await readFile(file)));
    const entries = Object.values(decoded);
    expect(entries).toHaveLength(2);
    const portal = entries.find((entry) => entry.AppName === 'Portal 2');
    expect(portal.StartDir).toBe('"/moved/portal2"');
    expect(portal.AllowOverlay).toBe(1);
    const old = entries.find((entry) => entry.AppName === 'Old Game');
    expect(old.LaunchOptions).toBe('-windowed');
  });

  test('creates the file when Steam has never written one', async () => {
    const dir = await tempDir();
    const file = join(dir, 'config', 'shortcuts.vdf');
    await upsertShortcut(file, { name: 'Fresh', exe: '/g/fresh.exe' });
    expect(existsSync(file)).toBe(true);
    expect(await listShortcuts(file)).toHaveLength(1);
  });

  test('removes by appid and reports a miss', async () => {
    const dir = await tempDir();
    const file = join(dir, 'shortcuts.vdf');
    await writeFile(file, encodeVdf(sampleRoot()));
    const { appid } = await upsertShortcut(file, { name: 'Doomed', exe: '/g/doomed.exe' });
    expect(await removeShortcut(file, appid)).toBe(true);
    expect(await removeShortcut(file, appid)).toBe(false);
    expect((await listShortcuts(file)).map((record) => record.name)).toEqual(['Old Game']);
  });

  test('a corrupt file raises instead of being overwritten', async () => {
    const dir = await tempDir();
    const file = join(dir, 'shortcuts.vdf');
    await writeFile(file, new Uint8Array([0x07, 0x00, 0xff]));
    await expect(upsertShortcut(file, { name: 'X', exe: '/x.exe' })).rejects.toThrow();
    expect(new Uint8Array(await readFile(file))).toEqual(new Uint8Array([0x07, 0x00, 0xff]));
  });

  test('keeps a backup of the previous file', async () => {
    const dir = await tempDir();
    const file = join(dir, 'shortcuts.vdf');
    await writeFile(file, encodeVdf(sampleRoot()));
    await upsertShortcut(file, { name: 'Backup Check', exe: '/g/backup.exe' });
    expect(existsSync(`${file}.rindeck.bak`)).toBe(true);
  });
});

describe('artwork', () => {
  const imageBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  function fakeFetch(status = 200) {
    const calls = [];
    const impl = async (url) => {
      calls.push(String(url));
      if (String(url).includes('missing')) return new Response('nope', { status: 404 });
      return new Response(status === 200 ? imageBytes : 'bad', { status });
    };
    return { impl, calls };
  }

  test('writes each slot under the name Steam expects', async () => {
    const dir = await tempDir();
    const { impl, calls } = fakeFetch();
    const result = await installArtwork({
      gridDir: dir,
      appid: 620,
      urls: { cover: 'https://c/cover.jpg', header: 'https://c/header.jpg', hero: 'https://c/hero.jpg', logo: 'https://c/logo.png' },
      fetchImpl: impl,
    });
    expect(result.written.sort()).toEqual(['620.jpg', '620_grid.jpg', '620_hero.jpg', '620_logo.png']);
    expect(result.failed).toEqual([]);
    expect(calls).toHaveLength(4);
    expect(new Uint8Array(await readFile(join(dir, '620_grid.jpg')))).toEqual(imageBytes);
  });

  test('a failing slot does not block the others', async () => {
    const dir = await tempDir();
    const { impl } = fakeFetch();
    const result = await installArtwork({
      gridDir: dir,
      appid: 7,
      urls: { cover: 'https://c/missing.jpg', header: 'https://c/header.jpg' },
      fetchImpl: impl,
    });
    expect(result.written).toEqual(['7.jpg']);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].slot).toBe('cover');
  });

  test('skips slots with no url', async () => {
    const dir = await tempDir();
    const { impl, calls } = fakeFetch();
    const result = await installArtwork({ gridDir: dir, appid: 9, urls: { cover: 'https://c/c.jpg' }, fetchImpl: impl });
    expect(calls).toHaveLength(1);
    expect(result.written).toEqual(['9_grid.jpg']);
  });
});

describe('steam service', () => {
  async function fakeSteam() {
    const root = await tempDir('rindeck-root-');
    const configDir = join(root, 'userdata', '12345678', 'config');
    await mkdir(join(configDir, 'grid'), { recursive: true });
    await writeFile(join(configDir, 'shortcuts.vdf'), encodeVdf(sampleRoot()));
    return { root, configDir };
  }

  test('findSteamRoot honours an explicit override', async () => {
    const { root } = await fakeSteam();
    expect(findSteamRoot(root)).toBe(root);
    expect(findSteamRoot('/nonexistent/steam')).toBeNull();
  });

  test('status reports the account, shortcut count and grid dir', async () => {
    const { root, configDir } = await fakeSteam();
    const status = await new SteamService({ rootOverride: root }).status();
    expect(status.installed).toBe(true);
    expect(status.account).toBe('12345678');
    expect(status.shortcutCount).toBe(1);
    expect(status.gridDir).toBe(join(configDir, 'grid'));
  });

  test('addGame writes the shortcut and installs artwork', async () => {
    const { root, configDir } = await fakeSteam();
    const service = new SteamService({ rootOverride: root, fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4])) });
    const result = await service.addGame({
      name: 'Portal 2',
      exe: '/games/portal2/portal2.exe',
      artwork: { cover: 'https://cdn/cover.jpg', header: 'https://cdn/header.jpg' },
    });
    expect(result.ok).toBe(true);
    expect(result.action).toBe('added');
    expect(result.artwork.written.sort()).toEqual([`${result.appid}.jpg`, `${result.appid}_grid.jpg`]);
    expect(existsSync(join(configDir, 'grid', `${result.appid}_grid.jpg`))).toBe(true);
    expect((await service.list()).map((record) => record.name)).toContain('Portal 2');
  });

  test('addGame without Steam fails cleanly instead of throwing', async () => {
    const service = new SteamService({ rootOverride: '/definitely/not/steam' });
    const result = await service.addGame({ name: 'X', exe: '/x.exe' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not found/i);
  });

  test('findLaunchExe prefers the exe named like the folder', async () => {
    const dir = await tempDir('rindeck-game-');
    await mkdir(join(dir, 'Redist'), { recursive: true });
    await writeFile(join(dir, 'unins000.exe'), Buffer.alloc(200_000, 1));
    await writeFile(join(dir, 'Redist', 'vcredist_x64.exe'), Buffer.alloc(400_000, 1));
    await writeFile(join(dir, 'GameName.exe'), Buffer.alloc(120_000, 1));
    const exe = await new SteamService().findLaunchExe(dir);
    expect(exe).toBe(join(dir, 'GameName.exe'));
  });

  test('findLaunchExe returns null for a folder with no plausible exe', async () => {
    const dir = await tempDir('rindeck-empty-');
    await writeFile(join(dir, 'readme.txt'), 'nothing here');
    expect(await new SteamService().findLaunchExe(dir)).toBeNull();
  });
});

describe('store title matching', () => {
  test('strips forum decoration, tags anywhere, and version tails', () => {
    expect(normalizeTitle('[Info] Portal 2')).toBe('Portal 2');
    expect(normalizeTitle('Skull & Bones [Online Only] [NOT CRACKED]')).toBe('Skull & Bones');
    expect(normalizeTitle('Football Manager 27 [NOT CRACKED / HYPERVISOR PLAYABLE]')).toBe('Football Manager 27');
    expect(normalizeTitle('Elden Ring v1.10.1')).toBe('Elden Ring');
  });

  test('keeps the literal title first and translates numerals after it', () => {
    expect(searchTerms("Baldur's Gate III")).toEqual(["Baldur's Gate III", "Baldur's Gate 3"]);
    expect(searchTerms('Hades')).toEqual(['Hades']);
  });

  test('splits bundles and subtitles into fallback terms', () => {
    expect(searchTerms('Shank 1 + Shank 2')).toContain('Shank 1');
    expect(searchTerms('Crimson Banner: The War of Liberation')).toContain('Crimson Banner');
    expect(searchTerms('UTOPIA 9 - A Volatile Vacation')).toContain('UTOPIA 9');
  });

  test('returns nothing for a title that is only decoration', () => {
    expect(searchTerms('[Info]')).toEqual([]);
  });
});
