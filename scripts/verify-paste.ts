/**
 * Proves the paste half of the resolver against the real site, using a real
 * browser engine (the same thing the app does with its hidden window).
 *
 *   bun scripts/verify-paste.ts "https://privatebin.rinuploads.org/?id#key"
 *
 * Launches headless Chromium, passes the Cloudflare challenge, unlocks the
 * paste with the forum password if it asks, and prints the links found — then
 * classifies each one through the resolver so the verdicts are the app's own.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { isFileHost, mergeLinks } from '../src/bun/resolver.ts';

const PORT = 9333;
const PROFILE = '/tmp/rindeck-verify-profile';
const FORUM_PASSWORD = 'cs.rin.ru';

type Cdp = {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  close: () => void;
};

async function waitForDevtools(timeoutMs = 20000): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) {
        const body = (await res.json()) as { webSocketDebuggerUrl?: string };
        if (body.webSocketDebuggerUrl) return body.webSocketDebuggerUrl;
      }
    } catch {
      /* not listening yet */
    }
    await Bun.sleep(200);
  }
  throw new Error('chromium never exposed its devtools endpoint');
}

async function connect(url: string): Promise<Cdp> {
  const ws = new WebSocket(url);
  const waiting = new Map<number, (value: Record<string, unknown>) => void>();
  let nextId = 1;
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error(`cannot open ${url}`)), { once: true });
  });
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: unknown };
    if (typeof msg.id !== 'number') return;
    const settle = waiting.get(msg.id);
    if (!settle) return;
    waiting.delete(msg.id);
    settle(msg.error ? { __error: msg.error } : (msg.result ?? {}));
  });
  return {
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      ws.close();
    },
  };
}

async function evaluate(cdp: Cdp, expression: string): Promise<string> {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  const res = result['result'] as { value?: unknown } | undefined;
  if (typeof res?.value !== 'string') {
    const detail = result['__error'] ?? result['exceptionDetails'] ?? result;
    throw new Error(`evaluate failed: ${JSON.stringify(detail).slice(0, 300)}`);
  }
  return res.value;
}

/** Runs in the page: unlock a password paste, then return text and hrefs. */
const READ_SCRIPT = `(async (password) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const started = Date.now();
  while (Date.now() - started < 25000) {
    const field = document.querySelector('input#password, input[name="password"]');
    const decrypt = document.querySelector('#passworddecrypt, button#passworddecrypt, button[type="submit"]');
    const plain = document.querySelector('#plaintext');
    if (plain && !document.querySelector('#loading')) return JSON.stringify({ stage: 'ready', text: plain.innerText, hrefs: [...document.querySelectorAll('a[href]')].map((a) => a.href) });
    if (field && decrypt) {
      field.value = password;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      decrypt.click();
      await sleep(1500);
      const after = document.querySelector('#plaintext');
      if (after) return JSON.stringify({ stage: 'decrypted', text: after.innerText, hrefs: [...document.querySelectorAll('a[href]')].map((a) => a.href) });
    }
    await sleep(500);
  }
  return JSON.stringify({ stage: 'timeout', text: document.body.innerText.slice(0, 1200), hrefs: [] });
})`;

async function main(argv: string[]): Promise<number> {
  const url = argv[2];
  if (!url) {
    console.error('usage: verify-paste.ts <paste-url>');
    return 2;
  }
  rmSync(PROFILE, { recursive: true, force: true });
  const chrome = spawn(
    'chromium',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp: Cdp | null = null;
  try {
    const browserWs = await waitForDevtools();
    const browser = await connect(browserWs);
    const target = (await browser.send('Target.createTarget', { url: 'about:blank' })) as { targetId?: string };
    if (!target.targetId) throw new Error('chromium refused to open a page');
    const attached = (await browser.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })) as { sessionId?: string };
    if (!attached.sessionId) throw new Error('cannot attach to the page');
    browser.close();

    // A flat session multiplexes over the browser socket; connect to the page's
    // own endpoint instead, which keeps this client single-socket simple.
    const listing = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as Array<{ webSocketDebuggerUrl: string }>;
    const pageWs = listing[0]?.webSocketDebuggerUrl;
    if (!pageWs) throw new Error('no page target');
    cdp = await connect(pageWs);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    const navigated = await cdp.send('Page.navigate', { url });
    if (navigated['__error']) throw new Error(`navigate failed: ${JSON.stringify(navigated['__error'])}`);

    const raw = await evaluate(cdp, `(${READ_SCRIPT})(${JSON.stringify(FORUM_PASSWORD)})`);
    const page = JSON.parse(raw) as { stage: string; text: string; hrefs: string[] };
    const links = mergeLinks(page.text, page.hrefs);

    console.log(`stage      ${page.stage}`);
    console.log(`text       ${page.text.replace(/\s+/g, ' ').slice(0, 300)}`);
    console.log(`links      ${links.length}`);
    for (const link of links.slice(0, 12)) {
      console.log(`  ${isFileHost(link.url) ? 'FILE ' : 'HOST '} ${link.url.slice(0, 96)}`);
    }
    const files = links.filter((link) => isFileHost(link.url));
    console.log(`downloadable ${files.length}`);
    return page.stage === 'ready' || page.stage === 'decrypted' ? (links.length > 0 ? 0 : 1) : 1;
  } finally {
    cdp?.close();
    chrome.kill('SIGKILL');
    await Bun.sleep(200);
    rmSync(PROFILE, { recursive: true, force: true });
  }
}

process.exit(await main(process.argv));
