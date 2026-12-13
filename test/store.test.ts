// Settings persistence: defaults, merging, atomicity, and survival of a
// corrupt file. The store is deliberately free of the native runtime, so this
// runs under plain `bun test`.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsStore, platformDirs } from '../src/bun/store.ts';

function tempStore(downloads = '/downloads') {
  const dir = mkdtempSync(join(tmpdir(), 'rindeck-settings-'));
  return { dir, store: new SettingsStore(dir, downloads) };
}

describe('defaults', () => {
  test('a fresh install points at the free Go endpoint', () => {
    const { store } = tempStore();
    const settings = store.get();
    expect(settings.agent.baseUrl).toBe('https://opencode.ai/inference/go/openai/v1');
    expect(settings.agent.model).toBe('subq-savant-1.4-free');
    expect(settings.agent.maxSteps).toBe(14);
    expect(settings.ui.fullscreen).toBe(true);
  });

  test('the install dir defaults under the downloads folder', () => {
    const { store } = tempStore('/home/tv/Downloads');
    expect(store.get().installDir).toBe(join('/home/tv/Downloads', 'RinDeck Games'));
  });

  test('platformDirs always yields absolute paths', () => {
    const dirs = platformDirs();
    expect(dirs.appData.startsWith('/') || /^[A-Za-z]:/.test(dirs.appData)).toBe(true);
    expect(dirs.downloads.endsWith('Downloads')).toBe(true);
  });
});

describe('save', () => {
  test('writes the file and returns the merged view', () => {
    const { dir, store } = tempStore();
    const saved = store.save({ installDir: 'D:\\Games\\RinDeck' });
    expect(saved.installDir).toBe('D:\\Games\\RinDeck');
    expect(store.get().installDir).toBe('D:\\Games\\RinDeck');
    const onDisk = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    expect(onDisk.installDir).toBe('D:\\Games\\RinDeck');
  });

  test('nested settings merge instead of replacing the section', () => {
    const { store } = tempStore();
    store.save({ agent: { apiKey: 'oc_sk_test' } as never });
    const settings = store.get();
    expect(settings.agent.apiKey).toBe('oc_sk_test');
    expect(settings.agent.model).toBe('subq-savant-1.4-free');
    expect(settings.agent.baseUrl).toContain('/go/openai/v1');
  });

  test('an undefined value does not erase a stored one', () => {
    const { store } = tempStore();
    store.save({ lastForumId: 29 });
    store.save({ lastForumId: undefined as never });
    expect(store.get().lastForumId).toBe(29);
  });

  test('reads back what an earlier run wrote', () => {
    const { dir } = tempStore();
    const first = new SettingsStore(dir, '/downloads');
    first.save({ installDir: '/games', ui: { theme: 'noir' } as never });
    const second = new SettingsStore(dir, '/downloads');
    expect(second.get().installDir).toBe('/games');
    expect(second.get().ui.theme).toBe('noir');
    expect(second.get().ui.cardsPerRow).toBe(5);
  });

  test('no temp file is left behind', () => {
    const { dir, store } = tempStore();
    store.save({ installDir: '/games' });
    expect(existsSync(join(dir, 'settings.json.tmp'))).toBe(false);
  });

  test('a corrupt file falls back to defaults instead of throwing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rindeck-corrupt-'));
    writeFileSync(join(dir, 'settings.json'), '{ not json at all', 'utf8');
    const store = new SettingsStore(dir, '/downloads');
    expect(store.get().agent.model).toBe('subq-savant-1.4-free');
    expect(store.get().installDir).toBe(join('/downloads', 'RinDeck Games'));
  });

  test('get() hands out a copy, so a caller cannot mutate stored state', () => {
    const { store } = tempStore();
    const settings = store.get();
    settings.installDir = '/hacked';
    expect(store.get().installDir).not.toBe('/hacked');
  });

  test('pathFor keeps files inside the app data dir', () => {
    const { dir, store } = tempStore();
    expect(store.pathFor('downloads.json')).toBe(join(dir, 'downloads.json'));
  });
});
