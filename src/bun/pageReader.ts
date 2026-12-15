/**
 * Renders JavaScript-gated pages inside a real browser engine and hands their
 * readable text and links back to Bun.
 *
 * Everything past the forum sits behind Cloudflare: the PrivateBin pastes on
 * privatebin.rinuploads.org, and the filecrypt.cc containers that newer Steam
 * Content Sharing threads link to instead. Both answer plain HTTP clients with
 * "Just a moment..." — including PrivateBin's own JSON API and filecrypt's
 * container HTML — so the only reliable reader is a real renderer.
 *
 * The window is sandbox:true, so a remote page gets no RPC access to Bun; the
 * only channel out is a location.hash write that this class listens for.
 *
 * A challenge that is still up after RELOAD_AFTER_MS triggers one reload, which
 * is what unsticks a stale Cloudflare token.
 */
import { BrowserWindow } from 'electrobun/main';

import { firstMirror, isWallHost } from './resolver.ts';

export type ReadChallenge = 'cloudflare' | 'captcha' | 'lock';

export type PageRead = {
  ok: boolean;
  url: string;
  text: string | null;
  links: string[];
  partial: string | null;
  error: string | null;
  /** Set when the page stopped at a wall instead of rendering its content. */
  challenge: ReadChallenge | null;
  /** Where an interactive window ended up, when the person clicked through. */
  finalUrl: string | null;
  ms: number;
};

/**
 * Where an interactive read stops:
 * - 'usable'  — the page shows its content (a paste's links are visible);
 * - 'offsite' — the window has left the wall's hosts (a mirror was clicked, or
 *               the reader clicked the first mirror itself once the wall cleared).
 */
export type ReadUntil = 'usable' | 'offsite';

/**
 * A file URL caught from a host page's own download.
 *
 * Hosts like vikingfile, rootz.so and clicknupload never answer with the file:
 * their page runs a countdown, then starts the transfer itself. The webview
 * reports that as `download-started`, which carries the URL the transfer is
 * reading — the one thing the app cannot compute from the page HTML.
 */
export type CapturedDownload = {
  ok: boolean;
  /** Where the page was opened. */
  page: string;
  /** The file URL the host started downloading, when it started one. */
  url: string | null;
  filename: string | null;
  ms: number;
  error: string | null;
  /** True when the window closed or timed out before a transfer started. */
  needsUserAction: boolean;
};

// Where a read stops: 'offsite' waits until the window has left the wall's hosts
// for the host the person clicked through to.
function isWallUrl(href: string): boolean {
  if (!href) return true;
  try {
    return isWallHost(href);
  } catch {
    return true;
  }
}

const CHALLENGE_MARKERS = [/just a moment/i, /cf-chl/i, /checking your browser/i, /attention required/i];
// filecrypt answers a headless render with a cutcaptcha interstitial. No amount
// of waiting clears it: a person has to click, which is why an interactive read
// exists at all.
const CAPTCHA_MARKERS = [
  /\[RD_CAPTCHA\]/,
  /cutcaptcha/i,
  /hcaptcha/i,
  /recaptcha/i,
  /cf-turnstile/i,
  /verify (that )?you are (a )?human/i,
  /i'?m not a robot/i,
  /complete the captcha/i,
];
const CAPTCHA_DOM = ['iframe[src*="cutcaptcha"]', 'iframe[src*="hcaptcha"]', 'iframe[src*="recaptcha"]', 'div.cf-turnstile', '.cutcaptcha', '#captcha'];
// PrivateBin asks for a password before it decrypts. Forum pastes use the same
// site-wide one, so the reader can answer it without the user in the room.
const LOCK_MARKERS = [/enter the password/i, /password required/i, /this paste is password protected/i];
const DEFAULT_PASTE_PASSWORD = 'cs.rin.ru';
const POLL_MS = 1000;
const DEADLINE_MS = 30_000;
const RELOAD_AFTER_MS = 9_000;
const MAX_LINKS = 200;

