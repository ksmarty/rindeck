// Download queue: resumable HTTP transfers with progress, bounded concurrency
// and on-disk state so a restart does not lose a half-finished download.
import { createWriteStream } from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const CHUNK = 1 << 16;
const PROGRESS_INTERVAL_MS = 250;
const MAX_CONCURRENCY = 2;
// Extensions that can only come from a real file body. A host answering 200 with
// text/html for one of these is serving its landing page, not the archive.
const FILE_EXT = /\.(rar|zip|7z|zipx|exe|msi|iso|bin|tar|gz|xz|part\d*)$/i;

export function sanitizeFilename(name, fallback = 'download.bin') {
  // A server-supplied name is a leaf name: anything before the last separator
  // is discarded so a hostile filename cannot escape the target folder.
  const leaf = String(name || '').split(/[\\/]+/).pop() ?? '';
  const base = leaf
    .replace(/[\u0000-\u001f<>:"|?*]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  const trimmed = base.slice(0, 180).replace(/[. ]+$/, '');
  return trimmed || fallback;
}

// The name the server suggests wins; otherwise the URL path; otherwise a
// generated one. Content-Disposition is parsed because hosters rarely end the
// path with the filename.
export function filenameFromResponse({ url, contentDisposition, contentType }) {
  if (contentDisposition) {
    const utf8 = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(contentDisposition);
    if (utf8) {
      try {
        return sanitizeFilename(decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, '')));
      } catch {
        /* fall through to the plain filename */
      }
    }
    const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(contentDisposition);
    if (plain) return sanitizeFilename(plain[1]);
  }
  try {
    const parsed = new URL(url);
    const last = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    if (last && /\.[a-z0-9]{2,5}$/i.test(last)) return sanitizeFilename(last);
    if (last) return sanitizeFilename(last);
  } catch {
    /* keep the fallback */
  }
  const ext = contentType?.includes('zip') ? '.zip' : contentType?.includes('rar') ? '.rar' : '.bin';
  return `download${ext}`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** exp;
  return `${value.toFixed(value >= 10 || exp === 0 ? 0 : 1)} ${units[exp]}`;
}

export class DownloadManager extends EventEmitter {
  /**
   * @param {{stateFile?: string | null, defaultDir?: string | null,
   *          maxConcurrency?: number, fetchImpl?: typeof fetch}} [options]
   */
  constructor({ stateFile = null, defaultDir = null, maxConcurrency = MAX_CONCURRENCY, fetchImpl = fetch } = {}) {
    super();
    this.stateFile = stateFile;
    this.defaultDir = defaultDir;
    this.maxConcurrency = maxConcurrency;
    this.fetchImpl = fetchImpl;
    this.items = new Map();
    this.active = new Set();
    this.controllers = new Map();
    this.sequence = 0;
  }

  async load() {
    if (!this.stateFile) return;
    try {
      const raw = await fsp.readFile(this.stateFile, 'utf8');
      const data = JSON.parse(raw);
      for (const item of data.items || []) {
        // Anything mid-flight when the app died is resumable, not complete.
        const status = item.status === 'downloading' ? 'paused' : item.status;
        this.items.set(item.id, { ...item, status, speed: 0, etaSeconds: null });
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') this.emit('log', { level: 'warn', message: `download state unreadable: ${err.message}` });
    }
  }

  async #persist() {
    if (!this.stateFile) return;
    const payload = { savedAt: new Date().toISOString(), items: [...this.items.values()] };
    try {
      await fsp.mkdir(path.dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
      await fsp.rename(tmp, this.stateFile);
    } catch (err) {
      this.emit('log', { level: 'warn', message: `download state not saved: ${err.message}` });
    }
  }

  #emitItem(item) {
    this.emit('progress', { ...item });
  }

