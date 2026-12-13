import { describe, expect, test } from 'bun:test';

import { TOOL_DEFINITIONS, chooseMirror, createAgentTools, pickBest } from '../src/core/agent/tools.js';

type Added = Record<string, unknown>;

function fakes(overrides: Record<string, unknown> = {}) {
  const added: Added[] = [];
  const searched: Array<{ query: string; options: unknown }> = [];
  const notes: unknown[] = [];
  const baseSession = {
    async search(query: string, options: unknown = {}) {
      searched.push({ query, options });
      return {
        total: 2,
        attempts: 1,
        topics: [
          { id: 11, forumId: 10, title: '[Info] Terran Dawn', replies: 5, lastPostDate: 'Monday', url: 'https://cs.rin.ru/forum/viewtopic.php?f=10&t=11' },
          { id: 12, forumId: 22, title: 'Terran Dawn - Steam files', replies: 9, lastPostDate: 'Tuesday', url: 'https://cs.rin.ru/forum/viewtopic.php?f=22&t=12' },
        ],
      };
    },
    async topic(id: number, options: unknown = {}) {
      return {
        id,
        forumId: 22,
        title: 'Terran Dawn',
        label: 'Info',
        posts: [
          {
            author: 'titeuf',
            posted: 'x',
            subject: 'Mirror 1',
            text: 'Mirror 1 filecrypt link',
            links: [
              { url: 'https://filecrypt.cc/Container/A3A2.html', kind: 'container', service: 'filecrypt.cc' },
              { url: 'https://pixeldrain.com/api/file/abc?download', kind: 'file', service: 'pixeldrain.com' },
            ],
          },
        ],
        ...(options as Record<string, unknown>),
      };
    },
  };
  // An override replaces the stubbed methods rather than the whole object, so a
  // test can swap one behaviour and keep the rest of the fixture.
  const session = { ...baseSession, ...((overrides.session as object) ?? {}) };
  const downloads = {
    add(input: Added) {
      added.push(input);
      return { id: 'dl-1', filename: input.filename ?? '', dir: input.dir };
    },
  };
  const resolver = {
    async inspect(url: string) {
      if (url.includes('direct')) {
        return { ok: true, url, kind: 'direct', status: 200, filename: 'g.7z', size: 10, contentType: 'application/octet-stream', direct: true };
      }
      return { ok: true, url, kind: 'protected', status: 403, filename: null, size: null, contentType: 'text/html', direct: false };
    },
    async resolveContainer(url: string) {
      return {
        ok: true,
        url,
        via: 'browser',
        encrypted: false,
        unlocked: true,
        text: 'Mirror 1 pixeldrain',
        links: [{ url: 'https://pixeldrain.com/api/file/abc?download', kind: 'file', service: 'pixeldrain.com' }],
        needsUserAction: false,
      };
    },
    async resolvePaste(url: string) {
      return { ok: false, url, via: 'browser', encrypted: true, unlocked: false, text: null, links: [], needsUserAction: true, error: 'password required' };
    },
    ...overrides,
  };
  const tools = createAgentTools({
    session,
    resolver,
    downloads,
    installDir: () => 'C:\\Games',
    emit: (note) => notes.push(note),
  });
  return { tools, added, searched, notes, session, resolver, downloads };
}

describe('tool surface', () => {
  test('every definition has a name, description and object schema', () => {
    expect(TOOL_DEFINITIONS.length).toBeGreaterThanOrEqual(7);
    for (const def of TOOL_DEFINITIONS) {
      expect(def.type).toBe('function');
      expect(typeof def.function.name).toBe('string');
      expect(def.function.description.length).toBeGreaterThan(20);
      expect(def.function.parameters.type).toBe('object');
    }
    const names = TOOL_DEFINITIONS.map((d) => d.function.name);
    expect(names).toContain('start_download');
    expect(names).toContain('resolve_source');
  });
});

