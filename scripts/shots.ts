/**
 * Regenerates docs/screenshots/*.png at 1920×1080 — the size a 1080p TV shows
 * the app at — from the mocked renderer. The preview server must already be
 * running (`bun scripts/preview/dev.ts` on PREVIEW_PORT, default 4100); this
 * script only drives headless chromium at it.
 *
 *   bun run shots            # all five screens
 *   bun run shots library    # just one
 */
import { mkdirSync } from 'node:fs';

const PORT = Number(process.env.PREVIEW_PORT ?? 4100);
const ROOT = new URL('../docs/screenshots/', import.meta.url).pathname;
const CHROME = process.env.CHROME_BIN ?? 'chromium';

// 55" TV at ~8 ft sees the app at 1920×1080 with no OS chrome; the routes match
// the preview entry's own query parameters (scripts/preview/preview.ts).
const ROUTES: Record<string, string> = {
  library: '/?view=library',
  discover: '/?view=discover',
  downloads: '/?view=downloads',
  settings: '/?view=settings',
  topic: '/?thread=59237',
};

async function shot(name: string, route: string): Promise<void> {
  const out = `${ROOT}${name}.png`;
  const proc = Bun.spawn(
    [
      CHROME,
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-sandbox',
      '--force-device-scale-factor=1',
      '--window-size=1920,1080',
      // Covers the 300–400 ms the preview entry waits before switching screens.
      '--virtual-time-budget=6000',
      `--screenshot=${out}`,
      `http://127.0.0.1:${PORT}${route}`,
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  const code = await proc.exited;
  if (code !== 0) {
    const err = await new Response(proc.stderr).text();
    throw new Error(`${name}: chromium exited ${code}\n${err.slice(0, 400)}`);
  }
  const file = Bun.file(out);
  if (!(await file.exists()) || file.size < 10_000) {
    throw new Error(`${name}: screenshot looks empty (${file.size} bytes) — is the preview serving ${route}?`);
  }
  console.log(`${name}.png  ${file.size} bytes`);
}

mkdirSync(ROOT, { recursive: true });
const wanted = process.argv.slice(2).filter((name) => name in ROUTES);
const names = wanted.length ? wanted : Object.keys(ROUTES);
for (const name of names) await shot(name, ROUTES[name]!);

const metrics = Bun.spawnSync([CHROME, '--version']);
console.log(`\n${names.length} screenshot(s) in docs/screenshots/ — ${metrics.stdout.toString().trim()}`);
