// Session layer for the forum: challenge handling, login, throttling, cache.
import { HttpClient, HttpError } from './http.js';
import { parseIndex, parseSearchResults, parseTopic, parseTopics } from './parse.js';

const TOKEN_RE = /securitytoken=([A-Za-z0-9_-]+)/;
const EXPIRY_RE = /securitytoken_expiration=([0-9]+)/;

// phpBB serves a guest this 13 KB shell instead of the forum, with a 200 and a
// correct title. Parsed, it is an empty forum — which is how "most games did
// not load" looked before the caller started treating it as a login prompt.
const LOGIN_WALL_RE = /Please register or log in to view this forum/i;

export class RinError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'RinError';
    Object.assign(this, details);
  }
}

export class RinSession {
  constructor({
    http = new HttpClient(),
    base = 'https://cs.rin.ru/forum',
    logger = () => {},
    minGapMs = 320,
    cacheTtlMs = 45000,
    searchGapMs = 17_000,
  } = {}) {
    this.http = http;
    this.base = base.replace(/\/$/, '');
    this.origin = new URL(this.base).origin;
    this.log = logger;
    this.minGapMs = minGapMs;
    this.cacheTtlMs = cacheTtlMs;
    this.cache = new Map();
    this.username = null;
    this.loggedIn = false;
    this.lastRequestAt = 0;
    this.challengeRounds = 0;
    // phpBB refuses searches that arrive in quick succession ("You cannot make
    // another search so soon"), and the refusal page parses as zero results —
    // indistinguishable from "no such game" without this floor between queries.
    this.searchGapMs = searchGapMs;
    this.lastSearchAt = 0;
  }

  get jar() {
    return this.http.jar;
  }