describe('execute', () => {
  test('search_games hits the session and keeps game-looking titles', async () => {
    const { tools, searched } = fakes();
    const out = await tools.execute('search_games', { query: 'terran dawn' });
    expect(searched[0].query).toBe('terran dawn');
    expect(out.results.length).toBe(2);
    expect(out.results[0].topicId).toBe(11);
    expect(out.hint).toContain('open_thread');
  });

  // The live model called this tool as {"game":"Portal 2"}, which searched for
  // nothing and returned total 0 — indistinguishable from a real dead end, so it
  // kept rephrasing. Both spellings now reach the same search, and a genuinely
  // empty title is refused instead of answered.
  test('the search tools take the argument names the model actually uses', async () => {
    const { tools, searched } = fakes();
    const aliased = await tools.execute('search_forum_for_game_files', { game: 'terran dawn' });
    expect(searched.at(-1)?.query).toBe('terran dawn');
    expect(aliased.ok).toBe(true);
    expect(aliased.results.length).toBe(1);
    expect(aliased.results[0].forumId).toBe(22);

    const titled = await tools.execute('search_games', { title: 'terran dawn' });
    expect(searched.at(-1)?.query).toBe('terran dawn');
    expect(titled.ok).toBe(true);

    const empty = await tools.execute('search_forum_for_game_files', { query: '   ' });
    expect(empty.ok).toBe(false);
    expect(empty.error).toContain('empty');
    expect(empty.next).toContain('query');
  });

  test('open_thread names the resolve_source call for the paste it found', async () => {
    // The live board's SCS threads carry PrivateBin pastes in the post body, and
    // a small model reads "truncated text" as "truncated link" and stops. The
    // tool has to hand it the exact call, with the URL the parser kept whole.
    const paste = 'https://privatebin.rinuploads.org/?4365554ed1596a64#4jbd88kEAUN38nJWsqoA4x4AksFmRKDEqYRpHiVu6LMm';
    const { tools } = fakes({
      session: {
        async topic(id: number) {
          return {
            id,
            forumId: 22,
            title: 'SCS - online Portal Series',
            label: '',
            posts: [
              {
                author: 'SCS God',
                posted: 'x',
                subject: '',
                text: 'Mirror 1 → privatebin link | Portal 2 build 8551890',
                links: [{ url: paste, kind: 'paste', service: 'privatebin' }],
              },
            ],
          };
        },
      },
    });
    const out = await tools.execute('open_thread', { topicId: 59238, forumId: 22 });
    expect(out.pastes).toEqual([{ url: paste, service: 'privatebin' }]);
    expect(out.hint).toContain('resolve_source');
    expect(out.hint).toContain(paste);
    expect(out.note).toContain('complete');
  });

  test('search_forum_for_game_files ranks the query words above board noise', async () => {
    // Exactly what the live board returns for "Witcher 3": the phpBB order puts an
    // unrelated thread sharing the numeral first.
    const noisy = {
      async search() {
        return {
          total: 3,
          attempts: 1,
          topics: [
            { id: 90, forumId: 22, title: 'SCS - online Transport Fever 3 [19.11.2026]', replies: 40, lastPostDate: 'x', url: 'u90' },
            { id: 91, forumId: 22, title: 'SCS - online Wild West Pioneers [11.12.2026]', replies: 30, lastPostDate: 'x', url: 'u91' },
            { id: 92, forumId: 22, title: 'SCS - online The Witcher Series [29.09.2026]', replies: 2, lastPostDate: 'x', url: 'u92' },
          ],
        };
      },
    };
    const { tools } = fakes({ session: noisy });
    const out = await tools.execute('search_forum_for_game_files', { query: 'Witcher 3' });
    expect(out.results[0].topicId).toBe(92);
    expect(out.results.some((r: { topicId: number }) => r.topicId === 90)).toBe(false);
  });

  test('search_forum_for_game_files scopes to forum 22', async () => {
    const { tools, searched } = fakes();
    const out = await tools.execute('search_forum_for_game_files', { query: 'terran dawn' });
    expect(searched[0].options).toEqual({ forumId: 22 });
    expect(out.forum).toBe('Steam Content Sharing');
    expect(out.results[0].topicId).toBe(12);
  });

  test('aliases resolve to the real tool', async () => {
    const { tools, searched } = fakes();
    const out = await tools.execute('search_forum', { query: 'portal' });
    expect(searched.length).toBe(1);
    expect(out.ok).toBe(true);
  });

  test('an unknown name lists the valid ones', async () => {
    const { tools } = fakes();
    const out = await tools.execute('teleport', {});
    expect(out.ok).toBe(false);
    expect(out.error).toContain('Valid tools');
    expect(out.error).toContain('search_games');
  });

  test('resolve_source reads a container through the resolver', async () => {
    const { tools } = fakes();
    const out = await tools.execute('resolve_source', { url: 'https://filecrypt.cc/Container/A3A2.html' });
    expect(out.resolved).toBe('filecrypt-container');
    expect(out.fileCandidates[0].url).toContain('pixeldrain');
    expect(out.next).toContain('start_download');
  });

  test('resolve_source passes a needsUserAction failure through', async () => {
    const { tools } = fakes();
    const out = await tools.execute('resolve_source', {
      url: 'https://privatebin.rinuploads.org/?0123456789abcdef#abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH',
    });
    expect(out.ok).toBe(false);
    expect(out.needsUserAction).toBe(true);
  });

  test('start_download refuses a host landing page and names browser_download', async () => {
    // The fixture resolver answers 403 text/html for anything that is not a
    // direct file, which is exactly a vikingfile/rootz page.
    const { tools, added } = fakes();
    const out = await tools.execute('start_download', { url: 'https://vikingfile.com/f/DfQPNNkv2i' });
    expect(out.ok).toBe(false);
    expect(out.next).toContain('browser_download');
    expect(added.length).toBe(0);
  });

  test('browser_download queues the file the host page starts', async () => {
    const { tools, added } = fakes({
      captureHost: async (url: string) => ({
        ok: true,
        url,
        file: 'https://vikingfile.com/dl/abc?token=1',
        filename: 'Witcher.3.GOTY.rar',
        ms: 4200,
        needsUserAction: false,
        error: null,
      }),
    });
    const out = await tools.execute('browser_download', {
      url: 'https://vikingfile.com/f/DfQPNNkv2i',
      title: 'The Witcher 3',
    });
    expect(out.ok).toBe(true);
    expect(out.queued).toBe(1);
    expect(out.filename).toBe('Witcher.3.GOTY.rar');
    expect(added[0].url).toBe('https://vikingfile.com/dl/abc?token=1');
    expect((added[0].headers as Record<string, string>).referer).toBe('https://vikingfile.com/f/DfQPNNkv2i');
  });

  test('browser_download hands the page back to the user when nothing starts', async () => {
    const { tools, added } = fakes({
      captureHost: async (url: string) => ({
        ok: false,
        url,
        file: null,
        filename: null,
        ms: 180000,
        needsUserAction: true,
        error: 'no download started before the window timed out',
      }),
    });
    const out = await tools.execute('browser_download', { url: 'https://www.rootz.so/d/2YTUu' });
    expect(out.ok).toBe(false);
    expect(out.needsUserAction).toBe(true);
    expect(out.next).toContain('open https://www.rootz.so/d/2YTUu');
    expect(added.length).toBe(0);
  });

  test('inspect_source names the next call so the model stops repeating itself', async () => {
    const { tools } = fakes();
    const direct = await tools.execute('inspect_source', { url: 'https://pixeldrain.com/api/file/direct' });
    expect(direct.next).toContain('start_download');
    const protectedPage = await tools.execute('inspect_source', { url: 'https://filecrypt.cc/x' });
    expect(protectedPage.next).toContain('resolve_source');
  });

  test('start_download writes into the configured install directory', async () => {
    const { tools, added } = fakes();
    const out = await tools.execute('start_download', { url: 'https://h/x.7z', filename: 'x.7z' });
    expect(out.ok).toBe(true);
    expect(added[0].dir).toBe('C:\\Games');
    expect(added[0].filename).toBe('x.7z');
  });

  test('a repeated call replays its result instead of re-fetching it', async () => {
    const { tools, searched } = fakes();
    const first = await tools.execute('search_games', { query: 'terran dawn' });
    const again = await tools.execute('search_games', { query: 'terran dawn' });
    expect(searched.length).toBe(1);
    expect(first.repeat).toBeUndefined();
    expect(again.repeat).toBe(true);
    expect(again.note).toContain('identical call');
    expect(again.results.length).toBe(first.results.length);
  });

  test('a failed call is not memoised, so a cleared captcha can be retried', async () => {
    let attempt = 0;
    const { tools } = fakes({
      resolveContainer: async (url: string) => {
        attempt += 1;
        if (attempt === 1) {
          return { ok: false, url, via: 'browser', encrypted: false, unlocked: false, text: null, links: [], needsUserAction: true, blocked: 'captcha', error: 'captcha wall' };
        }
        return {
          ok: true,
          url,
          via: 'browser',
          encrypted: false,
          unlocked: true,
          text: 'Mirror 1 pixeldrain',
          links: [{ url: 'https://pixeldrain.com/api/file/abc?download', kind: 'file', service: 'pixeldrain.com' }],
          needsUserAction: false,
        };
      },
    });
    const container = 'https://filecrypt.cc/Container/ABC.html';
    const blocked = await tools.execute('resolve_source', { url: container });
    expect(blocked.ok).toBe(false);
    const retried = await tools.execute('resolve_source', { url: container });
    expect(retried.ok).toBe(true);
    expect(retried.repeat).toBeUndefined();
    expect(attempt).toBe(2);
  });

  test('different arguments are not memoised', async () => {
    const { tools, searched } = fakes();
    await tools.execute('search_games', { query: 'terran dawn' });
    await tools.execute('search_games', { query: 'terran dusk' });
    expect(searched.length).toBe(2);
  });

  test('open_container always re-runs, because the captcha may be cleared now', async () => {
    let calls = 0;
    const { tools } = fakes({
      async resolveContainerInteractive(url: string) {
        calls += 1;
        return {
          ok: true,
          url,
          via: 'manual',
          landedOn: null,
          text: '',
          links: [{ url: 'https://pixeldrain.com/api/file/abc?download', kind: 'file', service: 'pixeldrain.com' }],
          needsUserAction: false,
        };
      },
    });
    const url = 'https://filecrypt.cc/Container/A3A2.html';
    await tools.execute('open_container', { url });
    await tools.execute('open_container', { url });
    expect(calls).toBe(2);
  });

  test('start_download resolves a container url into its file candidates', async () => {
    const { tools, added } = fakes();
    const out = await tools.execute('start_download', {
      url: 'https://filecrypt.cc/Container/A3A2.html',
      title: 'Terran Dawn',
    });
    expect(out.ok).toBe(true);
    expect(out.resolvedVia).toBe('filecrypt.cc');
    expect(added.length).toBe(1);
    expect(String(added[0].url)).toContain('pixeldrain');
    expect(added[0].title).toBe('Terran Dawn');
  });

  test('start_download reports a captcha-blocked container instead of queueing it', async () => {
    const { tools, added } = fakes({
      async resolveContainer() {
        return { ok: false, url: 'x', via: 'browser', text: null, links: [], blocked: 'captcha', error: 'captcha wall', needsUserAction: true };
      },
    });
    const out = await tools.execute('start_download', { url: 'https://filecrypt.cc/Container/A3A2.html' });
    expect(out.ok).toBe(false);
    expect(out.blocked).toBe('captcha');
    expect(out.next).toContain('open_container');
    expect(added.length).toBe(0);
  });

  test('start_download refuses when no install directory is set', async () => {
    const added: Added[] = [];
    const tools = createAgentTools({
      session: fakes().session,
      resolver: fakes().resolver,
      downloads: { add: (i: Added) => added.push(i) },
      installDir: '',
    });
    const out = await tools.execute('start_download', { url: 'https://h/x.7z' });
    expect(out.ok).toBe(false);
    expect(added.length).toBe(0);
  });

  test('a throwing tool returns an error value instead of rejecting', async () => {
    const broken = fakes({
      async resolveContainer() {
        throw new Error('browser engine crashed');
      },
    });
    const out = await broken.tools.execute('resolve_source', { url: 'https://filecrypt.cc/Container/x.html' });
    expect(out.ok).toBe(false);
    expect(out.error).toContain('browser engine crashed');
  });

  test('report emits a note for the UI', async () => {
    const { tools, notes } = fakes();
    const out = await tools.execute('report', { message: 'Mirror found, password cs.rin.ru' });
    expect(out.ok).toBe(true);
    expect(notes).toEqual([{ type: 'note', message: 'Mirror found, password cs.rin.ru' }]);
  });
});

