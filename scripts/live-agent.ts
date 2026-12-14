/**
 * Live end-to-end check of the agent against the real endpoint and the real
 * forum. Downloads are recorded, never performed — this must be safe to run on
 * a metered connection.
 *
 *   OPENCODE_KEY=… RIN_USER=… RIN_PASS=… bun scripts/live-agent.ts [query]
 *
 * Nothing here has a fallback credential: every value comes from the
 * environment, so running it without them fails loudly instead of reaching for
 * a key that would be in the repository.
 */
import { RinSession } from '../src/core/rin/session.js';
import { AgentClient } from '../src/core/agent/client.js';
import { AgentRunner } from '../src/core/agent/runner.js';
import { createAgentTools } from '../src/core/agent/tools.js';
import { SourceResolver } from '../src/bun/resolver.ts';
import type { CookieJar } from '../src/core/rin/cookiejar.js';

const API_KEY = process.env.OPENCODE_KEY ?? '';
const MODEL = process.env.OPENCODE_MODEL ?? 'subq-savant-1.4-free';
const FORUM_USER = process.env.RIN_USER ?? '';
const FORUM_PASS = process.env.RIN_PASS ?? '';
const MESSAGE = process.argv[2] ?? 'Portal 2';

const missing = [
  !API_KEY && 'OPENCODE_KEY',
  !FORUM_USER && 'RIN_USER',
  !FORUM_PASS && 'RIN_PASS',
].filter(Boolean);
if (missing.length) {
  console.error(`missing ${missing.join(', ')} — pass them in the environment`);
  process.exit(2);
}

const session = new RinSession({});
const jar = (session as unknown as { http: { jar: CookieJar } }).http.jar;
const resolver = new SourceResolver({ jar });
const client = new AgentClient({ apiKey: API_KEY, model: MODEL });

// The paste and container hosts are Cloudflare-gated, and this script has no
// window to render them in. --stub-browser swaps in a reader that answers with a
// container body whose mirror is a local HTTP server sending a game-shaped
// filename, so resolve → inspect → download runs for real end to end.
const STUB_FILE = 'http://127.0.0.1:0/placeholder';
// The stub server's port, so the simulated host capture can queue a URL that
// actually resolves inside this harness.
let stubPort = 0;
let stubFileUrl = '';
let stubFileName = '';
if (process.argv.includes('--stub-browser')) {
  const payload = new Uint8Array(262_144).map((_, i) => (i * 31) % 256);
  // The stub has to name the game the agent was asked for, or the agent is
  // right to refuse the mirror as a different title (which it did, correctly,
  // when this was a fixed name).
  const slug = MESSAGE.replace(/[^A-Za-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
  const filename = `${slug}.2026.build.27335879.7z.part1`;
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== `/${filename}`) return new Response('not found', { status: 404 });
      const range = request.headers.get('range');
      if (range) {
        const start = Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0);
        return new Response(payload.slice(start), {
          status: 206,
          headers: {
            'content-type': 'application/octet-stream',
            'content-range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
            'accept-ranges': 'bytes',
          },
        });
      }
      return new Response(payload, {
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': `attachment; filename="${filename}"`,
          'accept-ranges': 'bytes',
        },
      });
    },
  });
  stubPort = server.port;
  stubFileUrl = `http://127.0.0.1:${server.port}/${filename}`;
  stubFileName = filename;
  const mirror = stubFileUrl;
  resolver.attachBrowser({
    read: async (url: string) => ({
      ok: true,
      text: [
        'filecrypt.cc',
        `${MESSAGE} [12.12.2026] — Multi Hosts`,
        'uploaded by Titeuf — pw: cs.rin.ru',
        'Mirror list',
        `1fichier  ${url}`,
        `pixeldrain  ${mirror}`,
      ].join('\n'),
      links: [url, mirror],
      error: null,
    }),
  });
}

// The harness has no webview, so the capture step is simulated the same way the
// page reader is: a host page "starts a download" and the run can be checked end
// to end. The synthesized URL points at this harness's own server, so the queued
// file still downloads for real.
resolver.attachInteractive({
  readInteractive: async (url: string) => ({ ok: true, text: null, links: [], error: null, finalUrl: url }),
  captureDownload: async (url: string) => ({
    ok: true,
    page: url,
    url: stubFileUrl,
    filename: stubFileName,
    ms: 12,
    error: null,
    needsUserAction: false,
  }),
});