  async #throttle() {
    const now = Date.now();
    const wait = this.lastRequestAt + this.minGapMs - now;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastRequestAt = Date.now();
  }

  async #challenge(originalUrl) {
    const path = new URL(originalUrl).pathname + new URL(originalUrl).search;
    await this.#throttle();
    const res = await this.http.get(this.origin + '/securitycheck' + path, {
      headers: { referer: this.base + '/' },
    });
    this.challengeRounds += 1;
    this.log('challenge hop', { status: res.status, rounds: this.challengeRounds });
    // The hop itself may 401/404 when the token is fresh; what matters is that
    // it consumed the token, so the caller retries the original URL.
    return res;
  }

  // Raw fetch with the challenge dance. `path` may be a path or absolute URL.
  async fetch(pathOrUrl, { method = 'GET', body, headers = {}, ttlMs = this.cacheTtlMs, force = false } = {}) {
    const url = /^https?:/.test(pathOrUrl) ? pathOrUrl : this.base + (pathOrUrl.startsWith('/') ? pathOrUrl : '/' + pathOrUrl);
    const cacheKey = `${method} ${url} ${body ?? ''}`;
    if (method === 'GET' && !force && ttlMs > 0) {
      const hit = this.cache.get(cacheKey);
      if (hit && Date.now() - hit.at < ttlMs) return hit.res;
    }

    let lastError = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await this.#throttle();
      let res;
      try {
        res = await this.http.request(url, {
          method,
          body,
          headers: { referer: this.base + '/', origin: this.origin, ...headers },
        });
      } catch (err) {
        lastError = err;
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }

      if (res.status === 401) {
        const token = TOKEN_RE.exec(res.body);
        if (token) {
          const expiry = EXPIRY_RE.exec(res.body);
          this.jar.put({ name: 'securitytoken', value: token[1], domain: 'cs.rin.ru', path: '/', secure: true });
          if (expiry) {
            this.jar.put({
              name: 'securitytoken_expiration',
              value: expiry[1],
              domain: 'cs.rin.ru',
              path: '/',
              secure: true,
            });
          }
          this.log('challenge received', { token: `${token[1].slice(0, 4)}…` });
          await this.#challenge(url);
          continue;
        }
        lastError = new RinError(`Unauthorized and no token at ${url}`, { url, body: res.body.slice(0, 400) });
        continue;
      }

      if (res.status === 429 || res.status >= 500) {
        lastError = new HttpError(`Forum returned ${res.status}`, { status: res.status, url });
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
        continue;
      }

      if (res.status >= 400) {
        throw new HttpError(`Forum returned ${res.status} for ${url}`, { status: res.status, url, body: res.body.slice(0, 400) });
      }

      if (method === 'GET' && ttlMs > 0 && !LOGIN_WALL_RE.test(res.body)) {
        this.cache.set(cacheKey, { at: Date.now(), res });
        if (this.cache.size > 120) {
          const oldest = [...this.cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
          this.cache.delete(oldest[0]);
        }
      }
      return res;
    }
    throw lastError ?? new RinError(`Request failed: ${url}`);
  }

  invalidateCache() {
    this.cache.clear();
  }

  async ensureSession() {
    // A cheap page that forces the challenge if the token cookie is missing.
    const res = await this.fetch('/index.php', { ttlMs: 5000 });
    return res.status === 200;
  }

  async login(username, password, { force = false } = {}) {
    if (!username || !password) throw new RinError('Missing forum credentials');
    if (this.loggedIn && !force && this.username === username) return { ok: true, username };

    this.invalidateCache();
    const page = await this.fetch('/ucp.php?mode=login', { force: true, ttlMs: 0 });
    if (/mode=logout/i.test(page.body)) {
      this.loggedIn = true;
      this.username = username;
      return { ok: true, username, alreadyLoggedIn: true };
    }
    const sid = /name="sid"\s+value="([^"]+)"/.exec(page.body)?.[1] ?? '';
    const formToken = /name="form_token"\s+value="([^"]+)"/.exec(page.body)?.[1];
    const creationTime = /name="creation_time"\s+value="([^"]+)"/.exec(page.body)?.[1];

    const fields = {
      username,
      password,
      autologin: 'on',
      viewonline: 'on',
      login: 'Login',
      redirect: 'index.php',
      sid,
    };
    if (formToken) fields.form_token = formToken;
    if (creationTime) fields.creation_time = creationTime;

    const res = await this.http.postForm(this.base + '/ucp.php?mode=login', fields, {
      headers: { referer: this.base + '/ucp.php?mode=login' },
    });

    const ok = /mode=logout/i.test(res.body) && !/name="password"/i.test(res.body);
    if (!ok) {
      const reason = /(You have specified an incorrect[^<]*|You have exceeded[^<]*|The specified username is currently inactive[^<]*)/i.exec(res.body)?.[1];
      throw new RinError(`Forum login failed${reason ? `: ${reason.trim()}` : ''}`, { status: res.status });
    }
    this.loggedIn = true;
    this.username = username;
    this.invalidateCache();
    this.log('logged in', { username });
    return { ok: true, username };
  }

  async whoami() {
    const res = await this.fetch('/index.php', { ttlMs: 5000 });
    // phpBB puts the account link behind a 90-odd character <img> inside the
    // logout anchor, so any bounded gap shorter than that reads as a guest.
    if (!/mode=logout/i.test(res.body)) return { loggedIn: false, username: null };
    const m = /Logout\s*\[\s*([^\]]+?)\s*\]/.exec(res.body);
    this.loggedIn = true;
    this.username = m ? m[1] : (this.username ?? null);
    return { loggedIn: true, username: this.username };
  }

  async index() {
    const res = await this.fetch('/index.php', { ttlMs: 300000 });
    return parseIndex(res.body);
  }

  async forum(forumId, { start = 0 } = {}) {
    const res = await this.fetch(`/viewforum.php?f=${Number(forumId)}${start ? `&start=${Number(start)}` : ''}`);
    if (LOGIN_WALL_RE.test(res.body)) {
      throw new RinError('This forum needs a signed-in session', {
        code: 'login-required',
        needsLogin: true,
        url: `${this.base}/viewforum.php?f=${Number(forumId)}`,
      });
    }
    const parsed = parseTopics(res.body);
    return { ...parsed, forumId: Number(forumId) };
  }

  async topic(topicId, { forumId, start = 0 } = {}) {
    const q = new URLSearchParams({ t: String(topicId) });
    if (forumId) q.set('f', String(forumId));
    if (start) q.set('start', String(start));
    const res = await this.fetch(`/viewtopic.php?${q.toString()}`);
    if (LOGIN_WALL_RE.test(res.body)) {
      throw new RinError('This topic needs a signed-in session', {
        code: 'login-required',
        needsLogin: true,
        url: `${this.base}/viewtopic.php?${q.toString()}`,
      });
    }
    const parsed = parseTopic(res.body);
    return { ...parsed, topicId: Number(topicId), forumId: forumId ? Number(forumId) : null, url: `${this.base}/viewtopic.php?${q.toString()}` };
  }

  async #searchPause() {
    const wait = this.lastSearchAt + this.searchGapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastSearchAt = Date.now();
  }

  async #searchOnce(keywords, terms, forumId = null) {
    const q = new URLSearchParams({
      keywords,
      terms,
      author: '',
      sc: '1',
      sf: 'titleonly',
      sr: 'topics',
      sk: 't',
      sd: 'd',
      st: '0',
      ch: '300',
      submit: 'Search',
    });
    // The forum filters server-side on fid[]; doing it client-side instead
    // truncates a "Steam Content Sharing" lookup to whatever the global top
    // page happened to contain.
    if (forumId) q.append('fid[]', String(Number(forumId)));
    const url = `/search.php?${q.toString()}`;

    let parsed = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await this.fetch(url, { ttlMs: attempt === 0 ? 600_000 : 0 });
      if (/cannot make another search|flood control/i.test(res.body)) {
        throw new RinError('the forum is rate-limiting searches', {
          code: 'search-flood',
          retryAfterMs: this.searchGapMs,
          url: this.base + url,
        });
      }
      parsed = parseSearchResults(res.body);
      // phpBB occasionally answers the first query after a login with a stub
      // page carrying no result block at all. That page is not "no results",
      // so it must not be cached and must not be believed.
      const answered = /Search found|No topics or posts met|Topics or posts/i.test(res.body);
      if (answered || parsed.topics.length) break;
      if (attempt === 0) await this.#searchPause();
    }
    return { ...parsed, keywords, terms, url: this.base + url };
  }

  /**
   * Title search, relaxed when the strict pass finds nothing: "Witcher 3" and
   * "Elden Ring" both miss with terms=all (the index wants every word to match
   * the exact spelling), but match with terms=any or on the distinctive word.
   * Each attempt is spaced by searchGapMs because the forum floods otherwise.
   */
  async search(keywords, { forumId = null, relax = true } = {}) {
    const query = String(keywords ?? '').trim();
    if (!query) return { keywords: query, total: 0, topics: [], url: '', terms: 'all' };

    const attempts = [['all', query]];
    if (relax) {
      attempts.push(['any', query]);
      const words = query.split(/\s+/).filter((w) => w.length >= 4);
      const longest = words.sort((a, b) => b.length - a.length)[0];
      if (longest && longest.toLowerCase() !== query.toLowerCase()) attempts.push(['all', longest]);
    }

    let first = null;
    for (const [terms, text] of attempts) {
      await this.#searchPause();
      const result = await this.#searchOnce(text, terms, forumId);
      first ??= result;
      if (result.topics.length) {
        const filtered = forumId ? result.topics.filter((t) => t.forumId === forumId) : result.topics;
        if (filtered.length) return { ...result, topics: filtered, keywords: query, attempts: attempts.length };
      }
    }
    return { ...first, keywords: query, attempts: attempts.length };
  }

  // Attachments and file downloads need the live session, so they bypass the
  // HTML cache and return a raw streamed response.
  async download(url, { referer } = {}) {
    const abs = /^https?:/.test(url) ? url : this.base + url;
    await this.#throttle();
    const controller = new AbortController();
    const cookie = this.jar.header(abs);
    const res = await fetch(abs, {
      headers: {
        'user-agent': this.http.userAgent,
        cookie,
        referer: referer ?? this.base + '/',
        accept: '*/*',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new HttpError(`Download failed ${res.status} for ${abs}`, { status: res.status, url: abs });
    }
    return { res, filename: filenameFromHeaders(res.headers, abs), total: Number(res.headers.get('content-length')) || null };
  }
}

export function filenameFromHeaders(headers, url) {
  const disposition = headers.get('content-disposition') || '';
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(disposition);
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  const raw = star?.[1] || plain?.[1];
  if (raw) {
    try {
      return decodeURIComponent(raw.trim().replace(/^"|"$/g, ''));
    } catch {
      return raw.trim();
    }
  }
  try {
    const p = new URL(url).pathname;
    const base = decodeURIComponent(p.split('/').filter(Boolean).pop() || '');
    return base || 'download.bin';
  } catch {
    return 'download.bin';
  }
}
