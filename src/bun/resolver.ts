// Decides whether a URL can be downloaded directly, and turns the forum's
// indirection (PrivateBin pastes, protected file hosts) into either a direct
// URL or a precise instruction for the user. Every verdict comes from a real
// HTTP response — nothing here guesses.
import { CookieJar } from '../core/rin/cookiejar.js';
import { HttpClient } from '../core/rin/http.js';
import { canResolveHost, resolveHost } from './hosts.ts';
import type { HostCandidate } from './hosts.ts';

const CF_MARKERS = [
  /just a moment/i,
  /cf-chl/i,
  /challenge-platform/i,
  /attention required/i,
  /enable javascript and cookies/i,
  /ddos protection by/i,
];
// A container lists many mirrors; a handful is enough to start a download.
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

export type SourceKind = 'direct' | 'host-page' | 'paste' | 'protected' | 'dead' | 'unknown';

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
  /** Populated for a host landing page whose real file links were resolved. */
  candidates?: HostCandidate[];
  hostNote?: string;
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
  /** Set when the page stopped at a wall: a person has to clear it. */
  blocked?: 'captcha' | 'cloudflare' | 'lock' | null;
  /** Where the mirror click finally landed, when a person clicked through. */
  landedOn?: string | null;
  error?: string;
};

/** A reader that renders JavaScript-gated pages inside a real browser engine. */
export type BrowserRead = {
  ok: boolean;
  text: string | null;
  links?: string[];
  error: string | null;
  challenge?: 'cloudflare' | 'captcha' | 'lock' | null;
  /** The URL the page ended on, for a read that followed a click-through. */
  finalUrl?: string | null;
};

export type BrowserReader = {
  read(url: string, options?: { signal?: AbortSignal }): Promise<BrowserRead>;
};

/** A reader that shows the page to the user, for walls only they can pass. */
export type InteractiveReader = {
  readInteractive(
    url: string,
    options?: { timeoutMs?: number; title?: string; until?: 'usable' | 'offsite'; signal?: AbortSignal },
  ): Promise<BrowserRead>;
  /** Optional: a window that catches the file a host page starts downloading. */
  captureDownload?(
    url: string,
    options?: { timeoutMs?: number; title?: string; signal?: AbortSignal },
  ): Promise<{
    ok: boolean;
    page: string;
    url: string | null;
    filename: string | null;
    ms: number;
    error: string | null;
    needsUserAction: boolean;
  }>;
};

/** What a host-page capture produced. */
export type HostCapture = {
  ok: boolean;
  url: string;
  file: string | null;
  filename: string | null;
  ms: number;
  needsUserAction: boolean;
  error: string | null;
};

// Ad and analytics hosts that ride along on a rendered container page. They are
// never a download, and keeping them would send the agent chasing captcha ads.
const PAGE_NOISE = [
  'cutcaptcha.net', 'duckier.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cloudflareinsights.com',
  'googletagmanager.com', 'google-analytics.com', 'gstatic.com', 'challenges.cloudflare.com', 'jquery.com',
  'cloudflare.com', 'cdnjs.cloudflare.com', 'unpkg.com', 'jsdelivr.net', 'hcaptcha.com', 'recaptcha.net',
];

