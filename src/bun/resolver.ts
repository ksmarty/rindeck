// Decides whether a URL can be downloaded directly, and turns the forum's
// indirection (PrivateBin pastes, protected file hosts) into either a direct
// URL or a precise instruction for the user. Every verdict comes from a real
// HTTP response — nothing here guesses.
import { CookieJar } from '../core/rin/cookiejar.js';
import { HttpClient } from '../core/rin/http.js';

const CF_MARKERS = [
  /just a moment/i,
  /cf-chl/i,
  /challenge-platform/i,
  /attention required/i,
  /enable javascript and cookies/i,
  /ddos protection by/i,
];
const HTML_TYPES = /text\/html|application\/xhtml/i;
const BINARY_TYPES =
  /application\/(zip|x-7z-compressed|x-rar-compressed|octet-stream|x-iso9660-image|x-msdownload|gzip|x-gzip|x-tar|vnd\.rar)|application\/(x-)?zip-compressed|application\/vnd\.rar/i;

const FILE_HOSTS = [
  'pixeldrain.com', 'pixeldrain.dev', 'fuckingfast.co', 'fichier.com', 'mediafire.com', 'mega.nz',
  'gofile.io', 'buzzheavier.com', '1cloudfile.com', 'rapidgator.net', 'nitroflare.com', 'datanodes.to',
  'mixdrop.co', 'vikingfile.com', 'send.now', 'rootz.so', 'workupload.com', 'krakenfiles.com',
  'uploadhaven.com', 'hexload.com', 'megaup.net', 'dailyuploads.net', 'usersdrive.com',
  'drop.download', 'uploadrar.com', 'filecrypt.cc', 'shrinke.me', 'qiwi.gg', 'akirabox.com',
  '1fichier.com', 'buzzheavier.pro', 'pixeldrain.net', 'gofile.link', 'fileditch.com',
  'swisstransfer.com', 'transfer.sh', 'catbox.moe', 'anonfiles.com', 'mega.io',
];

export type SourceKind = 'direct' | 'paste' | 'protected' | 'dead' | 'unknown';

export type SourceProbe = {
  ok: boolean;
  url: string;
  kind: SourceKind;
  status: number | null;
  filename: string | null;
  size: number | null;
  contentType: string | null;
  host: string;
  reason: string;
  /** True when start_download can use this URL as-is. */
  direct: boolean;
};

export type PasteLink = { url: string; kind: 'file' | 'host' | 'web'; service: string; text?: string };

export type PasteResolution = {
  ok: boolean;
  url: string;
  via: 'http' | 'browser' | 'manual';
  encrypted: boolean;
  unlocked: boolean;
  text: string | null;
  links: PasteLink[];
  needsUserAction: boolean;
  error?: string;
};

/** A reader that renders JavaScript-gated pages inside a real browser engine. */
export type BrowserReader = {
  read(url: string): Promise<{ ok: boolean; text: string | null; links?: string[]; error: string | null }>;
};

export function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Server-supplied names land on disk, so they are reduced to a leaf name: no
 * separators, no traversal, no reserved characters on Windows.
 */
export function safeName(name: string): string {
  return name
    .replace(/[\\/]+/g, '_')
    .replace(/[\u0000-\u001f<>:"|?*]/g, '')
    .replace(/^\.+/, '')
    .slice(0, 180)
    .trim();
}

export function isPasteUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (/privatebin|rinuploads|pastebin/i.test(parsed.host)) return true;
    return /^\?[0-9a-f]{16}$/i.test(parsed.search) && parsed.hash.length > 20;
  } catch {
    return false;
  }
}

/**
 * filecrypt.cc container pages list one entry per host mirror. They are
 * Cloudflare-gated like the paste host, so they resolve through the browser
 * engine too — but their rendered text carries the mirror buttons, not URLs.
 */
export function isContainerUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /(^|\.)filecrypt\.(cc|to)$/i.test(parsed.host) && /\/container\//i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isFileHost(url: string): boolean {
  const host = hostOf(url);
  return FILE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

export function filenameFrom(url: string, contentDisposition: string | null): string | null {
  if (contentDisposition) {
    const star = /filename\*=UTF-8''([^;]+)/i.exec(contentDisposition);
    if (star) {
      try {
        const decoded = safeName(decodeURIComponent(star[1].trim()));
        if (decoded) return decoded;
      } catch {
        /* malformed percent-encoding: fall through to the plain parameter */
      }
    }
    const plain = /filename="?([^";]+)"?/i.exec(contentDisposition);
    if (plain) {
      const decoded = safeName(plain[1].trim());
      if (decoded) return decoded;
    }
  }
  try {
    const path = new URL(url).pathname;
    const last = decodeURIComponent(path.split('/').filter(Boolean).pop() ?? '');
    if (last && /\.[a-z0-9]{2,5}$/i.test(last)) return last;
  } catch {
    /* an unparsable URL has no derivable filename */
  }
  return null;
}

