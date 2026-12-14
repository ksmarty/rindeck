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

// Store names carry noise the forum index does not have: trademark glyphs,
// edition tags, release years. Dropping them is the difference between one
// search and three timed-out retries.
function normaliseQuery(text) {
  return String(text ?? '')
    .replace(/[\u2122\u00ae\u00a9]/g, '')
    .replace(/\b(GOTY|Game of the Year|Definitive|Deluxe|Ultimate|Complete|Enhanced|Remastered|Anniversary)\s+Edition\b/gi, '')
    .replace(/\((?:19|20)\d{2}\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// phpBB ranks by word frequency, not by relevance: searching f=22 for "Witcher 3"
// lists "Transport Fever 3" first because the words are everywhere in the board.
// Scoring by the tokens the query actually asked for is what keeps a weak model
// from opening a thread for an unrelated game and burning its steps there.
const QUERY_NOISE = new Set([
  'the', 'and', 'of', 'in', 'to', 'for', 'on', 'with', 'a', 'an',
  'edition', 'series', 'trilogy', 'collection', 'complete', 'deluxe', 'ultimate',
  'definitive', 'enhanced', 'remastered', 'remaster', 'goty', 'anniversary', 'game',
]);

function titleTokens(text) {
  return String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function titleScore(query, title) {
  const wanted = new Set(titleTokens(query).filter((w) => w.length > 2 && !QUERY_NOISE.has(w)));
  if (!wanted.size) return 0;
  const have = new Set(titleTokens(title));
  let score = 0;
  for (const word of wanted) if (have.has(word)) score += 1;
  return score;
}

/**
 * Best matches first; unrelated rows are dropped only when a real match exists.
 * `preferInfo` keeps the [Info] main thread ahead of a busier side thread, which
 * is the order the next tool call wants for a game search.
 */
function rankByQuery(query, topics, { preferInfo = false } = {}) {
  const info = (topic) => (preferInfo && /^\[Info\]/i.test(topic.title ?? '') ? 1 : 0);
  const scored = topics.map((topic) => ({ topic, score: titleScore(query, topic.title), info: info(topic) }));
  const best = Math.max(0, ...scored.map((row) => row.score));
  const keep = best > 0 ? scored.filter((row) => row.score > 0) : scored;
  return keep
    .sort(
      (a, b) =>
        b.score - a.score || b.info - a.info || (b.topic.replies ?? 0) - (a.topic.replies ?? 0),
    )
    .map((row) => row.topic);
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
        'Read a forum thread. Returns the title, the first posts as text, every link found in them (classified), and ' +
        'newestDownload: the most recent post on the thread that carries a download link (paste, container, host or file) ' +
        '— use its links first. Titles in this forum use by section: "[Info] Game Name" lives in Main Forum (f=10), while ' +
        'the actual files live in a Steam Content Sharing thread (f=22) that the main thread links to.',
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
        'PrivateBin paste links (privatebin.rinuploads.org) whose contents hold the real host links, and file-host landing ' +
        'pages (pixeldrain, gofile, buzzheavier, mediafire, fuckingfast, 1fichier) which it resolves to the streaming URL. ' +
        'Returns the links/files with their service and whether they are directly downloadable.',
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
      name: 'open_container',
      description:
        'Open a captcha- or Cloudflare-gated link (a filecrypt.cc container, or a privatebin paste) with the user in the ' +
        'loop. The page is shown in a real window, the user clears the check, and the links come back. Use this when ' +
        'resolve_source reports captcha, cloudflare or lock. The call returns when the challenge is cleared or the ' +
        'timeout (default 5 min) runs out, so report to the user before calling it.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The filecrypt container or privatebin paste URL from the thread.' },
          timeoutMs: { type: 'number', description: 'How long to wait for the user. Default 300000 (5 min).' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_download',
      description:
        'Get a file out of a host page that only starts downloading in a browser (vikingfile, rootz, clicknupload, ' +
        'buzzheavier, 1fichier and friends). Opens the page in a real window, catches the file URL the page itself ' +
        'starts downloading, and queues it here with pause and resume. Use this whenever inspect_source says the link ' +
        'is a protected page rather than a direct file. Returns as soon as the transfer starts, so the window closes ' +
        'by itself.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The host page URL from the thread, container or paste.' },
          title: { type: 'string', description: 'Game title for the queued download.' },
          timeoutMs: { type: 'number', description: 'How long the window may stay open. Default 180000 (3 min).' },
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
        'Queue a download. Accepts a direct file URL, a forum attachment, or a file-host page (it resolves the page to ' +
        'its real file links and queues every part of one mirror, not one copy per mirror). Returns the download ids, ' +
        'the resolved host, the part count and the target folder.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Direct file URL or forum attachment URL.' },
          filename: { type: 'string', description: 'Optional filename override.' },
          title: { type: 'string', description: 'Human title for the download row.' },
          referer: { type: 'string', description: 'Optional Referer header the host requires.' },
          preferredHost: {
            type: 'string',
            description:
              'Optional host to keep when the URL is a multi-mirror container, e.g. "pixeldrain.com". Without it the best mirror is chosen: one host, every part.',
          },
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
// Sequel, collection and tool threads outrank the real thread on replies alone, so
// score by what the title promises instead: the plain game thread wins.
const SEQUEL_RE = /\b(II|III|IV|V|VI|VII|VIII|IX|X)\b|Series|Collection|Online|Launcher|DLC|Mod\b/i;
export function pickBest(list) {
  const scored = list.map((topic) => {
    let score = 0;
    if (/^\[Info\]/i.test(topic.title)) score += 3;
    if (SEQUEL_RE.test(topic.title)) score -= 2;
    if (/^\[?SCS/i.test(topic.title)) score -= 1;
    return { topic, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].topic;
}

// Filecrypt containers list every mirror of the same archive, several parts each.
// Queueing all of them downloads one game six times over, so a container is
// reduced to one host before anything is added to the queue.
const ARCHIVE_RE = /\.(7z|zip|rar|part\d+\.rar|z\d{2}|iso|tar|gz)(\?|$)/i;
const HOST_PREFERENCE = [
  'pixeldrain.com',
  'buzzheavier.com',
  'gofile.io',
  'krakenfiles.com',
  '1fichier.com',
  'qiwi.gg',
  'fileditch.com',
  'mega.nz',
  'mediafire.com',
];

/**
 * @param {Array<{ url: string, kind?: string, filename?: string | null }>} files
 * @param {string | null} [preferred]
 * @returns {{ url: string, filename?: string | null }[]}
 */
export function chooseMirror(files, preferred = null) {
  const groups = new Map();
  for (const file of files) {
    if (!file?.url) continue;
    let host;
    try {
      host = new URL(file.url).hostname.replace(/^www\./, '');
    } catch {
      continue;
    }
    if (!groups.has(host)) groups.set(host, []);
    groups.get(host).push(file);
  }

  let best = null;
  for (const [host, list] of groups) {
    const seen = new Set();
    const unique = list.filter((f) => (seen.has(f.url) ? false : (seen.add(f.url), true)));
    const archiveParts = unique.filter((f) => ARCHIVE_RE.test(f.url) || ARCHIVE_RE.test(String(f.filename ?? '')));
    // A host that names real archive parts is the one worth downloading; a host
    // that only offers a landing page needs another hop, so it loses the tie.
    let score = archiveParts.length * 10 + unique.length;
    if (!archiveParts.length) score -= 4;
    const rank = HOST_PREFERENCE.indexOf(host);
    if (rank >= 0) score += 30 - rank;
    if (preferred && host === preferred) score += 40;
    if (!best || score > best.score) best = { host, score, files: archiveParts.length ? archiveParts : unique };
  }
  return best ? best.files.map((f) => ({ url: f.url, filename: f.filename ?? null })) : [];
}

// A search tool handed `{game: "Portal 2"}` used to search for the word
// "undefined" and return total 0, which reads exactly like a real "nothing
// found". The name of the argument is the model's choice, so the tools accept
// every name it reaches for and refuse only when the title is truly absent.
const MISSING_QUERY = {
  ok: false,
  error: 'no search words: the title came through empty',
  next: 'call it again with {"query":"<game title>"} — the argument is named query',
};

/**
 * @param {{ session: any, resolver: any, downloads: any, installDir: (() => string) | string,
 *   emit?: (note: { type: string, message?: string }) => void, steamArt?: any,
 *   signal?: AbortSignal | null }} options
 */
export function createAgentTools({ session, resolver, downloads, installDir, emit = () => {}, steamArt = null, signal = null }) {
  // The run's abort signal rides along on every resolver call so a cancel
  // closes the browser window it opened and returns the wait immediately.
  const live = (options = {}) => (signal ? { ...options, signal } : options);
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

  tools.set('search_games', async ({ query, q, game, title, limit = 8 }) => {
    const asked = String(query ?? q ?? game ?? title ?? '').trim();
    // A model that names the argument "game" would otherwise search for the
    // string "undefined" and get an empty list back that looks like an answer.
    if (!asked) return MISSING_QUERY;
    const cleaned = normaliseQuery(asked);
    let result = await session.search(cleaned || asked);
    // A long title with a subtitle fails the strict pass and wastes the relax
    // passes on words that only exist in the store listing.
    const words = String(cleaned || asked).split(/\s+/).filter(Boolean);
    if (!result.topics.length && words.length > 3) {
      result = await session.search(words.slice(0, 3).join(' '));
    }
    const filtered = rankByQuery(cleaned || asked, result.topics.filter((t) => looksLikeGame(t.title)), {
      preferInfo: true,
    }).slice(0, Math.min(limit, 20));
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
      // A weak model reads a hint as prose and still picks its own URL. Naming the
      // call and the id it should use is what actually moves it forward.
      hint: filtered.length
        ? `Next: call open_thread with {"topicId": ${pickBest(filtered).id}, "forumId": ${pickBest(filtered).forumId}} for "${pickBest(filtered).title}". ` +
          'Titles with [Info] are the main game thread; the files usually live in a Steam Content Sharing (f=22) thread linked from it.'
        : 'No title matched. Try a shorter title (drop the subtitle, edition or year), or call search_forum_for_game_files with the same words.',
    };
  });

  // A download-bearing post points somewhere files actually live: a paste, a
  // container, a host page, a file, or a forum attachment.
  const DOWNLOAD_KINDS = new Set(['paste', 'container', 'host', 'file', 'attachment']);
  const carriesDownload = (p) => p.links.some((l) => DOWNLOAD_KINDS.has(l.kind));

  tools.set('open_thread', async ({ topicId, forumId = null, postLimit = 3, textLimit = 1200 }) => {
    const fid = forumId ?? null;
    const topic = await session.topic(topicId, fid ? { forumId: fid } : {});
    const perPage = topic.pagination?.perPage || 15;
    const lastPage = topic.pagination?.total ?? 1;

    // The newest download block is what the agent needs: in an SCS thread the
    // current release sits in the newest post, while page 1 is years of history.
    // Walk back from the last page, at most three pages, for a post that carries
    // a download link.
    let scan = topic;
    let scanPage = topic.pagination?.current ?? 1;
    let newest = null;
    let pageError = null;
    for (let page = lastPage; page >= 1 && page >= lastPage - 2; page -= 1) {
      if (page !== scanPage) {
        try {
          scan = await session.topic(topicId, { ...(fid ? { forumId: fid } : {}), start: (page - 1) * perPage });
          scanPage = page;
        } catch (err) {
          pageError = err instanceof Error ? err.message : String(err);
          break;
        }
      }
      const hit = [...scan.posts].reverse().find(carriesDownload);
      if (hit) {
        newest = { post: hit, page };
        break;
      }
    }

    const renderPost = (p, limit) => ({
      author: p.author,
      posted: p.posted,
      subject: p.subject,
      text: truncate(p.text, limit),
      linkCount: p.links.length,
    });
    const posts = topic.posts
      .slice(0, Math.min(postLimit, 10))
      .map((p) => renderPost(p, textLimit));
    const newestDownload = newest
      ? { page: newest.page, ...renderPost(newest.post, textLimit * 2), links: describeLinks(newest.post.links, { max: 20 }) }
      : null;

    // Links from the newest download post come first so the hint points at the
    // freshest source, then the rest of the scanned page.
    const allLinks = [...(newest?.post.links ?? []), ...scan.posts.flatMap((p) => p.links)];
    // Collapse duplicates by URL, keeping the most specific kind.
    const byUrl = new Map();
    for (const l of allLinks) if (!byUrl.has(l.url)) byUrl.set(l.url, l);
    const links = [...byUrl.values()];
    // A post body is truncated for the model; its links are not. Saying so, and
    // naming the one call that turns a paste into files, is what stops a weak
    // model from reporting "the link came through truncated" and stopping.
    const pastes = links.filter((l) => l.kind === 'paste');
    const containers = links.filter((l) => l.kind === 'container');
    const firstSource = pastes[0] ?? containers[0] ?? null;
    return {
      ok: true,
      topicId,
      forumId: fid,
      title: topic.title,
      label: topic.label,
      postCount: topic.posts.length,
      pages: lastPage,
      posts,
      newestDownload,
      newestOnPage: newest?.page ?? null,
      ...(pageError ? { pageError } : {}),
      links: describeLinks(links, { max: 30 }),
      pastes: pastes.slice(0, 8).map((l) => ({ url: l.url, service: l.service })),
      note: 'newestDownload is the latest post on the thread that carries a download link — prefer its links over older posts. Post text may be truncated; the links below are complete URLs.',
      hint: firstSource
        ? `Next: call resolve_source with {"url": "${firstSource.url}"} — it holds the real host links. If it is blocked (captcha or cloudflare), call open_container with the same url.`
        : links.some((l) => l.kind === 'topic')
          ? 'This thread points at another thread — call open_thread on that topicId.'
          : 'No paste and no file links here — try another thread for this game.',
    };
  });

  tools.set('search_forum_for_game_files', async ({ query, q, game, title, limit = 8 }) => {
    const asked = String(query ?? q ?? game ?? title ?? '').trim();
    if (!asked) return MISSING_QUERY;
    const result = await session.search(asked, { forumId: 22 });
    const inForum = rankByQuery(asked, result.topics.filter((t) => looksLikeGame(t.title) && t.forumId === 22));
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
      const head = await resolver.inspect(url, live({ session }));
      return { ok: true, resolved: 'forum-attachment', ...head };
    }

    if (kind.kind === 'paste' || kind.kind === 'container') {
      const paste =
        kind.kind === 'container' ? await resolver.resolveContainer(url, live()) : await resolver.resolvePaste(url, live());
      if (!paste.ok) {
        const blocked = paste.blocked ?? null;
        if (blocked === 'captcha' || blocked === 'cloudflare' || blocked === 'lock') {
          const why =
            blocked === 'captcha'
              ? 'filecrypt hides the mirrors behind a captcha'
              : blocked === 'lock'
                ? 'the paste asks for a password'
                : 'Cloudflare will not let a headless read through';
          return {
            ok: false,
            resolved: kind.kind === 'container' ? 'filecrypt-container' : 'privatebin-paste',
            blocked,
            via: paste.via,
            needsUserAction: true,
            error: paste.error,
            next:
              `${why}. Call open_container with url=${url} — it opens a real window, the user clears the check, ` +
              'and the links come back here. Report to the user first.',
          };
        }
        return {
          ok: false,
          error: paste.error,
          via: paste.via,
          blocked,
          needsUserAction: paste.needsUserAction === true,
        };
      }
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
      const head = await resolver.inspect(url, live({ session }));
      if (head.candidates?.length) {
        return {
          ok: true,
          resolved: 'host-page',
          service: kind.service,
          host: new URL(url).host,
          status: head.status,
          files: head.candidates.map((c) => ({ url: c.url, filename: c.filename, size: c.size, note: c.note })),
          next:
            head.candidates.length === 1
              ? 'call start_download with url=' + head.candidates[0].url
              : 'call start_download once per files entry — a multi-part release needs every part',
        };
      }
      return { ok: true, resolved: kind.kind, service: kind.service, ...head };
    }

    // A forum index or a search page cannot be resolved, and saying only that
    // leaves a weak model with nowhere to go — it invents another URL instead.
    return {
      ok: false,
      url,
      resolved: kind.kind,
      error: `a ${kind.kind} page is not something this tool can open`,
      next:
        kind.kind === 'search'
          ? 'do not fetch search pages. Call search_games (or search_forum_for_game_files) and then open_thread with a topicId from its results.'
          : 'call search_games with the game name and open one of its results by topicId; the forum index does not carry download links.',
    };
  });

  tools.set('open_container', async ({ url, timeoutMs = 300000 }) => {
    const kind = classifyLink(url);
    if (!kind || (kind.kind !== 'container' && kind.kind !== 'paste')) {
      return {
        ok: false,
        error: 'not a filecrypt container or paste url',
        next: 'pass the filecrypt.cc/Container/... or privatebin link from the thread',
      };
    }
    const isPaste = kind.kind === 'paste';
    const interactive = isPaste ? resolver.resolvePasteInteractive : resolver.resolveContainerInteractive;
    if (typeof interactive !== 'function') {
      return { ok: false, error: 'this build has no interactive reader', next: 'tell the user to open the link in a browser' };
    }
    const resolved = await interactive.call(resolver, url, live({ timeoutMs: Number(timeoutMs) || 300000 }));
    const challenge = isPaste ? 'the Cloudflare check' : 'the captcha';
    if (!resolved.ok) {
      return {
        ok: false,
        blocked: resolved.blocked ?? null,
        error: resolved.error,
        next: resolved.blocked
          ? `the user did not clear ${challenge}. Tell them to finish it in the window, then call open_container again with the same url.`
          : 'open the link in a browser and ask the user for the host links',
      };
    }
    const links = resolved.links || [];
    const files = links.filter((l) => l.kind === 'file' || l.kind === 'host');
    return {
      ok: true,
      resolved: isPaste ? 'privatebin-paste' : 'filecrypt-container',
      via: resolved.via,
      landedOn: resolved.landedOn ?? null,
      links: describeLinks(links, { max: 30 }),
      fileCandidates: describeLinks(files, { max: 20 }),
      next: files.length
        ? 'call resolve_source with url=' + files[0].url + ' to turn that host page into a direct file, then start_download it'
        : `the ${isPaste ? 'paste' : 'container'} listed no host mirrors — ask the user to check it in a browser`,
    };
  });

  // One game, one capture. A model that resolves two mirrors of the same title
  // would otherwise queue the same gigabytes twice, once per host.
  const capturedByTitle = new Map();

  tools.set('browser_download', async ({ url, title = '', timeoutMs = 180000 }) => {
    if (!currentInstallDir()) return { ok: false, error: 'no install directory configured' };
    const slot = String(title || url).trim().toLowerCase();
    if (capturedByTitle.has(slot)) {
      const first = capturedByTitle.get(slot);
      return {
        ok: true,
        queued: 0,
        alreadyQueued: first.id,
        filename: first.filename,
        note: `this game is already queued from ${first.host}; do not capture a second mirror`,
      };
    }
    if (typeof resolver.captureHost !== 'function') {
      return {
        ok: false,
        needsUserAction: true,
        error: 'this build cannot open a browser window',
        next: 'tell the user to open ' + url + ' in a browser and run start_download with the file link it produces',
      };
    }
    // Only a host page needs this: a direct file goes straight to start_download,
    // and a container or paste has its own captcha path in open_container.
    const head = await resolver.inspect(url, { session }).catch(() => null);
    if (head && head.kind === 'direct') {
      return { ok: false, error: 'that URL already serves the file directly', next: `call start_download with url=${url}` };
    }
    const host = new URL(url).host;
    emit({ type: 'note', message: `Opening ${host} in a window — the file transfer starts on its own.` });
    const caught = await resolver.captureHost(url, live({ timeoutMs: Number(timeoutMs) || 180000 }));
    if (!caught.ok || !caught.file) {
      return {
        ok: false,
        needsUserAction: true,
        error: caught.error,
        next: 'the page never started a transfer — tell the user to open ' + url + ' themselves and report what they see',
      };
    }
    const item = downloads.add({
      url: caught.file,
      filename: caught.filename ?? null,
      title: title || caught.filename || url,
      dir: currentInstallDir(),
      headers: { referer: url },
    });
    const result = {
      ok: true,
      queued: 1,
      caughtIn: new URL(url).host,
      id: item.id,
      filename: item.filename || caught.filename || null,
      url: caught.file,
      note: 'the file URL was caught from the host page; the page window is closed',
    };
    capturedByTitle.set(slot, { id: item.id, filename: result.filename, host: new URL(url).host });
    return result;
  });

  tools.set('inspect_source', async ({ url }) => {
    // A paste or a container cannot be unlocked by a HEAD probe, and probing one
    // costs a Cloudflare round trip; send the model straight to resolve_source.
    if (/privatebin|rinuploads|filecrypt\.(cc|to)|\?[0-9a-f]{16}#[A-Za-z0-9+/=]{20,}/i.test(url)) {
      return {
        ok: false,
        url,
        kind: 'paste-or-container',
        next: 'call resolve_source with this exact url — inspect_source cannot open a paste or container',
      };
    }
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
      const gated = /(^|\/\/)([^/]*\.)?(filecrypt\.(cc|to)|privatebin[^/]*)\//i.test(url);
      return {
        ok: true,
        url,
        ...head,
        next: gated
          ? `this link is gated — call open_container with url=${url} so the user can clear the check in a window`
          : `this page needs a browser — call browser_download with url=${url} to open it in a window and catch the file`,
      };
    }
    return { ok: true, url, ...head };
  });

  tools.set('start_download', async ({ url, filename = null, title = '', referer = null, preferredHost = null }) => {
    if (!currentInstallDir()) return { ok: false, error: 'no install directory configured' };

    // A model will hand over the host page it found in the paste rather than
    // the streaming URL behind it. Resolving here means that habit costs one
    // request instead of a failed download the user has to notice.
    let targets = [{ url, filename }];
    let resolvedVia = null;
    const kind = classifyLink(url);
    if (kind && (kind.kind === 'paste' || kind.kind === 'container')) {
      // The model reaches for start_download with the container or paste it just
      // found far more often than with the host link behind it. Resolving it here
      // turns a wrong call into a queued download.
      const paste =
        kind.kind === 'container' ? await resolver.resolveContainer(url, live()) : await resolver.resolvePaste(url, live());
      if (!paste.ok) {
        return {
          ok: false,
          resolved: kind.kind === 'container' ? 'filecrypt-container' : 'privatebin-paste',
          blocked: paste.blocked ?? null,
          error: paste.error,
          next:
            paste.blocked === 'captcha' || paste.blocked === 'cloudflare' || paste.blocked === 'lock'
              ? 'call open_container with url=' +
                url +
                ' so the user can clear the check, then start_download one of its fileCandidates'
              : 'that page did not yield file links — try another paste or container from the thread',
        };
      }
      const files = (paste.links || []).filter((l) => l.kind === 'file' || l.kind === 'host');
      if (!files.length) {
        return {
          ok: false,
          resolved: kind.kind === 'container' ? 'filecrypt-container' : 'privatebin-paste',
          blocked: paste.blocked ?? null,
          error: 'the page listed no file hosts',
          next: 'call resolve_source to read its text, or pick a different mirror',
        };
      }
      const mirror = chooseMirror(files, preferredHost ?? null);
      targets = mirror.map((file) => ({ url: file.url, filename: file.filename ?? null }));
      resolvedVia = new URL(url).host;
    } else if (/^https?:\/\//i.test(url) && !/\.(zip|rar|7z|iso|bin|exe|msi|tar|gz|apk|dmg)(\?|$)/i.test(url)) {
      try {
        const head = await resolver.inspect(url, live({ session }));
        if (head.candidates?.length) {
          targets = head.candidates.map((c) => ({ url: c.url, filename: filename ?? c.filename }));
          resolvedVia = new URL(url).host;
        } else if (head.kind === 'protected') {
          // Queueing a host landing page only produces an HTML file under an
          // archive name. The transfer URL exists inside the page, so the window
          // is the only thing that can find it.
          return {
            ok: false,
            resolved: 'host-page',
            kind: head.kind,
            status: head.status,
            error: `${new URL(url).host} serves a page, not the file`,
            next: `call browser_download with url=${url} — it opens the page and catches the file it starts downloading`,
          };
        }
      } catch {
        // a probe failure must not block queueing the URL the model gave us
      }
    }

    const queued = [];
    for (const target of targets) {
      const item = downloads.add({
        url: target.url,
        filename: target.filename ?? null,
        title: title || target.filename || target.url,
        dir: currentInstallDir(),
        referer,
        headers: referer ? { referer } : {},
      });
      queued.push({ id: item.id, filename: item.filename || null, url: target.url });
    }
    return {
      ok: true,
      queued: queued.length,
      resolvedVia,
      dir: currentInstallDir(),
      downloads: queued,
      ...(resolvedVia && queued.length > 1
        ? { parts: queued.length, note: `${queued.length} archive parts from ${resolvedVia}; the other mirrors were skipped` }
        : {}),
      ...(queued.length === 1 ? { id: queued[0].id, filename: queued[0].filename } : {}),
    };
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
    ['search', 'search_games'],
    ['find_game', 'search_games'],
    ['open_topic', 'open_thread'],
    ['read_thread', 'open_thread'],
    ['inspect_link', 'inspect_source'],
    ['check_url', 'inspect_source'],
    ['check_link', 'inspect_source'],
    ['open_in_browser', 'open_container'],
    ['capture_download', 'browser_download'],
    ['browser', 'browser_download'],
    ['begin_download', 'start_download'],
    ['finish', 'report'],
    ['done', 'report'],
  ]);

  // A model that has already seen a result will ask for it again, especially
  // when the page was long and it lost the thread. Replaying the same answer
  // costs nothing; re-fetching it costs a Cloudflare round trip and a step.
  const MEMO_TOOLS = new Set([
    'search_games',
    'search_forum_for_game_files',
    'open_thread',
    'resolve_source',
    'inspect_source',
  ]);
  const REPEAT_HINTS = {
    search_games: 'waiting longer will not change it. Use a shorter or different query, or open one of the results listed above.',
    search_forum_for_game_files: 'use the developer or series name instead, or open the f=10 thread and follow its Steam files link.',
    open_thread: 'the links from that page are already above — resolve one of them, or pick a different thread.',
    resolve_source: 'use one of the fileCandidates / links from the result above, or call open_container if it was blocked by a captcha.',
    inspect_source: 'pick the next action from its "next" field instead of probing it again.',
  };
  const memo = new Map();

  async function execute(name, args) {
    const key = ALIASES.get(name) ?? name;
    const fn = tools.get(key);
    if (!fn) {
      const names = [...tools.keys()].join(', ');
      return { ok: false, error: `unknown tool ${name}. Valid tools: ${names}` };
    }
    const cleanArgs = args || {};
    // open_container is excluded on purpose: after the user clears a captcha the
    // identical call is exactly what should run again.
    const memoKey = MEMO_TOOLS.has(key) ? `${key}:${JSON.stringify(cleanArgs)}` : null;
    if (memoKey && memo.has(memoKey)) {
      const previous = await memo.get(memoKey);
      return {
        ...previous,
        repeat: true,
        note: `identical call — you already ran ${key} with these arguments and this is that same result. ${REPEAT_HINTS[key] ?? 'Do something different.'}`,
      };
    }
    if (signal?.aborted) return { ok: false, error: 'cancelled' };
    const run = await (async () => {
      try {
        return await fn(cleanArgs);
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    })();
    // A failed call is often a state that can change — a captcha cleared, a host
    // that was rate limited. Caching it would replay the failure forever.
    if (memoKey && run?.ok !== false) memo.set(memoKey, run);
    return run;
  }

  return { definitions: TOOL_DEFINITIONS, execute, has: (name) => tools.has(name) };
}