const SCRAPE = (attempt: number, password: string) => `
(() => {
  try {
    // Unlock first: PrivateBin renders the prompt in place of the paste, so a
    // scrape before this runs sees the question and not the answer.
    const field = document.querySelector('input#password, input[name="password"]');
    if (field && !window.__rdUnlocked) {
      window.__rdUnlocked = 1;
      field.value = ${JSON.stringify(password)};
      field.dispatchEvent(new Event('input', { bubbles: true }));
      const unlock = document.querySelector('#passworddecrypt, button#passworddecrypt');
      if (unlock) unlock.click();
      else if (field.form) field.form.submit();
    }
    const plain = document.querySelector('#plaintext');
    const body = document.body ? document.body.innerText || '' : '';
    const shown = plain ? (plain.innerText || plain.textContent || '') : body;
    let captcha = '';
    const selectors = ${JSON.stringify(CAPTCHA_DOM)};
    for (let i = 0; i < selectors.length; i += 1) {
      try { if (document.querySelector(selectors[i])) { captcha = '[RD_CAPTCHA] '; break; } } catch (e) {}
    }
    if (!captcha) {
      try {
        const html = document.documentElement ? document.documentElement.innerHTML.slice(0, 40000) : '';
        if (/cutcaptcha|hcaptcha|recaptcha|cf-turnstile/i.test(html)) captcha = '[RD_CAPTCHA] ';
      } catch (e) {}
    }
    const text = captcha + shown;
    const links = [];
    const anchors = document.querySelectorAll('a[href]');
    for (let i = 0; i < anchors.length && links.length < ${MAX_LINKS}; i += 1) {
      const href = anchors[i].href;
      if (href && /^https?:/i.test(href)) links.push(href);
    }
    const payload = JSON.stringify({ text: text.slice(0, 60000), links, href: location.href });
    location.hash = 'RDLINK:${attempt}:' + encodeURIComponent(payload);
  } catch (err) {
    location.hash = 'RDLINK:${attempt}:ERR:' + encodeURIComponent(String(err && err.message || err));
  }
})();
`;

type Scrape = { text: string; links: string[]; href: string };

// filecrypt resolves a mirror only inside the session that passed its captcha,
// so a container lists its mirrors as buttons and a fresh load of one of those
// hrefs lands on an ad farm. Once the wall has cleared the reader clicks the
// first mirror in the page itself, which keeps that session and lets the read
// finish without a second click from the person at the TV.
const CLICK_MIRROR = (href: string) => `
(() => {
  const target = ${JSON.stringify(href)};
  try {
    const anchors = document.querySelectorAll('a[href]');
    let clicked = false;
    for (let i = 0; i < anchors.length; i += 1) {
      if (anchors[i].href !== target) continue;
      anchors[i].removeAttribute('target');
      anchors[i].click();
      clicked = true;
      break;
    }
    if (!clicked) {
      location.href = target;
      return;
    }
    // A handler that opens a popup instead of navigating leaves this window
    // on filecrypt; follow the mirror here before the deadline does.
    setTimeout(() => { location.href = target; }, 2500);
  } catch (e) {
    try { location.href = target; } catch (e2) {}
  }
})();
`;

function decodePayload(hash: string): Scrape | null {
  const at = hash.indexOf('RDLINK:');
  if (at === -1) return null;
  const rest = hash.slice(at + 'RDLINK:'.length);
  const cut = rest.indexOf(':');
  if (cut === -1) return null;
  const body = rest.slice(cut + 1);
  if (body.startsWith('ERR:')) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(body);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(decoded) as Partial<Scrape>;
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      links: Array.isArray(parsed.links) ? parsed.links.filter((l) => typeof l === 'string') : [],
      href: typeof parsed.href === 'string' ? parsed.href : '',
    };
  } catch {
    // Older payloads (and non-JSON pages) carried bare text.
    return { text: decoded, links: [], href: '' };
  }
}

export function looksLikeChallenge(text: string): boolean {
  const head = text.slice(0, 400);
  return CHALLENGE_MARKERS.some((re) => re.test(head));
}