describe('pickBest', () => {
  test('prefers the plain [Info] thread over a sequel or a series hub', () => {
    const list = [
      { id: 1, forumId: 10, title: 'Hades II', replies: 619 },
      { id: 2, forumId: 10, title: '[Info] Hades', replies: 12 },
      { id: 3, forumId: 22, title: 'SCS - online Hades Series', replies: 300 },
    ];
    expect(pickBest(list).id).toBe(2);
  });

  test('drops the sequel when no plain thread exists', () => {
    const list = [
      { id: 4, forumId: 10, title: 'Hades II', replies: 619 },
      { id: 5, forumId: 22, title: 'SCS - Hades II', replies: 4 },
    ];
    expect(pickBest(list).id).toBe(4);
  });
});

describe('chooseMirror', () => {
  test('keeps one host and every part of that archive', () => {
    const files = [
      { url: 'https://pixeldrain.com/api/file/a/Hades.part1.7z', kind: 'file' },
      { url: 'https://pixeldrain.com/api/file/b/Hades.part2.7z', kind: 'file' },
      { url: 'https://1fichier.com/?aaa', kind: 'host' },
      { url: 'https://buzzheavier.com/xyz', kind: 'host' },
    ];
    const picked = chooseMirror(files);
    expect(picked.length).toBe(2);
    expect(picked.every((f) => f.url.includes('pixeldrain'))).toBe(true);
  });

  test('a preferred host wins even when another lists more parts', () => {
    const files = [
      { url: 'https://pixeldrain.com/api/file/a/Hades.part1.7z' },
      { url: 'https://1fichier.com/?a', filename: 'Hades.part1.rar' },
      { url: 'https://1fichier.com/?b', filename: 'Hades.part2.rar' },
      { url: 'https://1fichier.com/?c', filename: 'Hades.part3.rar' },
    ];
    expect(chooseMirror(files, 'pixeldrain.com')[0].url).toContain('pixeldrain');
  });

  test('duplicate links on one host collapse', () => {
    const files = [
      { url: 'https://gofile.io/d/x' },
      { url: 'https://gofile.io/d/x' },
      { url: 'https://gofile.io/d/y' },
    ];
    expect(chooseMirror(files).length).toBe(2);
  });
});
