import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import {
  SourceResolver,
  extractUrls,
  filenameFrom,
  hostOf,
  isContainerUrl,
  isFileHost,
  isMirrorEntry,
  firstMirror,
  isPasteUrl,
  isWallHost,
  linksFromText,
  mergeLinks,
} from '../src/bun/resolver.ts';

const jarStub = { header: () => '', absorb: () => {}, toJSON: () => ({}) } as never;

describe('url predicates', () => {
  test('hostOf strips www and lowercases', () => {
    expect(hostOf('https://WWW.PixelDrain.com/api/file/x')).toBe('pixeldrain.com');
    expect(hostOf('https://filecrypt.cc/Container/ABC.html')).toBe('filecrypt.cc');
  });

  test('recognises paste and container hosts', () => {
    expect(isPasteUrl('https://privatebin.rinuploads.org/?abc#key')).toBe(true);
    expect(isPasteUrl('https://privatebin.net/?xyz')).toBe(true);
    expect(isContainerUrl('https://filecrypt.cc/Container/A3A2BFCA89.html')).toBe(true);
    expect(isContainerUrl('https://filecrypt.cc/Container/A3A2BFCA89.html?x=1')).toBe(true);
    expect(isContainerUrl('https://filecrypt.cc/Container')).toBe(false);
    expect(isContainerUrl('https://example.com/Container/A.html')).toBe(false);
  });

  test('the wall is told apart from a host', () => {
    expect(isWallHost('https://filecrypt.cc/Link/805AE78900.html')).toBe(true);
    expect(isWallHost('https://duckier.com/landing')).toBe(true);
    expect(isWallHost('https://api.cutcaptcha.net/v1/api.js')).toBe(true);
    expect(isWallHost('https://pixeldrain.com/u/abc')).toBe(false);
    expect(isWallHost('https://1fichier.com/?abc')).toBe(false);
  });

  test('filecrypt mirror entries are recognised and never offered as files', () => {
    expect(isMirrorEntry('https://filecrypt.cc/Link/805AE78900.html')).toBe(true);
    expect(isMirrorEntry('https://filecrypt.cc/Container/A3A2BFCA89.html')).toBe(true);
    expect(isMirrorEntry('https://pixeldrain.com/u/abc')).toBe(false);
  });

  test('file hosts are told apart from landing pages', () => {
    expect(isFileHost('https://pixeldrain.com/api/file/abc?download')).toBe(true);
    expect(isFileHost('https://gofile.io/d/abc')).toBe(true);
    expect(isFileHost('https://1fichier.com/?abc')).toBe(true);
    expect(isFileHost('https://www.pixeldrain.com/api/file/x')).toBe(true);
    expect(isFileHost('https://buzzheavier.pro/abc')).toBe(true);
    expect(isFileHost('https://cs.rin.ru/forum/')).toBe(false);
    expect(isFileHost('https://store.steampowered.com/app/620')).toBe(false);
  });
});

describe('filenames', () => {
  test('prefers content-disposition', () => {
    expect(
      filenameFrom('https://host/x/y', 'attachment; filename="Game.part1.rar"'),
    ).toBe('Game.part1.rar');
    expect(filenameFrom('https://host/x/y', "attachment; filename*=UTF-8''Game%20Name.7z")).toBe(
      'Game Name.7z',
    );
  });

  test('falls back to the path, then to a stub', () => {
    expect(filenameFrom('https://host/files/Game.part2.rar', null)).toBe('Game.part2.rar');
    expect(filenameFrom('https://host/', null)).toBeNull();
  });

  test('rejects path traversal in a server-supplied name', () => {
    expect(filenameFrom('https://host/x', 'attachment; filename="../../etc/passwd"')).not.toContain('/');
  });
});

