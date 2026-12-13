// Minimal RFC6265 cookie jar: enough for phpBB sessions and the forum's
// challenge cookies, without pulling in a dependency.

function defaultPathFor(pathname) {
  if (!pathname.startsWith('/')) return '/';
  const idx = pathname.lastIndexOf('/');
  if (idx <= 0) return '/';
  return pathname.slice(0, idx);
}

function domainMatches(host, cookieDomain) {
  if (!cookieDomain) return false;
  if (host === cookieDomain) return true;
  return host.endsWith('.' + cookieDomain);
}

function pathMatches(requestPath, cookiePath) {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/';
}

export class CookieJar {
  constructor(cookies = []) {
    this.cookies = new Map();
    for (const c of cookies) this.put(c);
  }

  static key(c) {
    return `${c.domain}|${c.path}|${c.name}`;
  }

  put(cookie) {
    const c = {
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path || '/',
      secure: Boolean(cookie.secure),
      httpOnly: Boolean(cookie.httpOnly),
      hostOnly: cookie.hostOnly !== false,
      expires: cookie.expires ?? null,
    };
    if (c.expires !== null && c.expires <= Date.now()) {
      this.cookies.delete(CookieJar.key(c));
      return;
    }
    this.cookies.set(CookieJar.key(c), c);
  }

  // Parses Set-Cookie headers from a response for the request URL.
  absorb(setCookieHeaders, url) {
    const u = new URL(url);
    for (const raw of setCookieHeaders || []) {
      const parts = String(raw).split(';');
      const [pair, ...attrs] = parts;
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!name) continue;
      const cookie = {
        name,
        value,
        domain: u.hostname,
        path: defaultPathFor(u.pathname),
        secure: false,
        hostOnly: true,
        expires: null,
      };
      for (const attr of attrs) {
        const [k, ...rest] = attr.split('=');
        const key = k.trim().toLowerCase();
        const val = rest.join('=').trim();
        if (key === 'domain' && val) {
          cookie.domain = val.replace(/^\./, '').toLowerCase();
          cookie.hostOnly = false;
        } else if (key === 'path' && val) {
          cookie.path = val;
        } else if (key === 'secure') {
          cookie.secure = true;
        } else if (key === 'httponly') {
          cookie.httpOnly = true;
        } else if (key === 'max-age' && val !== '') {
          const secs = Number(val);
          if (Number.isFinite(secs)) cookie.expires = Date.now() + secs * 1000;
        } else if (key === 'expires' && val) {
          const t = Date.parse(val);
          if (!Number.isNaN(t)) cookie.expires = t;
        }
      }
      this.put(cookie);
    }
  }

  header(url) {
    const u = new URL(url);
    const now = Date.now();
    const out = [];
    for (const [key, c] of this.cookies) {
      if (c.expires !== null && c.expires <= now) {
        this.cookies.delete(key);
        continue;
      }
      if (c.secure && u.protocol !== 'https:') continue;
      if (!domainMatches(u.hostname, c.domain)) continue;
      if (!pathMatches(u.pathname || '/', c.path)) continue;
      out.push(`${c.name}=${c.value}`);
    }
    return out.join('; ');
  }

  get(name, url) {
    for (const c of this.cookies.values()) {
      if (c.name !== name) continue;
      if (url && !domainMatches(new URL(url).hostname, c.domain)) continue;
      return c.value;
    }
    return null;
  }

  clear() {
    this.cookies.clear();
  }

  toJSON() {
    return [...this.cookies.values()];
  }

  static fromJSON(data) {
    return new CookieJar(Array.isArray(data) ? data : []);
  }
}
