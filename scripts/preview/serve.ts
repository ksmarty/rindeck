// Serves the built preview on 4173 for screenshots and design review.
const root = new URL('../../.preview/', import.meta.url).pathname;

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
};

Bun.serve({
  port: Number(process.env['PORT'] ?? 4173),
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = Bun.file(root + path.replace(/^\//, ''));
    if (!(await file.exists())) return new Response('not found', { status: 404 });
    const ext = path.slice(path.lastIndexOf('.'));
    return new Response(file, { headers: { 'content-type': types[ext] ?? 'application/octet-stream' } });
  },
});

console.log(`preview on http://localhost:${process.env['PORT'] ?? 4173}`);
