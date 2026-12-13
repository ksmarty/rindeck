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

export type PageRead = {
  ok: boolean;
  url: string;
  text: string | null;
  links: string[];
  partial: string | null;
  error: string | null;
  ms: number;
};

const CHALLENGE_MARKERS = [/just a moment/i, /cf-chl/i, /checking your browser/i, /attention required/i];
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
    const text = plain ? (plain.innerText || plain.textContent || '') : body;
    const links = [];
    const anchors = document.querySelectorAll('a[href]');
    for (let i = 0; i < anchors.length && links.length < ${MAX_LINKS}; i += 1) {
      const href = anchors[i].href;
      if (href && /^https?:/i.test(href)) links.push(href);
    }
    const payload = JSON.stringify({ text: text.slice(0, 60000), links });
    location.hash = 'RDLINK:${attempt}:' + encodeURIComponent(payload);
  } catch (err) {
    location.hash = 'RDLINK:${attempt}:ERR:' + encodeURIComponent(String(err && err.message || err));
  }
})();
`;

type Scrape = { text: string; links: string[] };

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
    };
  } catch {
    // Older payloads (and non-JSON pages) carried bare text.
    return { text: decoded, links: [] };
  }
}

export function looksLikeChallenge(text: string): boolean {
  const head = text.slice(0, 400);
  return CHALLENGE_MARKERS.some((re) => re.test(head));
}

export function looksLocked(text: string): boolean {
  const head = text.slice(0, 400);
  return LOCK_MARKERS.some((re) => re.test(head));
}

export class PageReader {
  private win: BrowserWindow<never> | null = null;
  private busy = false;
  private queue: Array<() => void> = [];
  private readonly password: string;

  constructor(options: { pastePassword?: string } = {}) {
    this.password = options.pastePassword ?? DEFAULT_PASTE_PASSWORD;
  }

  get active(): boolean {
    return this.busy;
  }

  /** Renders `url` offscreen and returns its text and links. Never throws. */
  async read(url: string): Promise<PageRead> {
    const empty = (error: string, started: number): PageRead => ({
      ok: false,
      url,
      text: null,
      links: [],
      partial: null,
      error,
      ms: Date.now() - started,
    });
    if (!/^https?:\/\//i.test(url)) return empty('not a URL', Date.now());

    const started = Date.now();
    await this.acquire();
    try {
      const win = new BrowserWindow<never>({
        title: 'RinDeck page reader',
        url,
        frame: { width: 1024, height: 768 },
        hidden: true,
        sandbox: true,
      });
      this.win = win;

      const sample = await this.collect(win);
      if (!sample) return empty('page never finished loading (Cloudflare challenge or dead host)', started);

      const text = sample.text;
      const usable = text.trim().length >= 8 && !looksLikeChallenge(text) && !looksLocked(text);
      if (usable) {
        return { ok: true, url, text, links: sample.links, partial: null, error: null, ms: Date.now() - started };
      }
      if (looksLikeChallenge(text)) return empty('Cloudflare challenge did not clear in time', started);
      if (looksLocked(text)) return empty('paste is password protected and the prompt did not clear', started);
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

  cancel(): void {
    this.dispose();
  }

  /**
   * Polls the page until it renders usable text or the deadline passes, and
   * reloads once if a Cloudflare challenge is still up after RELOAD_AFTER_MS.
   */
  private collect(win: BrowserWindow<never>): Promise<Scrape | null> {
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
        resolve(value);
      };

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

  private acquire(): Promise<void> {
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.queue.push(resolve);
    });
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) {
      next();
      return;
    }
    this.busy = false;
  }
}
