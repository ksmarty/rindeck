import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DownloadManager,
  filenameFromResponse,
  formatBytes,
  sanitizeFilename,
} from '../src/core/net/downloader.js';

const SIZE = 512 * 1024;

function payload(): Uint8Array {
  const bytes = new Uint8Array(SIZE);
  for (let i = 0; i < SIZE; i += 1) bytes[i] = (i * 7) % 256;
  return bytes;
}

describe('names and sizes', () => {
  test('sanitizeFilename strips separators and reserved characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\windows\\system32\\evil.dll')).toBe('evil.dll');
    expect(sanitizeFilename('a/b/c.zip')).toBe('c.zip');
    expect(sanitizeFilename('Game: Part 1?.rar')).toBe('Game_ Part 1_.rar');
    expect(sanitizeFilename('   ')).toBe('download.bin');
  });

  test('filenameFromResponse prefers content-disposition', () => {
    expect(
      filenameFromResponse({
        url: 'https://host/x/y',
        contentDisposition: 'attachment; filename="Game.part1.rar"',
        contentType: 'application/x-rar-compressed',
      }),
    ).toBe('Game.part1.rar');
  });

  test('filenameFromResponse falls back to the URL path', () => {
    expect(
      filenameFromResponse({
        url: 'https://host/files/Game.part2.rar',
        contentDisposition: null,
        contentType: 'application/octet-stream',
      }),
    ).toBe('Game.part2.rar');
  });

  test('formatBytes is stable across units', () => {
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});

describe('DownloadManager against a real server', () => {
  let server: ReturnType<typeof Bun.serve>;
  let dir: string;
  let manager: DownloadManager;

  beforeAll(() => {
    const body = payload();
    server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/file/Game.part1.rar') {
          const range = request.headers.get('range');
          if (range) {
            const start = Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0);
            return new Response(body.slice(start), {
              status: 206,
              headers: {
                'content-length': String(SIZE - start),
                'content-range': `bytes ${start}-${SIZE - 1}/${SIZE}`,
                'accept-ranges': 'bytes',
              },
            });
          }
          return new Response(body, {
            headers: {
              'content-length': String(SIZE),
              'content-disposition': 'attachment; filename="Game.part1.rar"',
              'accept-ranges': 'bytes',
            },
          });
        }
        if (path === '/no-range') {
          return new Response(body, { headers: { 'content-length': String(SIZE) } });
        }
        if (path === '/slow') {
          return new Response(body, {
            headers: { 'content-length': String(SIZE), 'accept-ranges': 'bytes' },
          });
        }
        if (path === '/landing/Game.rar') {
          // What clicknupload and friends answer when no browser flow ran.
          return new Response('<!doctype html><title>Download</title><button>Continue</button>', {
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('missing', { status: 404 });
      },
    });
    dir = mkdtempSync(join(tmpdir(), 'rindeck-dl-'));
    manager = new DownloadManager({ stateFile: join(dir, 'state.json'), defaultDir: dir });
  });

  afterAll(async () => {
    await manager?.shutdown();
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test('downloads a file and reports progress and completion', async () => {
    const url = `http://127.0.0.1:${server.port}/file/Game.part1.rar`;
    const item = manager.add({ url, title: 'Game' });
    expect(item.filename).toBe('Game.part1.rar');

    const progress: number[] = [];
    const done = new Promise((resolve) => {
      manager.on('progress', (state: { id: string; received: number }) => {
        if (state.id === item.id) progress.push(state.received);
      });
      manager.once('done', resolve);
      manager.once('error', resolve);
      setTimeout(resolve, 15_000);
    });
    await done;

    const final = manager.list().find((entry: { id: string }) => entry.id === item.id);
    expect(final?.status).toBe('done');
    expect(final?.received).toBe(SIZE);
    expect(progress.length).toBeGreaterThan(0);
    const bytes = readFileSync(join(dir, 'Game.part1.rar'));
    expect(bytes.length).toBe(SIZE);
    expect(bytes[0]).toBe(0);
    expect(bytes[SIZE - 1]).toBe(((SIZE - 1) * 7) % 256);
    expect(existsSync(`${join(dir, 'Game.part1.rar')}.part`)).toBe(false);
  });

  test('resumes a partial file with a Range request', async () => {
    const url = `http://127.0.0.1:${server.port}/no-range?x=resume`;
    const item = manager.add({ url, filename: 'Resumable.bin', title: 'Resumable' });
    const half = payload().slice(0, SIZE / 2);
    writeFileSync(join(dir, 'Resumable.bin.part'), half);
    manager.pause(item.id);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(manager.list().find((e: { id: string }) => e.id === item.id)?.status).toBe('paused');
    const resumed = manager.resume(item.id);
    expect(resumed).not.toBeNull();

    const done = new Promise((resolve) => {
      manager.once('done', resolve);
      manager.once('error', resolve);
      setTimeout(resolve, 15_000);
    });
    await done;
    const bytes = readFileSync(join(dir, 'Resumable.bin'));
    expect(bytes.length).toBe(SIZE);
    expect(bytes[SIZE - 1]).toBe(((SIZE - 1) * 7) % 256);
  });

  test('a 404 lands in error state with the status attached', async () => {
    const item = manager.add({ url: `http://127.0.0.1:${server.port}/missing` });
    const settled = new Promise((resolve) => {
      manager.once('error', resolve);
      manager.once('done', resolve);
      setTimeout(resolve, 10_000);
    });
    const event = await settled;
    const entry = manager.list().find((e: { id: string }) => e.id === item.id);
    expect(entry?.status).toBe('error');
    expect(JSON.stringify(event)).toContain('404');
  });

  test('an HTML landing page fails instead of becoming a .rar', async () => {
    const item = manager.add({
      url: `http://127.0.0.1:${server.port}/landing/Game.rar`,
      filename: 'Game.rar',
      title: 'Landing',
    });
    const settled = new Promise<{ error?: string }>((resolve) => {
      manager.once('error', resolve);
      manager.once('done', () => resolve({}));
      setTimeout(resolve, 15_000);
    });
    await settled;
    const final = manager.list().find((entry: { id: string }) => entry.id === item.id);
    expect(final?.status).toBe('error');
    expect(String(final?.error ?? '')).toContain('HTML page');
    expect(existsSync(join(dir, 'Game.rar'))).toBe(false);
  });

  test('state survives a restart of the manager', async () => {
    const stateFile = join(dir, 'state.json');
    const first = new DownloadManager({ stateFile, defaultDir: dir });
    const item = first.add({
      url: `http://127.0.0.1:${server.port}/no-range?x=state`,
      filename: 'a.bin',
    });
    first.pause(item.id);
    await first.shutdown();

    const second = new DownloadManager({ stateFile, defaultDir: dir });
    await second.load();
    const restored = second.list().find((e: { id: string }) => e.id === item.id);
    expect(restored).toMatchObject({ filename: 'a.bin', status: 'paused' });
    await second.shutdown();
  });

  test('maxConcurrency bounds parallel transfers', async () => {
    const bounded = new DownloadManager({
      stateFile: join(dir, 'bounded.json'),
      defaultDir: dir,
      maxConcurrency: 1,
    });
    const urls = [1, 2, 3].map((n) => `http://127.0.0.1:${server.port}/file/Game.part1.rar?n=${n}`);
    for (const [index, url] of urls.entries()) {
      bounded.add({ url, filename: `bound-${index}.bin` });
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    const active = bounded.list().filter((e: { status: string }) => e.status === 'downloading');
    expect(active.length).toBeLessThanOrEqual(1);
    await bounded.shutdown();
  });
});
