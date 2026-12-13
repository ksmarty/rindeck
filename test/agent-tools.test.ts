import { describe, expect, test } from 'bun:test';

import { TOOL_DEFINITIONS, createAgentTools } from '../src/core/agent/tools.js';

type Added = Record<string, unknown>;

function fakes(overrides: Record<string, unknown> = {}) {
  const added: Added[] = [];
  const searched: Array<{ query: string; options: unknown }> = [];
  const notes: unknown[] = [];
  const session = {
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