export function looksCaptcha(text: string): boolean {
  const head = text.slice(0, 800);
  return CAPTCHA_MARKERS.some((re) => re.test(head));
}

export function classifyWall(text: string): ReadChallenge | null {
  if (looksCaptcha(text)) return 'captcha';
  if (looksLikeChallenge(text)) return 'cloudflare';
  if (looksLocked(text)) return 'lock';
  return null;
}

/**
 * Whether an interactive window has reached the state the caller is waiting for.
 * 'offsite' is done once the window has left the wall's hosts with real content
 * on screen; the wall markers are not checked there, because a solved captcha
 * can leave its widget in the DOM of the page that replaced it.
 */
function settled(sample: Scrape, until: ReadUntil): boolean {
  const text = sample.text.trim();
  if (until === 'offsite') return sample.href !== '' && !isWallUrl(sample.href) && text.length > 120;
  if (classifyWall(sample.text) !== null) return false;
  return sample.links.length > 0 && text.length > 40;
}

export function looksLocked(text: string): boolean {
  const head = text.slice(0, 400);
  return LOCK_MARKERS.some((re) => re.test(head));
}

export class PageReader {
  private win: BrowserWindow<never> | null = null;
  private busy = false;
  private queue: Array<{ grant: () => void }> = [];
  private readonly password: string;

  constructor(options: { pastePassword?: string } = {}) {
    this.password = options.pastePassword ?? DEFAULT_PASTE_PASSWORD;
  }

  get active(): boolean {
    return this.busy;
  }