// filecrypt's captcha, its ad farm and the challenge CDNs behind them.
const WALL_HOSTS = [
  'filecrypt.cc',
  'filecrypt.to',
  'cutcaptcha.net',
  'duckier.com',
  'cloudflare.com',
  'challenges.cloudflare.com',
  'google.com',
];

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
  private interactive: InteractiveReader | null = null;

  constructor(opts: { jar?: CookieJar; userAgent?: string } = {}) {
    this.jar = opts.jar ?? new CookieJar();
    this.client = new HttpClient({ jar: this.jar, userAgent: opts.userAgent, timeoutMs: 25000 });
  }

  /** Gives the resolver a browser engine for JS-gated paste hosts. */
  attachBrowser(reader: BrowserReader): void {
    this.reader = reader;
  }

  /** Attaches the visible reader used when a captcha needs a click. */
  attachInteractive(reader: InteractiveReader): void {
    this.interactive = reader;
  }

  /** Shares the forum's authenticated cookie jar, so download/file.php works. */
  attachJar(jar: CookieJar): void {
    for (const cookie of jar.toJSON()) this.jar.put(cookie);
  }

  private async attempt(
    url: string,
    referer: string | null,
    signal?: AbortSignal,
  ): Promise<{ status: number; headers: Headers; body: string }> {
    const base: Record<string, string> = { accept: '*/*' };
    if (referer) base['referer'] = referer;
    try {
      const res = await this.client.request(url, { method: 'HEAD', headers: base, signal });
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
      signal,
    });
    return { status: res.status, headers: res.headers, body: res.body.slice(0, 4000) };
  }

  async inspect(url: string, opts: { referer?: string | null; signal?: AbortSignal } = {}): Promise<SourceProbe> {
    const referer = opts.referer ?? null;
    const host = hostOf(url);
    let status: number | null = null;
    let headers: Headers | null = null;
    let body = '';
    try {
      const res = await this.attempt(url, referer, opts.signal);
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
      // A host landing page is not a dead end: the resolver for that host knows
      // the exact API call that yields the streaming URL.
      if (canResolveHost(url)) {
        const resolved = await resolveHost(this.client, url);
        return {
          ...done(
            resolved.ok ? 'host-page' : 'protected',
            resolved.ok
              ? `${host} page resolved to ${resolved.candidates.length} file link(s)`
              : `${host} page needs a browser: ${resolved.error ?? 'no resolver'}`,
            resolved.ok && resolved.candidates.length === 1,
          ),
          candidates: resolved.candidates,
          hostNote: resolved.error,
        };
      }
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
  async resolvePaste(url: string, opts: { signal?: AbortSignal } = {}): Promise<PasteResolution> {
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
      let read: BrowserRead;
      try {
        read = await this.reader.read(url, { signal: opts.signal });
      } catch (err) {
        return manual(`${reason}; browser read failed: ${err instanceof Error ? err.message : String(err)}`, encrypted);
      }
      if (!read.ok || !read.text) {
        const detail = `${reason}; ${read.error ?? 'browser read returned nothing'}`;
        const blocked = read.challenge ?? null;
        return blocked ? { ...manual(detail, encrypted), blocked } : manual(detail, encrypted);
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

  /**
   * Resolves a paste with the user in the loop. rinuploads sits behind a
   * Cloudflare managed challenge that a hidden window can be refused; a visible
   * window lets the person clear it once. The clearance cookie then sticks for
   * every later headless read, because all windows share one webview profile.
   */
  async resolvePasteInteractive(
    url: string,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<PasteResolution> {
    const manual = (reason: string, blocked: 'captcha' | 'cloudflare' | 'lock' | null = null): PasteResolution => ({
      ok: false,
      url,
      via: 'manual',
      encrypted: false,
      unlocked: false,
      text: null,
      links: [],
      needsUserAction: true,
      blocked,
      error: reason,
    });
    if (!this.interactive) return manual('no interactive reader attached; open the paste in a browser');
    let read: BrowserRead;
    try {
      read = await this.interactive.readInteractive(url, {
        timeoutMs: options.timeoutMs ?? 180_000,
        until: 'usable',
        title: 'RinDeck — clear the check, then the paste appears',
        signal: options.signal,
      });
    } catch (err) {
      return manual(`interactive read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!read.ok || !read.text) {
      return manual(read.error ?? 'paste page rendered nothing', read.challenge ?? null);
    }
    return {
      ok: true,
      url,
      via: 'manual',
      encrypted: url.includes('#'),
      unlocked: true,
      text: read.text,
      links: mergeLinks(read.text, read.links ?? []),
      needsUserAction: false,
      blocked: null,
    };
  }

  async resolve(url: string, opts: { referer?: string | null; signal?: AbortSignal } = {}): Promise<SourceProbe | PasteResolution> {
    if (isPasteUrl(url)) return this.resolvePaste(url, { signal: opts.signal });
    if (isContainerUrl(url)) return this.resolveContainer(url, { signal: opts.signal });
    return this.inspect(url, opts);
  }

  /**
   * A filecrypt container holds the mirror list for one game behind a captcha.
   * A headless render only ever reaches that wall, so this path exists to say so
   * precisely: the cure is `resolveContainerInteractive`, with the person's click.
   */
  async resolveContainer(url: string, opts: { signal?: AbortSignal } = {}): Promise<PasteResolution> {
    if (!this.reader) return this.containerManual(url, 'container host needs a browser engine, none attached');
    let read: BrowserRead;
    try {
      read = await this.reader.read(url, { signal: opts.signal });
    } catch (err) {
      return this.containerManual(url, `browser read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (read.challenge === 'captcha') {
      return this.containerManual(url, 'the container is captcha-gated: a person has to clear it', 'captcha');
    }
    if (!read.ok || !read.text) return this.containerManual(url, read.error ?? 'container page rendered nothing', read.challenge ?? null);
    return this.finishContainer(url, read);
  }

  /**
   * Resolves a container with the user in the loop. The window opens on the
   * container; the person clears the captcha and the reader clicks the first
   * mirror from inside that session, so the window leaves filecrypt on its own
   * and closes once the host page has rendered. Bounded by `timeoutMs`.
   */
  async resolveContainerInteractive(
    url: string,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<PasteResolution> {
    if (!this.interactive) {
      const fallback = await this.resolveContainer(url, { signal: options.signal });
      if (!fallback.needsUserAction) return fallback;
      return this.containerManual(url, 'no interactive reader attached; open the container in a browser', fallback.blocked ?? null);
    }
    let read: BrowserRead;
    try {
      read = await this.interactive.readInteractive(url, {
        timeoutMs: options.timeoutMs ?? 300_000,
        until: 'offsite',
        title: 'RinDeck — clear the captcha and the window closes on its own',
        signal: options.signal,
      });
    } catch (err) {
      return this.containerManual(url, `interactive read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (read.challenge) return this.containerManual(url, read.error ?? 'the challenge was not cleared', read.challenge);
    const landed = read.finalUrl && !isWallHost(read.finalUrl) ? read.finalUrl : null;
    return this.finishContainer(url, read, { landed });
  }

  /**
   * Most Steam-Content-Sharing mirrors are host pages, not files: the page runs
   * its own countdown and then starts the transfer. No HTTP client can see the
   * URL that transfer reads, so a real window catches it and hands it back for
   * the download manager to run — with resume, pause and the app's own progress.
   */
  async captureHost(url: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<HostCapture> {
    const none = (error: string): HostCapture => ({
      ok: false,
      url,
      file: null,
      filename: null,
      ms: 0,
      needsUserAction: true,
      error,
    });
    if (!this.interactive) return none('this build has no browser window to catch a download in');
    if (typeof this.interactive.captureDownload !== 'function') {
      return none('the attached reader cannot catch downloads');
    }
    const caught = await this.interactive.captureDownload(url, {
      timeoutMs: options.timeoutMs ?? 180_000,
      title: 'RinDeck — the download starts in this window',
      signal: options.signal,
    });
    if (!caught.ok || !caught.url) return none(caught.error ?? 'no download started');
    return {
      ok: true,
      url,
      file: caught.url,
      filename: caught.filename,
      ms: caught.ms,
      needsUserAction: false,
      error: null,
    };
  }

  private containerManual(url: string, reason: string, blocked: 'captcha' | 'cloudflare' | 'lock' | null = null): PasteResolution {
    return {
      ok: false,
      url,
      via: 'manual',
      encrypted: false,
      unlocked: false,
      text: null,
      links: [],
      needsUserAction: true,
      blocked,
      error: reason,
    };
  }

  /**
   * Reads a rendered container into links. filecrypt resolves a /Link/<hash>
   * mirror only inside the session that passed its captcha — a fresh load of one
   * of those hrefs lands on an ad farm (verified three times) — so those hrefs are
   * never offered as candidates. Only a click that actually landed somewhere, or
   * a host link printed in the page, counts.
   */
  private finishContainer(
    url: string,
    read: BrowserRead,
    opts: { landed?: string | null } = {},
  ): PasteResolution {
    const text = read.text ?? '';
    const direct = mergeLinks(text, read.links ?? []).filter(
      (link) => !isPageNoise(link.url) && !isMirrorEntry(link.url),
    );
    const landedLinks: PasteLink[] = opts.landed
      ? [{ url: opts.landed, kind: isFileHost(opts.landed) ? 'host' : 'web', service: hostOf(opts.landed) }]
      : [];
    const links = dedupeLinks([...landedLinks, ...direct]);
    const mirrorsListed = (read.links ?? []).some(isMirrorEntry);

    if (!links.length) {
      const reason = mirrorsListed
        ? 'the container lists its mirrors as buttons — clear the check and click one in the window'
        : 'the container rendered but listed no mirrors';
      return this.containerManual(url, reason, mirrorsListed ? 'captcha' : null);
    }

    return {
      ok: true,
      url,
      via: opts.landed ? 'manual' : 'browser',
      encrypted: false,
      unlocked: true,
      text: text.slice(0, 20000),
      links,
      needsUserAction: false,
      blocked: null,
      landedOn: opts.landed ?? null,
    };
  }
}

/** filecrypt's per-mirror landing page, and a container that nests another. */
export function isMirrorEntry(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (!/(^|\.)filecrypt\.(cc|to)$/i.test(parsed.host)) return false;
    return /\/(link|container)\//i.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * The first /Link/ mirror on a container page, for the reader that clicks one
 * itself once the captcha is cleared. Null when the window has already left the
 * wall's hosts or the page lists no mirror.
 */
export function firstMirror(sample: { href: string; links: string[] }): string | null {
  if (!sample.href || !isWallHost(sample.href)) return null;
  return sample.links.find((link) => isMirrorEntry(link) && /\/link\//i.test(link)) ?? null;
}

/** Hosts that belong to a wall or its ads, never to the file itself. */
export function isWallHost(url: string): boolean {
  const host = hostOf(url);
  return WALL_HOSTS.some((wall) => host === wall || host.endsWith(`.${wall}`));
}

export function isPageNoise(url: string): boolean {
  const host = hostOf(url);
  return PAGE_NOISE.some((noise) => host === noise || host.endsWith(`.${noise}`));
}

function dedupeLinks(links: PasteLink[]): PasteLink[] {
  const seen = new Set<string>();
  const out: PasteLink[] = [];
  for (const link of links) {
    if (seen.has(link.url)) continue;
    seen.add(link.url);
    out.push(link);
  }
  return out;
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
