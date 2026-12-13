// Tool surface handed to the model. Every tool answers with compact text so a
// 4M-context model still gets many rounds before the transcript grows.
import { classifyLink } from '../rin/parse.js';

const SECTION_NAMES = {
  10: 'Main Forum',
  22: 'Steam Content Sharing',
  29: 'Releases',
  32: 'Standalones',
  38: 'Other Gaming Platforms',
};

function truncate(text, max) {
  const s = String(text ?? '');
  return s.length <= max ? s : `${s.slice(0, max)}\n…[truncated ${s.length - max} chars]`;
}

function looksLikeGame(title) {
  if (!title) return false;
  if (/^(FAQ|Tech support|Rules|Announcement|Important|Read|Index|Guide|Tutorial|List of|Updates?|News)\b/i.test(title)) return false;
  return title.length >= 2;
}

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'search_games',
      description:
        'Search the CS.RIN.RU forum for game threads by title. Use this first to turn a game name into a topic id. ' +
        'Returns topic ids, titles, reply counts and which forum they live in.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Game title to search for, e.g. "Elden Ring".' },
          limit: { type: 'integer', description: 'Max results (default 8, max 20).' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_thread',
      description:
        'Read a forum thread. Returns the title, the first posts as text, and every link found in them, classified. ' +
        'Titles in this forum use by section: "[Info] Game Name" lives in Main Forum (f=10), while the actual files live in ' +
        'a Steam Content Sharing thread (f=22) that the main thread links to.',
      parameters: {
        type: 'object',
        properties: {
          topicId: { type: 'integer', description: 'Topic id (t parameter of viewtopic.php).' },
          forumId: { type: 'integer', description: 'Optional forum id (f parameter).' },
          postLimit: { type: 'integer', description: 'How many posts to read, default 3, max 10.' },
          textLimit: { type: 'integer', description: 'Characters of post text per post, default 1200.' },
        },
        required: ['topicId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_forum_for_game_files',
      description:
        'Search inside Steam Content Sharing (f=22), where downloadable game threads live. Use after search_games when the ' +
        'main thread does not itself contain download links.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Title fragment, e.g. "Elden Ring".' },
          limit: { type: 'integer', description: 'Max results, default 8.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'resolve_source',
      description:
        'Turn a link found in a thread into concrete download candidates. Handles forum attachments, direct file URLs, ' +
        'and PrivateBin paste links (privatebin.rinuploads.org) whose contents hold the real host links. ' +
        'Returns the resolved links with their service and whether they are directly downloadable.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to resolve.' },
          followLinks: { type: 'boolean', description: 'For pastes, resolve every link inside them too. Default true.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_source',
      description:
        'Check a concrete URL before downloading: reports whether it serves a file directly (name, size, type) or is an ' +
        'HTML page that needs a browser (Cloudflare, host landing page, captcha).',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to inspect.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_download',
      description:
        'Queue a download. Only call it after inspect_source says the URL is direct, or for a forum attachment. ' +
        'Returns the download id and target file path.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Direct file URL or forum attachment URL.' },
          filename: { type: 'string', description: 'Optional filename override.' },
          title: { type: 'string', description: 'Human title for the download row.' },
          referer: { type: 'string', description: 'Optional Referer header the host requires.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'report',
      description: 'Post a short progress note to the user interface. Use between steps so the user sees what is happening.',
      parameters: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'One sentence.' },
        },
        required: ['message'],
      },
    },
  },
];

/**
 * @param {{session: any, resolver: any, downloads: any, installDir: string | (() => string),
 *          emit?: (note: {type: string, message?: string}) => void, steamArt?: any}} options
 */