  /** Renders `url` offscreen and returns its text and links. Never throws. */
  async read(url: string, options: { signal?: AbortSignal } = {}): Promise<PageRead> {
    const signal = options.signal;
    const empty = (error: string, started: number, challenge: ReadChallenge | null = null): PageRead => ({
      ok: false,
      url,
      text: null,
      links: [],
      partial: null,
      error,
      challenge,
      finalUrl: null,
      ms: Date.now() - started,
    });
    if (!/^https?:\/\//i.test(url)) return empty('not a URL', Date.now());
    if (signal?.aborted) return empty('cancelled', Date.now());

    const started = Date.now();
    if (!(await this.acquire(signal))) return empty('cancelled', started);
    try {
      const win = new BrowserWindow<never>({
        title: 'RinDeck page reader',
        url,
        frame: { width: 1024, height: 768 },
        hidden: true,
        sandbox: true,
      });
      this.win = win;

      const sample = await this.collect(win, signal);
      if (signal?.aborted) return empty('cancelled', started);
      if (!sample) return empty('page never finished loading (Cloudflare challenge or dead host)', started);

      const text = sample.text;
      const usable = text.trim().length >= 8 && !looksLikeChallenge(text) && !looksLocked(text);
      if (usable) {
        return {
          ok: true,
          url,
          text,
          links: sample.links,
          partial: null,
          error: null,
          challenge: null,
          finalUrl: null,
          ms: Date.now() - started,
        };
      }
      const wall = classifyWall(text);
      if (wall === 'captcha') return empty('captcha required: this page needs a click from a person', started, 'captcha');
      if (wall === 'cloudflare') return empty('Cloudflare challenge did not clear in time', started, 'cloudflare');
      if (wall === 'lock') return empty('paste is password protected and the prompt did not clear', started, 'lock');
      if (sample.links.length) {
        // A container whose mirrors are buttons rather than links: the hrefs are
        // still the answer, so hand them up with the page's chrome as context.
        return {
          ok: true,
          url,
          text: text.trim() || 'container page',
          links: sample.links,
          partial: null,
          error: null,
          challenge: null,
          finalUrl: null,
          ms: Date.now() - started,
        };
      }
      return {
        ...empty(text.trim() ? 'page rendered but had no readable content' : 'page rendered empty', started),
        partial: text.trim() ? text.slice(0, 4000) : null,
      };
    } catch (err) {
      return empty(err instanceof Error ? err.message : String(err), started);
    } finally {
      this.dispose();
      this.release();
    }
  }

  /**
   * Renders `url` in a window the user can see and interact with, and waits for
   * them to clear a captcha. The page is handed back as soon as it stops looking
   * like a wall and carries links or text; a deadline and an early window close
   * both end the wait with whatever the page holds at that moment.
   */
  async readInteractive(
    url: string,
    options: { timeoutMs?: number; title?: string; until?: ReadUntil; signal?: AbortSignal } = {},
  ): Promise<PageRead> {
    const started = Date.now();
    const timeoutMs = options.timeoutMs ?? 300_000;
    const until = options.until ?? 'usable';
    const signal = options.signal;
    const result = (partial: Scrape | null, error: string | null, challenge: ReadChallenge | null): PageRead => ({
      ok: partial !== null && challenge === null,
      url,
      text: partial?.text ?? null,
      links: partial?.links ?? [],
      partial: partial && partial.text.length > 0 ? partial.text.slice(0, 8000) : null,
      error,
      challenge,
      finalUrl: partial?.href ?? null,
      ms: Date.now() - started,
    });
    if (!/^https?:\/\//i.test(url)) {
      return result(null, 'not a URL', null);
    }
    if (signal?.aborted) return result(null, 'cancelled', null);

    if (!(await this.acquire(signal))) return result(null, 'cancelled', null);
    try {
      const win = new BrowserWindow<never>({
        title: options.title ?? 'Solve the challenge to continue',
        url,
        frame: { width: 1366, height: 900 },
        hidden: false,
        sandbox: true,
      });
      this.win = win;

      const sample = await this.waitForUser(win, timeoutMs, until, signal);
      if (signal?.aborted) return result(null, 'cancelled', null);
      if (!sample) return result(null, 'window closed or page never loaded', null);
      const wall = classifyWall(sample.text);
      if (wall === 'captcha') return result(sample, 'the captcha is still unanswered', 'captcha');
      if (wall === 'cloudflare') return result(sample, 'Cloudflare challenge did not clear', 'cloudflare');
      if (wall === 'lock') return result(sample, 'paste is password protected', 'lock');
      return result(sample, sample.links.length ? null : 'page cleared but listed no links', null);
    } catch (err) {
      return result(null, err instanceof Error ? err.message : String(err), null);
    } finally {
      this.dispose();
      this.release();
    }
  }

  /**
   * Opens a host page in a visible window and returns the URL it starts
   * downloading. The window is closed the moment the transfer starts: the
   * download manager takes over from there with its own resume support, and a
   * webview copy racing it would fetch the same gigabytes twice.
   */
  async captureDownload(
    url: string,
    options: { timeoutMs?: number; title?: string; signal?: AbortSignal } = {},
  ): Promise<CapturedDownload> {
    const started = Date.now();
    const timeoutMs = options.timeoutMs ?? 180_000;
    const signal = options.signal;
    const done = (partial: Partial<CapturedDownload>): CapturedDownload => ({
      ok: false,
      page: url,
      url: null,
      filename: null,
      ms: Date.now() - started,
      error: null,
      needsUserAction: true,
      ...partial,
    });
    if (!/^https?:\/\//i.test(url)) return done({ error: 'not a URL' });
    if (signal?.aborted) return done({ error: 'cancelled' });

    if (!(await this.acquire(signal))) return done({ error: 'cancelled' });
    let win: BrowserWindow<never> | null = null;
    try {
      win = new BrowserWindow<never>({
        title: options.title ?? 'RinDeck — the download starts in this window',
        url,
        frame: { width: 1366, height: 900 },
        hidden: false,
        sandbox: true,
      });
      this.win = win;

      const caught = await new Promise<{ url: string; filename: string | null } | null>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = (value: { url: string; filename: string | null } | null) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(value);
        };
        // Cancelling in the app must end the wait at once, not at the deadline.
        const onAbort = () => finish(null);
        // The detail arrives as parsed JSON for the download events (native.ts
        // JSON.parses them), but older builds hand over a bare URL string.
        const read = (payload: unknown): { url: string; filename: string | null } | null => {
          let detail: unknown = payload;
          if (detail && typeof detail === 'object' && 'detail' in (detail as Record<string, unknown>)) {
            detail = (detail as Record<string, unknown>)['detail'];
          }
          if (typeof detail === 'string') {
            const text = detail.trim();
            if (/^https?:\/\//i.test(text)) return { url: text, filename: null };
            return null;
          }
          if (detail && typeof detail === 'object') {
            const row = detail as Record<string, unknown>;
            const link = row['url'] ?? row['link'] ?? row['href'] ?? row['src'];
            if (typeof link === 'string' && /^https?:\/\//i.test(link)) {
              const name = row['filename'] ?? row['name'] ?? row['suggestedFilename'] ?? null;
              return { url: link, filename: typeof name === 'string' && name ? name : null };
            }
          }
          return null;
        };

        try {
          (win as BrowserWindow<never>).webview.on('download-started', (event: unknown) => {
            const hit = read(event);
            if (hit) finish(hit);
          });
        } catch {
          // events unavailable: the deadline and the poll below are the exits
        }
        try {
          // Closing the visible window is also a cancel — without this the wait
          // ran on for the full timeout with nothing on screen to press.
          (win as BrowserWindow<never>).on('close', () => finish(null));
        } catch {
          // no close event: the signal and the deadline remain
        }
        signal?.addEventListener('abort', onAbort, { once: true });

        timer = setTimeout(() => finish(null), timeoutMs);
      });

      if (signal?.aborted) return done({ error: 'cancelled' });
      if (!caught) return done({ error: 'no download started before the window timed out' });
      return done({ ok: true, url: caught.url, filename: caught.filename, needsUserAction: false, error: null });
    } catch (err) {
      return done({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      // Closing here is the cancel: the transfer the webview began dies with it.
      try {
        this.dispose();
      } catch {
        // already gone
      }
      this.release();
    }
  }

  cancel(): void {
    this.dispose();
  }

  /**
   * Polls the page until it renders usable text or the deadline passes, and
   * reloads once if a Cloudflare challenge is still up after RELOAD_AFTER_MS.
   */
  private collect(win: BrowserWindow<never>, signal?: AbortSignal): Promise<Scrape | null> {
    return new Promise((resolve) => {
      let done = false;
      let attempt = 0;
      let reloaded = false;
      let latest: Scrape | null = null;
      let timer: ReturnType<typeof setInterval> | null = null;
      let deadline: ReturnType<typeof setTimeout> | null = null;
      let reloadTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = (value: Scrape | null) => {
        if (done) return;
        done = true;
        if (timer) clearInterval(timer);
        if (deadline) clearTimeout(deadline);
        if (reloadTimer) clearTimeout(reloadTimer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      };
      const onAbort = () => finish(null);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) {
        finish(null);
        return;
      }

      const onNavigate = (event: unknown) => {
        const raw = JSON.stringify(event ?? {});
        const at = raw.indexOf('RDLINK:');
        if (at === -1) return;
        const sample = decodePayload(raw.slice(at));
        if (!sample) return;
        latest = sample;
        const usable = sample.text.trim().length >= 8 && !looksLikeChallenge(sample.text) && !looksLocked(sample.text);
        if (usable) finish(sample);
      };

      try {
        win.on('did-navigate-in-page', onNavigate);
        win.on('did-navigate', onNavigate);
      } catch {
        // events unavailable: the deadline below reports the failure
      }

      timer = setInterval(() => {
        attempt += 1;
        try {
          win.webview.executeJavascript(SCRAPE(attempt, this.password));
        } catch {
          // window gone; deadline handles it
        }
      }, POLL_MS);

      reloadTimer = setTimeout(() => {
        if (done || reloaded) return;
        if (latest === null || looksLikeChallenge(latest.text)) {
          reloaded = true;
          try {
            win.webview.executeJavascript('location.reload()');
          } catch {
            // no reload available; the deadline still resolves
          }
        }
      }, RELOAD_AFTER_MS);

      deadline = setTimeout(() => finish(latest), DEADLINE_MS);
    });
  }

  /**
   * Polls a visible window until the page is usable, the user closes it, or the
   * deadline passes. A captcha is expected here: the loop keeps sampling while
   * the person clicks, which is the whole point of the visible window.
   */
  private waitForUser(win: BrowserWindow<never>, timeoutMs: number, until: ReadUntil = 'usable', signal?: AbortSignal): Promise<Scrape | null> {
    return new Promise((resolve) => {
      let done = false;
      let attempt = 0;
      let reloaded = false;
      let latest: Scrape | null = null;
      let closed = false;
      let timer: ReturnType<typeof setInterval> | null = null;
      let deadline: ReturnType<typeof setTimeout> | null = null;
      let reloadTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = (value: Scrape | null) => {
        if (done) return;
        done = true;
        if (timer) clearInterval(timer);
        if (deadline) clearTimeout(deadline);
        if (reloadTimer) clearTimeout(reloadTimer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      };
      const onAbort = () => finish(null);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) {
        finish(null);
        return;
      }

      // A container lists its mirrors as /Link/ buttons once the captcha clears.
      // Clicking the first one from inside the page keeps the session that
      // passed the captcha, so the window leaves filecrypt on its own and the
      // read settles on the host page without a second click from the person.
      let mirrorClicked = false;
      const clickMirror = (sample: Scrape): void => {
        if (until !== 'offsite' || mirrorClicked || done) return;
        const mirror = firstMirror(sample);
        if (!mirror) return;
        mirrorClicked = true;
        try {
          win.webview.executeJavascript(CLICK_MIRROR(mirror));
        } catch {
          mirrorClicked = false;
        }
      };

      const onNavigate = (event: unknown) => {
        const raw = JSON.stringify(event ?? {});
        const at = raw.indexOf('RDLINK:');
        if (at === -1) return;
        const sample = decodePayload(raw.slice(at));
        if (!sample) return;
        latest = sample;
        if (settled(sample, until)) finish(sample);
        else clickMirror(sample);
      };

      try {
        win.on('did-navigate-in-page', onNavigate);
        win.on('did-navigate', onNavigate);
        win.on('close', () => {
          closed = true;
          setTimeout(() => finish(latest), 250);
        });
      } catch {
        // events unavailable: the deadline is the only exit
      }

      timer = setInterval(() => {
        if (closed) return;
        attempt += 1;
        try {
          win.webview.executeJavascript(SCRAPE(attempt, this.password));
        } catch {
          // window gone
        }
        if (latest && settled(latest, until)) finish(latest);
        else if (latest) clickMirror(latest);
      }, POLL_MS);

      reloadTimer = setTimeout(() => {
        if (done || reloaded || closed) return;
        if (latest === null || looksLikeChallenge(latest.text)) {
          reloaded = true;
          try {
            win.webview.executeJavascript('location.reload()');
          } catch {
            // no reload available
          }
        }
      }, RELOAD_AFTER_MS);

      deadline = setTimeout(() => finish(latest), timeoutMs);
    });
  }

  private dispose(): void {
    const win = this.win;
    this.win = null;
    if (!win) return;
    try {
      win.close();
    } catch {
      // already gone
    }
  }

  private acquire(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let drop = () => {
        // replaced below; the declaration exists so grant can refer to it
      };
      const entry = {
        grant: () => {
          signal?.removeEventListener('abort', drop);
          resolve(true);
        },
      };
      drop = () => {
        const at = this.queue.indexOf(entry);
        if (at !== -1) this.queue.splice(at, 1);
        resolve(false);
      };
      signal?.addEventListener('abort', drop, { once: true });
      this.queue.push(entry);
    });
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) {
      next.grant();
      return;
    }
    this.busy = false;
  }
}
