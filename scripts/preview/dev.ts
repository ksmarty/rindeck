// Preview dev server: bundles the mocked renderer, then serves it. This is what
// `bun run start` runs in a headless environment; on Windows use hutch instead.
const root = new URL('../../.preview/', import.meta.url).pathname;

const build = Bun.spawnSync(
  [
    'bun',
    'build',
    'scripts/preview/preview.ts',
    '--target=browser',
    '--outdir=.preview',
    '--tsconfig-override',
    'tsconfig.preview.json',
  ],
  { stdout: 'pipe', stderr: 'pipe' },
);
if (build.exitCode !== 0) {
  console.error(build.stderr.toString());
  process.exit(1);
}
await Bun.write(root + 'index.html', (await Bun.file('src/mainview/index.html').text()).replace('src="index.js"', 'src="preview.js"'));
await Bun.write(root + 'index.css', Bun.file('src/mainview/index.css'));

const argPort = process.argv.includes('--port') ? Number(process.argv[process.argv.indexOf('--port') + 1]) : undefined;
const port = argPort ?? Number(process.env['PORT'] ?? 4100);

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

Bun.serve({
  port,
  hostname: '127.0.0.1',
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = Bun.file(root + path.replace(/^\//, ''));
    if (!(await file.exists())) return new Response('not found', { status: 404 });
    const ext = path.slice(path.lastIndexOf('.'));
    return new Response(file, { headers: { 'content-type': types[ext] ?? 'application/octet-stream' } });
  },
});

console.log(`RinDeck preview on http://127.0.0.1:${port}`);