  list() {
    return [...this.items.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  get(id) {
    return this.items.get(id) || null;
  }

  /**
   * @param {{url: string, filename?: string | null, dir?: string | null, title?: string,
   *          headers?: Record<string, string>, referer?: string | null,
   *          topicId?: number | null}} input
   * @returns {any}
   */
  add({ url, filename = null, dir = null, title = '', headers = {}, referer = null, topicId = null }) {
    if (!url) throw new Error('download needs a url');
    const id = `dl-${Date.now().toString(36)}-${(this.sequence += 1).toString(36)}`;
    const targetDir = dir || this.defaultDir;
    if (!targetDir) throw new Error('download needs a target directory');
    const item = {
      id,
      url,
      title: title || filename || url,
      filename: filename
        ? sanitizeFilename(filename)
        : filenameFromResponse({ url, contentDisposition: null, contentType: null }) ?? '',
      dir: targetDir,
      headers: referer ? { ...headers, referer } : headers,
      status: 'queued',
      received: 0,
      total: null,
      speed: 0,
      etaSeconds: null,
      error: null,
      topicId,
      createdAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.items.set(id, item);
    this.emit('added', { ...item });
    this.#emitItem(item);
    void this.#persist();
    queueMicrotask(() => this.#pump());
    return item;
  }

  async #pump() {
    if (this.active.size >= this.maxConcurrency) return;
    for (const item of this.items.values()) {
      if (this.active.size >= this.maxConcurrency) break;
      if (item.status !== 'queued') continue;
      void this.#run(item);
    }
  }

  #partPath(item) {
    const name = item.filename || 'download.bin';
    return path.join(item.dir, `${name}.part`);
  }

  #finalPath(item) {
    const name = item.filename || 'download.bin';
    return path.join(item.dir, name);
  }

  async #run(item) {
    this.active.add(item.id);
    const controller = new AbortController();
    this.controllers.set(item.id, controller);
    item.status = 'downloading';
    item.error = null;
    this.#emitItem(item);

    try {
      await fsp.mkdir(item.dir, { recursive: true });
      const part = this.#partPath(item);
      let start = 0;
      try {
        const stat = await fsp.stat(part);
        start = stat.size;
      } catch {
        start = 0;
      }
      const headers = { ...item.headers };
      if (start > 0) headers.range = `bytes=${start}-`;

      const res = await this.fetchImpl(item.url, { headers, redirect: 'follow', signal: controller.signal });
      if (start > 0 && res.status !== 206) {
        // Server ignored the range: restart from zero rather than corrupting.
        start = 0;
        await fsp.rm(part, { force: true });
      }
      if (!res.ok && res.status !== 206) {
        throw new Error(`HTTP ${res.status} ${res.statusText || ''}`.trim());
      }

      if (!item.filename) {
        item.filename = filenameFromResponse({
          url: res.url || item.url,
          contentDisposition: res.headers.get('content-disposition'),
          contentType: res.headers.get('content-type'),
        });
        item.missingFilename = false;
      }
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      const isPage = contentType.startsWith('text/html') || contentType.startsWith('application/xhtml');
      if (isPage && FILE_EXT.test(item.filename ?? '')) {
        // Saving this would put a 30 KB error page in the library under a .rar name.
        try {
          await res.body?.cancel();
        } catch {
          /* the body may already be locked; the throw below is what matters */
        }
        throw new Error(
          `host answered with an HTML page (${contentType}) instead of the file — this link needs the host's own browser flow`,
        );
      }

      const contentLength = Number(res.headers.get('content-length'));
      const contentRange = res.headers.get('content-range');
      const rangeTotal = contentRange ? Number(/\/(\d+)$/.exec(contentRange)?.[1]) : NaN;
      item.total = Number.isFinite(rangeTotal) ? rangeTotal : Number.isFinite(contentLength) ? start + contentLength : null;
      item.received = start;

      const out = createWriteStream(part, { flags: start > 0 ? 'a' : 'w' });
      const reader = res.body?.getReader();
      if (!reader) throw new Error('response had no body');

      let lastTick = Date.now();
      let lastBytes = item.received;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (controller.signal.aborted) throw new Error('cancelled');
        await new Promise((resolve, reject) => {
          out.write(Buffer.from(value), (err) => (err ? reject(err) : resolve(undefined)));
        });
        item.received += value.byteLength;
        const now = Date.now();
        if (now - lastTick >= PROGRESS_INTERVAL_MS) {
          const elapsed = (now - lastTick) / 1000;
          item.speed = (item.received - lastBytes) / elapsed;
          item.etaSeconds = item.total && item.speed > 0 ? (item.total - item.received) / item.speed : null;
          lastTick = now;
          lastBytes = item.received;
          this.#emitItem(item);
        }
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve(undefined))));

      if (item.total && item.received < item.total) {
        throw new Error(`incomplete transfer: ${item.received}/${item.total} bytes`);
      }
      await fsp.rename(part, this.#finalPath(item));
      item.status = 'done';
      item.path = this.#finalPath(item);
      item.speed = 0;
      item.etaSeconds = 0;
      item.finishedAt = new Date().toISOString();
      this.#emitItem(item);
      this.emit('done', { ...item });
    } catch (err) {
      const aborted = controller.signal.aborted;
      item.speed = 0;
      item.error = String(err?.message || err);
      item.status = aborted ? 'paused' : 'error';
      this.#emitItem(item);
      this.emit(aborted ? 'paused' : 'error', { ...item, error: item.error });
    } finally {
      this.controllers.delete(item.id);
      this.active.delete(item.id);
      await this.#persist();
      queueMicrotask(() => this.#pump());
    }
  }

  pause(id) {
    const item = this.items.get(id);
    if (!item || item.status === 'done') return false;
    const controller = this.controllers.get(id);
    if (controller) {
      controller.abort();
      return true;
    }
    item.status = 'paused';
    this.#emitItem(item);
    void this.#persist();
    return true;
  }

  cancel(id) {
    const item = this.items.get(id);
    if (!item) return false;
    this.pause(id);
    item.status = 'cancelled';
    this.#emitItem(item);
    void fsp.rm(this.#partPath(item), { force: true }).catch(() => {});
    void this.#persist();
    return true;
  }

  resume(id) {
    const item = this.items.get(id);
    if (!item || item.status === 'done' || item.status === 'downloading') return null;
    item.status = 'queued';
    item.error = null;
    this.#emitItem(item);
    void this.#pump();
    return item;
  }

  retry(id) {
    return this.resume(id) ?? false;
  }

  remove(id) {
    const item = this.items.get(id);
    if (!item) return false;
    this.pause(id);
    this.items.delete(id);
    this.emit('removed', { id });
    void this.#persist();
    return true;
  }

  async shutdown() {
    for (const controller of this.controllers.values()) controller.abort();
    // Give aborted transfers a tick to write their paused state before the
    // final snapshot, so a restart resumes from the bytes actually on disk.
    await new Promise((resolve) => setTimeout(resolve, 60));
    await this.#persist();
  }
}