describe('link extraction from a container body', () => {
  const container = `
    filecrypt.cc
    Terran Dawn [12.12.2026] — Multi Hosts
    pw: cs.rin.ru
    pixeldrain  https://pixeldrain.com/api/file/abc123?download
    1fichier     https://1fichier.com/?zzz
    buzzheavier  https://buzzheavier.com/qqq
    see also https://cs.rin.ru/forum/viewtopic.php?f=22&t=162642
  `;

  test('extractUrls dedupes and stops at sentence punctuation', () => {
    const urls = extractUrls('a https://x.test/one. b https://x.test/one. c https://y.test/two?z=1&w=2');
    expect(urls).toEqual(['https://x.test/one', 'https://y.test/two?z=1&w=2']);
  });

  test('linksFromText classifies file hosts', () => {
    const links = linksFromText(container);
    expect(links.filter((l) => l.kind === 'file').length).toBe(3);
    expect(links.some((l) => hostOf(l.url) === 'cs.rin.ru')).toBe(true);
  });

  test('mergeLinks adds anchors and drops self-referencing container urls', () => {
    const links = mergeLinks(container, [
      'https://filecrypt.cc/Container/A3A2BFCA89.html',
      'https://pixeldrain.com/api/file/abc123?download',
      'https://privatebin.rinuploads.org/?abc#k',
      '',
      'mailto:x@y.z',
    ]);
    const urls = links.map((l) => l.url);
    expect(urls).toContain('https://pixeldrain.com/api/file/abc123?download');
    expect(urls).not.toContain('https://filecrypt.cc/Container/A3A2BFCA89.html');
    expect(urls.some((u) => u.startsWith('https://privatebin'))).toBe(false);
    expect(urls.some((u) => u.startsWith('mailto:'))).toBe(false);
    expect(new Set(urls).size).toBe(urls.length);
  });
});

