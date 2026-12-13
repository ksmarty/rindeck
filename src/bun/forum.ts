// Parsed forum API: the single place where HTML becomes data. Both the UI and
// the agent read through here so a parser fix lands everywhere at once.
import { RinSession } from '../core/rin/session.js';
import { parseIndex, parseSearchResults, parseTopic, parseTopics } from '../core/rin/parse.js';
import type { ForumCategory, Post, Topic, TopicPage } from '../shared/types.ts';

export type ParsedTopic = {
  id: number;
  forumId: number | null;
  title: string;
  label: string | null;
  author: string | null;
  replies: number;
  views: number;
  lastPostDate: string | null;
  url: string;
};

export type ParsedTopicDetail = {
  id: number;
  forumId: number | null;
  title: string;
  label: string | null;
  posts: Array<Post & { subject: string | null }>;
  pagination: { current: number; total: number; perPage: number };
};

export type ParsedSearch = { total: number | null; topics: ParsedTopic[] };

type RawSession = {
  index(): Promise<string>;
  forum(forumId: number, opts?: { start?: number }): Promise<string>;
  topic(topicId: number, opts?: { forumId?: number | null; start?: number }): Promise<string>;
  search(keywords: string, opts?: { titleOnly?: boolean; forumId?: number | null }): Promise<string>;
  login(username: string, password: string): Promise<{ ok: boolean; error?: string }>;
  whoami(): Promise<string | null>;
  http: { jar: unknown };
};

function toParsedTopic(topic: Record<string, unknown>): ParsedTopic {
  return {
    id: Number(topic['id']),
    forumId: topic['forumId'] === undefined || topic['forumId'] === null ? null : Number(topic['forumId']),
    title: String(topic['title'] ?? ''),
    label: (topic['label'] as string | null) ?? null,
    author: (topic['author'] as string | null) ?? null,
    replies: Number(topic['replies'] ?? 0),
    views: Number(topic['views'] ?? 0),
    lastPostDate: (topic['lastPostDate'] as string | null) ?? (topic['posted'] as string | null) ?? null,
    url: String(topic['url'] ?? ''),
  };
}

export class ForumApi {
  readonly session: RinSession;
  private raw: RawSession;
  private categories: ForumCategory[] | null = null;
  private categoriesAt = 0;

  constructor(session: RinSession = new RinSession()) {
    this.session = session;
    this.raw = session as unknown as RawSession;
  }

  async ensure(): Promise<void> {
    await this.session.ensureSession();
  }

  async login(username: string, password: string): Promise<{ ok: boolean; username: string | null; error?: string }> {
    const result = await this.raw.login(username, password);
    if (!result.ok) return { ok: false, username: null, error: result.error };
    return { ok: true, username: await this.raw.whoami() };
  }

  async whoami(): Promise<string | null> {
    return this.raw.whoami();
  }

  async categoriesList(): Promise<ForumCategory[]> {
    if (this.categories && Date.now() - this.categoriesAt < 10 * 60 * 1000) return this.categories;
    const html = await this.raw.index();
    const parsed = parseIndex(html);
    this.categories = parsed.categories as ForumCategory[];
    this.categoriesAt = Date.now();
    return this.categories;
  }

  async forum(forumId: number, opts: { start?: number } = {}): Promise<{ forumName: string; topics: ParsedTopic[]; total: number | null; start: number }> {
    const html = await this.raw.forum(forumId, opts);
    const parsed = parseTopics(html) as { forumName: string; topics: Record<string, unknown>[]; pagination: { total?: number | null; current?: number } };
    return {
      forumName: parsed.forumName,
      topics: parsed.topics.map((t) => ({ ...toParsedTopic(t), forumId })),
      total: parsed.pagination?.total ?? null,
      start: opts.start ?? 0,
    };
  }

  async search(query: string, opts: { titleOnly?: boolean; forumId?: number | null } = {}): Promise<ParsedSearch> {
    const html = await this.raw.search(query, opts);
    const parsed = parseSearchResults(html) as { total: number | null; topics: Record<string, unknown>[] };
    return { total: parsed.total ?? null, topics: parsed.topics.map(toParsedTopic) };
  }

  async topic(topicId: number, opts: { forumId?: number | null; start?: number } = {}): Promise<ParsedTopicDetail> {
    const html = await this.raw.topic(topicId, opts);
    const parsed = parseTopic(html) as {
      title: string;
      label: string | null;
      posts: Array<Post & { subject?: string | null }>;
      pagination: { current: number; total: number; perPage: number };
    };
    return {
      id: topicId,
      forumId: opts.forumId ?? null,
      title: parsed.title,
      label: parsed.label,
      posts: parsed.posts.map((p) => ({ ...p, subject: p.subject ?? null })),
      pagination: parsed.pagination,
    };
  }
}

export type { Topic, TopicPage };
