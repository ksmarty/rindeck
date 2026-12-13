/**
 * Minimal Chrome DevTools Protocol driver for the probe scripts. The app reads
 * Cloudflare-gated pages through Electrobun's webview; here there is no webview,
 * so a headless chromium is driven over CDP instead — same engine, same result.
 */
const PORT = Number(process.env.CDP_PORT ?? 9333);

type Target = { id: string; type: string; url: string; webSocketDebuggerUrl?: string };

async function json<T>(path: string, method = 'GET'): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method });
  if (!res.ok) throw new Error(`CDP ${path} → ${res.status}`);
  return (await res.json()) as T;
}

export type CdpPage = {
  goto(url: string, options?: { waitMs?: number; until?: (html: string) => boolean }): Promise<string>;
  evaluate(expression: string): Promise<unknown>;
  close(): Promise<void>;
};

export async function launchPage(): Promise<CdpPage> {
  const created = await json<Target>(`/json/new?about:blank`, 'PUT');
  const ws = new WebSocket(created.webSocketDebuggerUrl ?? '');
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP socket failed')), { once: true });
  });

  let nextId = 1;
  const pending = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>();
  ws.addEventListener('message', (event) => {
    const data = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message?: string } };
    if (typeof data.id !== 'number') return;
    const slot = pending.get(data.id);
    if (!slot) return;
    pending.delete(data.id);
    if (data.error) slot.reject(new Error(data.error.message ?? 'CDP error'));
    else slot.resolve(data.result);
  });

  const send = (method: string, params: Record<string, unknown> = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('Page.enable');
  await send('Runtime.enable');

  const evaluate = async (expression: string): Promise<unknown> => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    return result?.result?.value;
  };

  return {
    async goto(url, { waitMs = 1500, until } = {}) {
      await send('Page.navigate', { url });
      const deadline = Date.now() + Math.max(waitMs, 30_000);
      let html = '';
      while (Date.now() < deadline) {
        await Bun.sleep(700);
        const ready = await evaluate('document.readyState').catch(() => null);
        if (ready !== 'complete' && ready !== 'interactive') continue;
        html = String((await evaluate('document.documentElement.outerHTML').catch(() => '')) ?? '');
        const title = String((await evaluate('document.title').catch(() => '')) ?? '');
        if (/just a moment|attention required|checking your browser/i.test(title)) continue;
        if (until ? until(html) : html.length > 400) return html;
      }
      return html;
    },
    evaluate,
    async close() {
      ws.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${created.id}`, { method: 'PUT' }).catch(() => undefined);
    },
  };
}

export function chromiumArgs(profileDir: string): string[] {
  return [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profileDir}`,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--window-size=1280,800',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    'about:blank',
  ];
}
