// Forum + Steam artwork service for the Bun side. Keeps one authenticated
// session, caches responses briefly, and enriches topic lists with cover art so
// the TV grid has something to show immediately.
import { RinSession } from '../core/rin/session.js';
import { SteamArtService } from '../core/steam/art.js';
import type { ForumCategory, TopicDetail, TopicPage, Topic, Artwork, Settings } from '../shared/types.ts';
import { normalizeTitle } from '../core/steam/art.js';

// RinSession already hands back parsed pages; these mirror its return shapes so
// nothing runs a parser over an object a parser produced.
type ParsedTopics = { forumName: string; topics: Topic[]; pagination?: { current?: number; total?: number } };
type ParsedIndex = { categories: ForumCategory[] };
type ParsedSearch = { total?: number | null; topics: Topic[] };
type ParsedTopic = { title: string; label: string | null; posts: TopicDetail['posts']; url?: string };

// The main forum carries the site's own housekeeping next to the games: rules,
// donations, FAQ, support threads. A TV grid that opens on "Privacy policy" and
// "Donations for hosting expenses" reads as broken, and those threads never
// resolve to art, so they paint as bare tiles. Sticky is the reliable signal
// (phpBB marks announcements); the title list catches the rest.
const SERVICE_TITLE_RE =
  /^(faq\b|forum rules|donations\b|downtime\b|privacy\b|recommended download|deals\b|steaminfo\b|steam metadata|configuring games|hypervisor|tech support|how to\b|a hypervisor|rin steaminternals|site news|important\b|news\b|guide\b|tutorial\b|index\b|questions regarding|security advice|steam app request|general (?:chat|discussion)|read (?:the )?first|rules\b)/i;

/** Whether a listing row is a game release rather than forum housekeeping. */
export function isGameTopic(topic: Topic): boolean {
  if (topic.sticky === true) return false;
  const bare = topic.title.replace(/^\[[^\]]{1,24}\]\s*/, '').trim();
  if (!bare) return false;
  return !SERVICE_TITLE_RE.test(bare);
}

// RinSession's own declarations are untyped JS, so its real signatures are
// restated once here rather than cast at every call site.
type ForumSession = {
  index(): Promise<ParsedIndex>;
  forum(forumId: number, opts?: { start?: number }): Promise<ParsedTopics>;
  topic(topicId: number, opts?: { forumId?: number | null; start?: number }): Promise<ParsedTopic>;
  search(keywords: string, opts?: { forumId?: number | null }): Promise<ParsedSearch>;
};

export type BrowseOptions = { session?: RinSession; artCachePath?: string | null; steamGridDbKey?: string };

export class BrowseService {
  readonly session: RinSession;
  readonly art: SteamArtService;
  private categories: ForumCategory[] | null = null;
  private categoryFetchedAt = 0;
  private readonly forumSession: ForumSession;
  private readonly artCache = new Map<string, Artwork | null>();
  private loginState: { username: string | null; error?: string } = { username: null };
  private credentials: { username: string; password: string } | null = null;
  private loginAttempt: Promise<void> | null = null;

  constructor(_settings: Settings, options: BrowseOptions = {}) {
    this.session = options.session ?? new RinSession();
    this.forumSession = this.session as unknown as ForumSession;
    this.art = new SteamArtService({
      cachePath: options.artCachePath ?? null,
      steamGridDbKey: options.steamGridDbKey ?? '',
    });
  }

  /**
   * The SteamGridDB key changed (typed in Settings). The in-memory results
   * cached before a key existed are dropped so the next shelf fills them in.
   */
  setArtKey(key?: string | null): void {
    if (!this.art.setSteamGridDbKey(key ?? '')) return;
    this.artCache.clear();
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

  /** The saved account, kept here so any forum call can sign in on demand. */
  setCredentials(username?: string | null, password?: string | null): void {
    const user = (username ?? '').trim();
    const pass = password ?? '';
    const next = user && pass ? { username: user, password: pass } : null;
    const changed = next?.username !== this.credentials?.username || next?.password !== this.credentials?.password;
    this.credentials = next;
    if (changed) {
      this.loginState = { username: null };
      this.loginAttempt = null;
    }
  }

  private async loginNow(creds: { username: string; password: string }): Promise<void> {
    try {
      const result = await this.login(creds.username, creds.password, true);
      if (!result.ok) this.loginState = { username: null, error: result.error };
    } catch (error) {
      this.loginState = { username: null, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Every forum page behind the login wall is worth one sign-in attempt: the
   * Steam Content Sharing forum answers guests with an empty 200, which the app
   * cannot tell from "no games" and must not report as one.
   */
  private async ensureLogin(): Promise<void> {
    if (this.loginState.username) return;
    const creds = this.credentials;
    if (!creds) {
      // A session always bootstraps its challenge on the first request; the warm
      // up is only here to fail early, so a stub without it is still usable.
      await (this.session as { ensureSession?: () => Promise<unknown> }).ensureSession?.();
      return;
    }
    const attempt = this.loginAttempt ?? this.loginNow(creds);
    this.loginAttempt = attempt;
    try {
      await attempt;
    } finally {
      if (this.loginAttempt === attempt) this.loginAttempt = null;
    }
  }

  private async withLogin<T>(run: () => Promise<T>): Promise<T> {
    await this.ensureLogin();
    try {
      return await run();
    } catch (error) {
      if (!(error as { needsLogin?: boolean } | null)?.needsLogin) throw error;
      this.loginState = { username: null };
      this.loginAttempt = null;
      await this.ensureLogin();
      return run();
    }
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
    const parsed = await this.withLogin(() => this.forumSession.index());
    this.categories = parsed.categories ?? [];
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
    const pending = titles.filter((t) => !this.artCache.has(t));
    await Promise.all(
      pending.map(async (title) => {
        this.artCache.set(title, (await this.art.lookup(title)) as Artwork | null);
      }),
    );
    for (const title of titles) out[title] = this.artCache.get(title) ?? null;
    return out;
  }

  async topics(forumId: number, start = 0): Promise<TopicPage> {
    const parsed = await this.withLogin(() => this.forumSession.forum(forumId, { start }));
    const games = parsed.topics.filter(isGameTopic);
    const titles = games.map((t) => t.title);
    const art = await this.artFor(titles);
    return {
      topics: games.map((t) => ({ ...t, art: art[t.title] ?? null })),
      forumName: parsed.forumName,
      forumId,
      start,
      // phpBB's own total on a forum page is a page count, not a thread count;
      // reporting it as one made the shelf read "91 titles of 1".
      total: null,
      pagination: parsed.pagination as TopicPage['pagination'],
      art,
    };
  }

  async search(query: string, forumId: number | null = null): Promise<TopicPage> {
    const parsed = await this.withLogin(() => this.forumSession.search(query, forumId ? { forumId } : {}));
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
    const parsed = await this.withLogin(() => this.forumSession.topic(topicId, { forumId }));
    const art = (await this.art.lookup(parsed.title)) as Artwork | null;
    return {
      id: topicId,
      forumId,
      title: parsed.title,
      label: parsed.label as string,
      url: parsed.url ?? `https://cs.rin.ru/forum/viewtopic.php?f=${forumId ?? 10}&t=${topicId}`,
      posts: parsed.posts,
      art,
    };
  }
}