export function createAgentTools({ session, resolver, downloads, installDir, emit = () => {}, steamArt = null }) {
  // Callers may pass the folder as a string or as a getter, because the setting
  // can change while the agent is running.
  const currentInstallDir = typeof installDir === 'function' ? installDir : () => installDir ?? '';
  const tools = new Map();

  const describeLinks = (links, { max = 24 } = {}) =>
    links.slice(0, max).map((l) => ({
      url: l.url,
      text: l.text || '',
      kind: l.kind,
      service: l.service,
    }));

  tools.set('search_games', async ({ query, limit = 8 }) => {
    const result = await session.search(query);
    const filtered = result.topics.filter((t) => looksLikeGame(t.title)).slice(0, Math.min(limit, 20));
    return {
      ok: true,
      total: result.total,
      tried: result.attempts,
      results: filtered.map((t) => ({
        topicId: t.id,
        forumId: t.forumId,
        title: t.title,
        replies: t.replies,
        updated: t.lastPostDate,
        url: t.url,
      })),
      hint: filtered.length
        ? 'Open the best match with open_thread. Titles with [Info] are the main game thread; the files usually live in a Steam Content Sharing (f=22) thread linked from it.'
        : 'No title matched. Try a shorter title (drop the subtitle, edition or year), or call search_forum_for_game_files with the same words.',
    };
  });

  tools.set('open_thread', async ({ topicId, forumId = null, postLimit = 3, textLimit = 1200 }) => {
    const topic = await session.topic(topicId, forumId ? { forumId } : {});
    const posts = topic.posts.slice(0, Math.min(postLimit, 10)).map((p) => ({
      author: p.author,
      posted: p.posted,
      subject: p.subject,
      text: truncate(p.text, textLimit),
      linkCount: p.links.length,
    }));
    const allLinks = topic.posts.flatMap((p) => p.links);
    // Collapse duplicates by URL, keeping the most specific kind.
    const byUrl = new Map();
    for (const l of allLinks) if (!byUrl.has(l.url)) byUrl.set(l.url, l);
    return {
      ok: true,
      topicId,
      forumId: topic.forumId ?? forumId,
      title: topic.title,
      label: topic.label,
      postCount: topic.posts.length,
      posts,
      links: describeLinks([...byUrl.values()], { max: 30 }),
    };
  });

  tools.set('search_forum_for_game_files', async ({ query, limit = 8 }) => {
    const result = await session.search(query, { forumId: 22 });
    const inForum = result.topics.filter((t) => looksLikeGame(t.title) && t.forumId === 22);
    const elsewhere = result.topics.filter((t) => looksLikeGame(t.title) && t.forumId !== 22);
    const rows = (list) =>
      list.slice(0, Math.min(limit, 20)).map((t) => ({
        topicId: t.id,
        forumId: t.forumId,
        title: t.title,
        replies: t.replies,
        updated: t.lastPostDate,
        url: t.url,
      }));
    return {
      ok: true,
      total: result.total,
      forum: SECTION_NAMES[22],
      results: rows(inForum),
      otherForums: rows(elsewhere).slice(0, 4),
      hint: inForum.length
        ? 'These live in Steam Content Sharing — open one and look for the mirror blocks pointing at privatebin.rinuploads.org pastes.'
        : 'Nothing in Steam Content Sharing under that name. Search Content Sharing by the developer or series tag instead, or check whether the game has its own thread in f=10.',
    };
  });

  tools.set('resolve_source', async ({ url, followLinks = true }) => {
    const kind = classifyLink(url);
    if (!kind) return { ok: false, error: 'unrecognised url' };

    if (kind.kind === 'topic') {
      const topic = await session.topic(kind.topicId, { forumId: kind.forumId });
      return {
        ok: true,
        resolved: 'forum-topic',
        title: topic.title,
        links: describeLinks(topic.posts.flatMap((p) => p.links), { max: 30 }),
        hint: 'This is a forum thread — call open_thread or resolve_source on the file links it contains.',
      };
    }

    if (kind.kind === 'attachment') {
      const head = await resolver.inspect(url, { session });
      return { ok: true, resolved: 'forum-attachment', ...head };
    }

    if (kind.kind === 'paste' || kind.kind === 'container') {
      const paste =
        kind.kind === 'container' ? await resolver.resolveContainer(url) : await resolver.resolvePaste(url);
      if (!paste.ok) return { ok: false, error: paste.error, via: paste.via, needsUserAction: paste.needsUserAction === true };
      const links = paste.links || [];
      const files = links.filter((l) => l.kind === 'file' || l.kind === 'host');
      return {
        ok: true,
        resolved: kind.kind === 'container' ? 'filecrypt-container' : 'privatebin-paste',
        via: paste.via,
        text: truncate(paste.text, 3000),
        links: describeLinks(links, { max: 30 }),
        fileCandidates: describeLinks(files, { max: 20 }),
        next: 'pick one fileCandidates entry and call start_download with its url',
      };
    }

    if (kind.kind === 'host' || kind.kind === 'file' || kind.kind === 'web') {
      const head = await resolver.inspect(url, { session });
      return { ok: true, resolved: kind.kind, service: kind.service, ...head };
    }

    return { ok: false, error: `unsupported link kind ${kind.kind}` };
  });

  tools.set('inspect_source', async ({ url }) => {
    const head = await resolver.inspect(url, { session });
    // The models this app ships with will happily re-inspect the same URL for
    // several turns; naming the next action in the result is what stops that.
    if (head.kind === 'direct') {
      return { ok: true, url, ...head, next: `call start_download with url=${url}` };
    }
    if (head.kind === 'container' || head.kind === 'paste') {
      return { ok: true, url, ...head, next: `call resolve_source with url=${url}` };
    }
    if (head.kind === 'protected') {
      return {
        ok: true,
        url,
        ...head,
        next: 'this page needs a browser engine — call resolve_source with this url, or open_in_browser and tell the user',
      };
    }
    return { ok: true, url, ...head };
  });

  tools.set('start_download', async ({ url, filename = null, title = '', referer = null }) => {
    if (!currentInstallDir()) return { ok: false, error: 'no install directory configured' };
    const item = downloads.add({
      url,
      filename,
      title: title || filename || url,
      dir: currentInstallDir(),
      referer,
      headers: referer ? { referer } : {},
    });
    return { ok: true, id: item.id, filename: item.filename || null, dir: item.dir };
  });

  tools.set('report', async ({ message }) => {
    emit({ type: 'note', message: String(message ?? '') });
    return { ok: true };
  });

  // The free model keeps reaching for names from its own vocabulary
  // (search_forum, open_topic, fetch). Aliasing costs one map lookup and turns a
  // wasted step into a working call.
  const ALIASES = new Map([
    ['search_forum', 'search_games'],
    ['search_forums', 'search_games'],
    ['search', 'search_games'],
    ['forum_search', 'search_games'],
    ['search_forum_files', 'search_forum_for_game_files'],
    ['search_downloads', 'search_forum_for_game_files'],
    ['open_topic', 'open_thread'],
    ['open_thread_page', 'open_thread'],
    ['view_thread', 'open_thread'],
    ['fetch', 'open_thread'],
    ['get_thread', 'open_thread'],
    ['resolve_paste', 'resolve_source'],
    ['open_source', 'resolve_source'],
    ['check_source', 'inspect_source'],
    ['download', 'start_download'],
    ['begin_download', 'start_download'],
    ['finish', 'report'],
    ['done', 'report'],
  ]);

  async function execute(name, args) {
    const key = ALIASES.get(name) ?? name;
    const fn = tools.get(key);
    if (!fn) {
      const names = [...tools.keys()].join(', ');
      return { ok: false, error: `unknown tool ${name}. Valid tools: ${names}` };
    }
    try {
      return await fn(args || {});
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  return { definitions: TOOL_DEFINITIONS, execute, has: (name) => tools.has(name) };
}