type Queued = { url: string; filename: string | null; title: string };
const queued: Queued[] = [];
const counts: Record<string, number> = {};

const downloads = {
  add(input: Queued) {
    queued.push(input);
    return { id: `fake_${queued.length}`, status: 'queued' as const };
  },
};

const tools = createAgentTools({
  session,
  resolver,
  downloads: downloads as never,
  installDir: 'C:\\Games\\RinDeck',
  emit: () => {},
});

const problems: string[] = [];

const ping = await client.ping();
console.log(`endpoint   ${ping.ok ? 'ok' : 'FAILED'} — model ${MODEL}`);
if (!ping.ok) problems.push(`endpoint ping failed: ${JSON.stringify(ping).slice(0, 300)}`);

const login = await session.login(FORUM_USER, FORUM_PASS);
console.log(`forum      ${login.ok ? 'ok' : 'FAILED'} — ${login.username ?? login.error ?? '?'}`);
if (!login.ok) problems.push(`forum login failed: ${login.error ?? 'unknown'}`);

const runner = new AgentRunner({
  client,
  tools: tools.definitions
    .filter((d: { function: { name: string } }) => tools.has(d.function.name))
    .map((d: { function: { name: string; description: string; parameters: unknown } }) => ({
      name: d.function.name,
      description: d.function.description,
      parameters: d.function.parameters,
      execute: (args: Record<string, unknown>) => tools.execute(d.function.name, args),
    })),
  maxSteps: 12,
});
const started = Date.now();
const answer = await runner.run({
  task: `Find "${MESSAGE}" on the forum and queue its download. Report what you found.`,
  context: { installDir: 'C:\\Games\\RinDeck' },
  onEvent: (event: unknown) => {
    const e = event as { type: string; name?: string; args?: Record<string, unknown>; text?: string };
    if (e.type === 'tool' && e.name) {
      counts[e.name] = (counts[e.name] ?? 0) + 1;
      console.log(`  · ${e.name} ${JSON.stringify(e.args ?? {}).slice(0, 140)}`);
    }
    if (e.type === 'toolResult' && e.name) {
      const r = (event as { result?: unknown }).result;
      console.log(`    → ${JSON.stringify(r ?? null).slice(0, 160)}`);
    }
    if (e.type === 'answer') console.log(`  = ${(e.text ?? '').slice(0, 240)}`);
  },
});

console.log('\n--- result ---');
console.log(`steps     ${answer.steps.length}`);
console.log(`elapsed   ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log(`tokens    ${JSON.stringify(answer.usage ?? {})}`);
console.log(`tools     ${JSON.stringify(counts)}`);
console.log(`queued    ${queued.length}`);
for (const item of queued) console.log(`  → ${item.title || '(untitled)'} ${item.url.slice(0, 120)}`);
console.log(`answer    ${answer.text.slice(0, 600)}`);

if (!counts['search_games']) problems.push('the agent never searched the forum');
if (queued.length === 0) problems.push('the agent never queued a download');
if (!answer.text.trim()) problems.push('the agent returned no summary');

// --download runs the queued URL through the real DownloadManager. Only safe
// against the local stub mirror, which advertises Range support, so resume and
// byte accounting are exercised without moving game-sized traffic.
if (process.argv.includes('--download') && queued.length > 0) {
  const { DownloadManager } = await import('../src/core/net/downloader.js');
  const dir = '/tmp/rindeck-live';
  const manager = new DownloadManager({ stateFile: `${dir}/state.json`, defaultDir: dir });
  await manager.load();
  const item = manager.add({ url: queued[0].url, title: MESSAGE, dir });
  const done = new Promise((resolve) => {
    manager.once('done', resolve);
    manager.once('error', resolve);
    setTimeout(() => resolve(null), 30_000);
  });
  await done;
  const { statSync } = await import('node:fs');
  let bytes = 0;
  try {
    bytes = statSync(`${dir}/${item.filename}`).size;
  } catch {
    bytes = -1;
  }
  console.log(`download  ${bytes} bytes at ${dir}/${item.filename}`);
  if (bytes !== 262_144) problems.push(`download did not complete: ${bytes} bytes on disk`);
  await manager.shutdown();
}

if (problems.length) {
  console.error('\nPROBLEMS');
  for (const p of problems) console.error(` - ${p}`);
  process.exit(1);
}
console.log('\nlive agent check passed');
// The agent client keeps its keep-alive sockets and the manager its timers, so
// the process would otherwise sit there after the check has already printed.
process.exit(0);