export function extractUrls(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s"'<>()\\]+/gi) ?? [];
  const cleaned = found.map((u) => u.replace(/[.,;:)\]}>]+$/, ''));
  return [...new Set(cleaned)];
}

function sizeFromHeaders(headers: Headers): number | null {
  const range = headers.get('content-range');
  if (range) {
    const m = /\/(\d+)$/.exec(range);
    if (m) return Number(m[1]);
  }
  const length = headers.get('content-length');
  if (length && /^\d+$/.test(length)) return Number(length);
  return null;
}

export class SourceResolver {
  private readonly client: HttpClient;
  private readonly jar: CookieJar;
  private reader: BrowserReader | null = null;

  constructor(opts: { jar?: CookieJar; userAgent?: string } = {}) {
    this.jar = opts.jar ?? new CookieJar();
    this.client = new HttpClient({ jar: this.jar, userAgent: opts.userAgent, timeoutMs: 25000 });
  }

  /** Gives the resolver a browser engine for JS-gated paste hosts. */
  attachBrowser(reader: BrowserReader): void {
    this.reader = reader;
  }

  /** Shares the forum's authenticated cookie jar, so download/file.php works. */
  attachJar(jar: CookieJar): void {
    for (const cookie of jar.toJSON()) this.jar.put(cookie);
  }

  private async attempt(url: string, referer: string | null): Promise<{ status: number; headers: Headers; body: string }> {
    const base: Record<string, string> = { accept: '*/*' };
    if (referer) base['referer'] = referer;
    try {
      const res = await this.client.request(url, { method: 'HEAD', headers: base });
      const type = res.headers.get('content-type') ?? '';
      const usable =
        res.status < 400 && (sizeFromHeaders(res.headers) !== null || res.headers.get('content-disposition') !== null);
      if (usable || (res.status >= 200 && res.status < 300 && type !== '' && !HTML_TYPES.test(type))) {
        return { status: res.status, headers: res.headers, body: '' };
      }
      if (res.status === 404 || res.status === 410) return { status: res.status, headers: res.headers, body: '' };
    } catch {
      /* a host that rejects HEAD says nothing about the GET; probe it below */
    }
    // Many file hosts reject HEAD outright, so a ranged GET is the real probe.
    const res = await this.client.request(url, {
      method: 'GET',
      headers: { ...base, range: 'bytes=0-2047' },
    });
    return { status: res.status, headers: res.headers, body: res.body.slice(0, 4000) };
  }

  async inspect(url: string, opts: { referer?: string | null } = {}): Promise<SourceProbe> {
    const referer = opts.referer ?? null;
    const host = hostOf(url);
    let status: number | null = null;
    let headers: Headers | null = null;
    let body = '';
    try {
      const res = await this.attempt(url, referer);
      status = res.status;
      headers = res.headers;
      body = res.body;
    } catch (err) {
      return {
        ok: false,
        url,
        kind: 'unknown',
        status: null,
        filename: filenameFrom(url, null),
        size: null,
        contentType: null,
        host,
        reason: `request failed: ${err instanceof Error ? err.message : String(err)}`,
        direct: false,
      };
    }

    const contentType = headers.get('content-type');
    const filename = filenameFrom(url, headers.get('content-disposition'));
    const size = sizeFromHeaders(headers);
    const challenged = CF_MARKERS.some((re) => re.test(body)) || headers.get('cf-mitigated') === 'challenge';

    const done = (kind: SourceKind, reason: string, direct = false): SourceProbe => ({
      ok: kind === 'direct' || kind === 'protected' || kind === 'dead',
      url,
      kind,
      status,
      filename,
      size,
      contentType,
      host,
      reason,
      direct,
    });

    if (status !== null && (status === 404 || status === 410)) return done('dead', `HTTP ${status}`);
    if (challenged) return done('protected', `Cloudflare challenge on ${host} (HTTP ${status})`);
    if (status !== null && status >= 400) return done('unknown', `HTTP ${status} from ${host}`);

    const looksBinary =
      (contentType !== null && BINARY_TYPES.test(contentType)) || headers?.get('content-disposition') !== null;
    if (looksBinary && filename) return done('direct', `${contentType ?? 'unknown type'}, ${filename}`);
    if (contentType && HTML_TYPES.test(contentType)) {
      return done(
        'protected',
        isFileHost(url) ? `${host} serves an HTML page — that link needs a browser` : `${host} serves an HTML page`,
      );
    }
    if (status !== null && status < 400) {
      return done('unknown', `HTTP ${status}, type ${contentType ?? 'unknown'}, no filename`);
    }
    return done('unknown', `unexpected response from ${host}`);
  }