describe('inspect over the wire', () => {
  let server: ReturnType<typeof Bun.serve>;
  let resolver: SourceResolver;

  beforeAll(() => {
    const payload = new Uint8Array(4096).map((_, i) => i % 256);
    server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/file/Game.part1.rar') {
          if (request.method === 'HEAD') {
            return new Response(null, {
              headers: {
                'content-length': String(payload.length),
                'content-type': 'application/x-rar-compressed',
                'content-disposition': 'attachment; filename="Game.part1.rar"',
              },
            });
          }
          return new Response(payload, {
            headers: {
              'content-length': String(payload.length),
              'content-disposition': 'attachment; filename="Game.part1.rar"',
            },
          });
        }
        if (path === '/no-head') return new Response('nope', { status: 405 });
        if (path === '/html') return new Response('<html>hi</html>', { headers: { 'content-type': 'text/html' } });
        return new Response('missing', { status: 404 });
      },
    });
    resolver = new SourceResolver({ jar: jarStub });
  });

  afterAll(() => {
    server.stop(true);
  });

  test('a direct file comes back with the name and size', async () => {
    const head = await resolver.inspect(`http://127.0.0.1:${server.port}/file/Game.part1.rar`);
    expect(head).toMatchObject({ kind: 'direct', status: 200, filename: 'Game.part1.rar', size: 4096 });
  });

  test('a dead link is reported as dead, not thrown', async () => {
    const head = await resolver.inspect(`http://127.0.0.1:${server.port}/gone`);
    expect(head).toMatchObject({ kind: 'dead', status: 404 });
  });

  test('an html page is protected rather than offered as a file', async () => {
    const head = await resolver.inspect(`http://127.0.0.1:${server.port}/html`);
    expect(head.kind).toBe('protected');
  });

  test('without a browser engine a container resolves to a manual step', async () => {
    const result = await resolver.resolveContainer('https://filecrypt.cc/Container/A3A2BFCA89.html');
    expect(result.ok).toBe(false);
    expect(result.needsUserAction).toBe(true);
    expect(result.error).toContain('browser');
  });

  test('a browser reader supplies the mirrors', async () => {
    const withBrowser = new SourceResolver({ jar: jarStub });
    withBrowser.attachBrowser({
      read: async (url: string) => ({
        ok: true,
        text: `filecrypt.cc\nMulti Hosts\npixeldrain https://pixeldrain.com/api/file/abc?download`,
        links: [url, 'https://gofile.io/d/zzz'],
        error: null,
      }),
    });
    const result = await withBrowser.resolveContainer('https://filecrypt.cc/Container/A3A2BFCA89.html');
    expect(result.ok).toBe(true);
    expect(result.via).toBe('browser');
    expect(result.links.filter((l) => l.kind === 'file').map((l) => hostOf(l.url))).toContain(
      'pixeldrain.com',
    );
  });

  test('a rendered container never offers filecrypt mirror buttons as candidates', async () => {
    const withBrowser = new SourceResolver({ jar: jarStub });
    withBrowser.attachBrowser({
      read: async () => ({
        ok: true,
        text: 'Filecrypt\nMulti Hosts\nPlease choose a mirror',
        links: ['https://filecrypt.cc/Link/805AE78900.html', 'https://duckier.com/landing'],
        error: null,
      }),
    });
    const result = await withBrowser.resolveContainer('https://filecrypt.cc/Container/F610213928.html');
    expect(result.ok).toBe(false);
    expect(result.needsUserAction).toBe(true);
    expect(result.blocked).toBe('captcha');
    expect(result.error).toContain('click one');
    expect(result.links).toEqual([]);
  });

  test('a cleared container hands its first /Link/ mirror to the reader', () => {
    const page = {
      href: 'https://filecrypt.cc/Container/F610213928.html',
      links: [
        'https://filecrypt.cc/Container/other.html',
        'https://duckier.com/landing',
        'https://filecrypt.cc/Link/805AE78900.html',
        'https://filecrypt.cc/Link/805AE78901.html',
      ],
    };
    expect(firstMirror(page)).toBe('https://filecrypt.cc/Link/805AE78900.html');
    expect(firstMirror({ ...page, href: 'https://pixeldrain.com/u/abc' })).toBeNull();
    expect(firstMirror({ href: page.href, links: ['https://duckier.com/landing'] })).toBeNull();
  });

  test('the interactive path returns the host the person clicked through to', async () => {
    const withBrowser = new SourceResolver({ jar: jarStub });
    const asked: Array<Record<string, unknown>> = [];
    withBrowser.attachInteractive({
      readInteractive: async (_url: string, options?: Record<string, unknown>) => {
        asked.push(options ?? {});
        return {
          ok: true,
          text: 'pixeldrain — Game.part1.rar — 4.1 GB',
          links: [],
          error: null,
          finalUrl: 'https://pixeldrain.com/u/abc123',
        };
      },
    });
    const result = await withBrowser.resolveContainerInteractive('https://filecrypt.cc/Container/F610213928.html');
    expect(asked[0]?.until).toBe('offsite');
    expect(result.ok).toBe(true);
    expect(result.via).toBe('manual');
    expect(result.landedOn).toBe('https://pixeldrain.com/u/abc123');
    expect(result.links.map((l) => hostOf(l.url))).toEqual(['pixeldrain.com']);
  });

  test('an unanswered captcha in the interactive path stays a manual step', async () => {
    const withBrowser = new SourceResolver({ jar: jarStub });
    withBrowser.attachInteractive({
      readInteractive: async () => ({
        ok: false,
        text: 'Security Check\nTo continue, please confirm you are not a robot.',
        links: [],
        error: 'the captcha is still unanswered',
        challenge: 'captcha' as const,
        finalUrl: 'https://filecrypt.cc/Container/F610213928.html',
      }),
    });
    const result = await withBrowser.resolveContainerInteractive('https://filecrypt.cc/Container/F610213928.html');
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('captcha');
    expect(result.needsUserAction).toBe(true);
    expect(result.links).toEqual([]);
  });

  test('a reader that fails produces a manual step, never a crash', async () => {
    const withBrowser = new SourceResolver({ jar: jarStub });
    withBrowser.attachBrowser({ read: async () => ({ ok: false, text: '', links: [], error: 'timeout' }) });
    const result = await withBrowser.resolveContainer('https://filecrypt.cc/Container/BAD.html');
    expect(result.ok).toBe(false);
    expect(result.needsUserAction).toBe(true);
    expect(result.error).toContain('timeout');
  });
});
