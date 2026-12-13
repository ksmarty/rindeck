// Forum + Steam artwork service for the Bun side. Keeps one authenticated
// session, caches responses briefly, and enriches topic lists with cover art so
// the TV grid has something to show immediately.
import { RinSession } from '../core/rin/session.js';
import { SteamArtService } from '../core/steam/art.js';
import type { ForumCategory, TopicDetail, TopicPage, Topic, Artwork, Settings } from '../shared/types.ts';
import { parseIndex } from '../core/rin/parse.js';
import { normalizeTitle } from '../core/steam/art.js';

type ParsedTopics = { forumName: string; topics: Topic[]; pagination: { total?: number | null } };
type ParsedSearch = { total?: number | null; topics: Topic[] };

export class BrowseService {
  readonly session: RinSession;
  readonly art: SteamArtService;
  private categories: ForumCategory[] | null = null;
  private categoryFetchedAt = 0;
  private readonly artCache = new Map<string, Artwork | null>();
  private loginState: { username: string | null; error?: string } = { username: null };

  constructor(settings: Settings) {
    this.session = new RinSession();
    this.art = new SteamArtService({ cachePath: null });
    void settings;
  }

  async ensureSession(): Promise<void> {
    await this.session.ensureSession();
  }

  /** The session returns a richer object once you are logged in; the UI only needs the name. */
  private whoamiOf(result: unknown): string | null {
    if (typeof result === 'string') return result;
    if (result && typeof result === 'object' && 'username' in result) {
      const name = (result as { username?: string | null }).username;
      return typeof name === 'string' ? name : null;
    }
    return null;
  }

  async login(username: string, password: string, force = false): Promise<{ ok: boolean; username: string | null; error?: string }> {
    const result = (await this.session.login(username, password, { force })) as { ok: boolean; error?: string };
    if (!result.ok) {
      this.loginState = { username: null, error: result.error };
      return { ok: false, username: null, error: result.error };
    }
    const who = this.whoamiOf(await this.session.whoami());
    this.loginState = { username: who };
    return { ok: true, username: who };
  }

  status(): { ready: boolean; username: string | null; error?: string } {
    return { ready: true, username: this.loginState.username, error: this.loginState.error };
  }

  async forums(): Promise<{ categories: ForumCategory[] }> {
    const fresh = Date.now() - this.categoryFetchedAt < 10 * 60 * 1000;
    if (this.categories && fresh) return { categories: this.categories };
    const html = await this.session.index();
    const parsed = parseIndex(html);
    this.categories = parsed.categories as ForumCategory[];
    this.categoryFetchedAt = Date.now();
    return { categories: this.categories };
  }

  /** Public entry for the renderer's own card decoration pass. */
  async artForTitles(titles: string[]): Promise<Record<string, Artwork | null>> {
    const clean = titles.map((t) => normalizeTitle(t)).filter((t) => t.length > 0);
    if (!clean.length) return {};
    return this.artFor([...new Set(clean)]);
  }

  private async artFor(titles: string[]): Promise<Record<string, Artwork | null>> {
    const out: Record<string, Artwork | null> = {};
    const pending = titles.filter((t) => !this.artCache.has(t)).slice(0, 40);
    await Promise.all(
      pending.map(async (title) => {
        this.artCache.set(title, (await this.art.lookup(title)) as Artwork | null);
      }),
    );
    for (const title of titles) out[title] = this.artCache.get(title) ?? null;
    return out;
  }

  async topics(forumId: number, start = 0): Promise<TopicPage> {
    const html = await this.session.forum(forumId, { start });
    const { parseTopics } = await import('../core/rin/parse.js');
    const parsed = parseTopics(html) as unknown as ParsedTopics;
    const titles = parsed.topics.map((t) => t.title);
    const art = await this.artFor(titles);
    return {
      topics: parsed.topics.map((t) => ({ ...t, art: art[t.title] ?? null })),
      forumName: parsed.forumName,
      forumId,
      start,
      total: parsed.pagination?.total ?? null,
      art,
    };
  }

  async search(query: string, forumId: number | null = null): Promise<TopicPage> {
    const html = await this.session.search(query, (forumId ? ({ forumId } as unknown as { forumId?: null }) : {}));
    const { parseSearchResults } = await import('../core/rin/parse.js');
    const parsed = parseSearchResults(html) as unknown as ParsedSearch;
    const titles = parsed.topics.map((t) => t.title);
    const art = await this.artFor(titles);
    return {
      topics: parsed.topics.map((t) => ({ ...t, art: art[t.title] ?? null })),
      forumName: 'Search',
      forumId,
      start: 0,
      total: parsed.total ?? null,
      query,
      art,
    };
  }

  async topic(topicId: number, forumId: number | null = null): Promise<TopicDetail> {
    const html = await this.session.topic(topicId, { forumId } as unknown as { start?: number });
    const { parseTopic } = await import('../core/rin/parse.js');
    const parsed = parseTopic(html) as unknown as { title: string; label: string | null; posts: TopicDetail['posts'] };
    const art = (await this.art.lookup(parsed.title)) as Artwork | null;
    return {
      id: topicId,
      forumId,
      title: parsed.title,
      label: parsed.label as string,
      url: `https://cs.rin.ru/forum/viewtopic.php?f=${forumId ?? 10}&t=${topicId}`,
      posts: parsed.posts,
      art,
    };
  }
}
