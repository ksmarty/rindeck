// HTTP for the forum: manual redirects so every hop's Set-Cookie lands in the
// jar, bounded retries, and a hard timeout per request.
import { CookieJar } from './cookiejar.js';

export const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class HttpError extends Error {
  constructor(message, { status, url, body } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

export class HttpClient {
  constructor({ jar = new CookieJar(), userAgent = DESKTOP_UA, timeoutMs = 30000, maxRedirects = 8 } = {}) {
    this.jar = jar;
    this.userAgent = userAgent;
    this.timeoutMs = timeoutMs;
    this.maxRedirects = maxRedirects;
  }

  /**
   * @param {string} url
   * @param {{ method?: string, headers?: Record<string,string>, body?: string, maxRedirects?: number, signal?: AbortSignal }} [options]
   */
  async request(url, { method = 'GET', headers = {}, body, maxRedirects = this.maxRedirects, signal } = {}) {
    let current = url;
    let currentMethod = method;
    let currentBody = body;
    let hops = 0;

    for (;;) {
      const res = await this.#once(current, { method: currentMethod, headers, body: currentBody, signal });
      const setCookies = typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [];
      this.jar.absorb(setCookies, current);

      const location = res.headers.get('location');
      if (REDIRECT_CODES.has(res.status) && location) {
        if (hops >= maxRedirects) {
          throw new HttpError(`Redirect limit exceeded at ${current}`, { status: res.status, url: current });
        }
        hops += 1;
        const next = new URL(location, current).toString();
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
          currentMethod = 'GET';
          currentBody = undefined;
        }
        await res.body?.cancel?.();
        current = next;
        continue;
      }

      const text = await res.text();
      return { status: res.status, headers: res.headers, url: current, body: text, redirects: hops };
    }
  }

  async #once(url, { method, headers, body, signal }) {
    const cookieHeader = this.jar.header(url);
    const merged = {
      'user-agent': this.userAgent,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9',
      ...headers,
    };
    if (cookieHeader && !merged.cookie) merged.cookie = cookieHeader;
    if (body !== undefined && merged['content-type'] === undefined) {
      merged['content-type'] = 'application/x-www-form-urlencoded';
    }
    if (signal?.aborted) throw new HttpError(`Request cancelled: ${url}`, { url });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await fetch(url, {
        method,
        headers: merged,
        body,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        if (signal?.aborted) throw new HttpError(`Request cancelled: ${url}`, { url });
        throw new HttpError(`Request timed out after ${this.timeoutMs}ms: ${url}`, { url });
      }
      throw new HttpError(`Network error for ${url}: ${err?.message || err}`, { url });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  get(url, opts) {
    return this.request(url, { ...opts, method: 'GET' });
  }

  postForm(url, fields, opts = {}) {
    const encoded = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) encoded.append(k, v ?? '');
    return this.request(url, {
      ...opts,
      method: 'POST',
      body: encoded.toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(opts.headers || {}) },
    });
  }
}