  /**
   * Pastes on privatebin.rinuploads.org sit behind a Cloudflare managed
   * challenge, so the ciphertext never reaches a non-browser client. Try the
   * JSON API first (costs one request, works when the challenge is off), then
   * hand the URL back as a manual step instead of pretending to fail.
   */
  async resolvePaste(url: string): Promise<PasteResolution> {
    const bare = url.split('#')[0];
    const key = url.includes('#') ? url.slice(url.indexOf('#') + 1) : '';
    const manual = (reason: string, encrypted = false): PasteResolution => ({
      ok: false,
      url,
      via: 'manual',
      encrypted,
      unlocked: false,
      text: null,
      links: [],
      needsUserAction: true,
      error: reason,
    });

    // Cloudflare answers plain HTTP with a challenge page, so a real engine is
    // the only way to see a rinuploads paste. It costs ~5s, so it runs last.
    const viaBrowser = async (reason: string, encrypted = false): Promise<PasteResolution> => {
      if (!this.reader) return manual(reason, encrypted);
      let read: { ok: boolean; text: string | null; error: string | null; links?: string[] };
      try {
        read = await this.reader.read(url);
      } catch (err) {
        return manual(`${reason}; browser read failed: ${err instanceof Error ? err.message : String(err)}`, encrypted);
      }
      if (!read.ok || !read.text) {
        return manual(`${reason}; ${read.error ?? 'browser read returned nothing'}`, encrypted);
      }
      return {
        ok: true,
        url,
        via: 'browser',
        encrypted,
        unlocked: true,
        text: read.text,
        links: mergeLinks(read.text, read.links ?? []),
        needsUserAction: false,
      };
    };

    let response;
    try {
      response = await this.client.request(bare, {
        method: 'GET',
        headers: { 'x-requested-with': 'JSONHttpRequest', accept: 'application/json' },
      });
    } catch (err) {
      return manual(`paste host unreachable: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (response.status !== 200) {
      const blocked = CF_MARKERS.some((re) => re.test(response.body));
      if (blocked) return viaBrowser('paste host answered with a Cloudflare challenge', key.length > 0);
      return manual(`paste host answered HTTP ${response.status}`);
    }

    let payload: { status?: number; data?: string; message?: string };
    try {
      payload = JSON.parse(response.body) as typeof payload;
    } catch {
      return viaBrowser('paste host returned HTML instead of paste data');
    }
    if (!payload.data) return viaBrowser(payload.message ?? 'paste host returned no data');

    const encrypted = payload.data.includes('?');
    if (encrypted) {
      return viaBrowser(
        key
          ? 'paste is encrypted and its host refuses non-browser clients'
          : 'paste is encrypted and the URL carries no key',
        true,
      );
    }

    const text = Buffer.from(payload.data, 'base64').toString('utf8');
    return {
      ok: true,
      url,
      via: 'http',
      encrypted: false,
      unlocked: true,
      text,
      links: linksFromText(text),
      needsUserAction: false,
    };
  }

  async resolve(url: string, opts: { referer?: string | null } = {}): Promise<SourceProbe | PasteResolution> {
    if (isPasteUrl(url)) return this.resolvePaste(url);
    if (isContainerUrl(url)) return this.resolveContainer(url);
    return this.inspect(url, opts);
  }

  /**
   * A filecrypt container holds the mirror list for one game. Rendering it in
   * the browser engine yields the mirror buttons; the text alone names the
   * hosts, so both the text and the anchor hrefs are merged into the result.
   */
  async resolveContainer(url: string): Promise<PasteResolution> {
    const manual = (reason: string): PasteResolution => ({
      ok: false,
      url,
      via: 'manual',
      encrypted: false,
      unlocked: false,
      text: null,
      links: [],
      needsUserAction: true,
      error: reason,
    });
    if (!this.reader) return manual('container host needs a browser engine, none attached');
    let read: { ok: boolean; text: string | null; links?: string[]; error: string | null };
    try {
      read = await this.reader.read(url);
    } catch (err) {
      return manual(`browser read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!read.ok || !read.text) return manual(read.error ?? 'container page rendered nothing');
    const links = mergeLinks(read.text, read.links ?? []);
    return {
      ok: true,
      url,
      via: 'browser',
      encrypted: false,
      unlocked: true,
      text: read.text,
      links,
      needsUserAction: false,
      error: links.length ? undefined : 'container rendered but listed no mirrors',
    };
  }
}

/**
 * Pastes carry URLs in their text; container pages carry them in anchors. Both
 * shapes are merged here so callers get one de-duplicated list.
 */
export function mergeLinks(text: string, hrefs: string[]): PasteLink[] {
  const seen = new Set<string>();
  const out: PasteLink[] = [];
  const push = (url: string) => {
    const key = url.replace(/#$/, '');
    if (!/^https?:\/\//i.test(key) || seen.has(key)) return;
    if (/filecrypt|privatebin|rinuploads/i.test(hostOf(key))) return;
    seen.add(key);
    out.push({ url: key, kind: isFileHost(key) ? 'file' : 'host', service: hostOf(key) });
  };
  for (const url of extractUrls(text)) push(url);
  for (const url of hrefs) push(url);
  return out;
}

export function linksFromText(text: string): PasteLink[] {
  return extractUrls(text).map((url) => ({
    url,
    kind: isFileHost(url) ? 'file' : 'host',
    service: hostOf(url),
  }));
}
