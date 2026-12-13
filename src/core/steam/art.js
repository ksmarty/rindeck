// Steam Store metadata: turns a forum thread title into an appid and cover art.
// Keyless endpoints, cached on disk, with a small concurrency gate because the
// store API is rate limited per IP.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const SEARCH_URL = 'https://store.steampowered.com/api/storesearch/';
const CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps';

export function coverUrls(appid) {
  return {
    cover: `${CDN}/${appid}/library_600x900_2x.jpg`,
    coverSmall: `${CDN}/${appid}/library_600x900.jpg`,
    header: `${CDN}/${appid}/header.jpg`,
    hero: `${CDN}/${appid}/library_hero.jpg`,
    capsule: `${CDN}/${appid}/capsule_616x353.jpg`,
    logo: `${CDN}/${appid}/logo.png`,
  };
}

// Forum titles carry decoration: "[Info] Portal 2", "Portal 2 | Discussion",
// "Portal.2-SKIDROW". Strip it down to something the store can match.
export function normalizeTitle(raw) {
  let t = String(raw ?? '');
  t = t.replace(/^\s*\[[^\]]{1,24}\]\s*/, '');
  t = t.replace(/\([^)]*\)/g, ' ');
  t = t.replace(/\b(discussion|cracks?|download|update|updates|dlc|goty|deluxe|definitive|edition|repack|multi\d*|v?\d+(\.\d+)+)\b/gi, ' ');
  t = t.replace(/\s*[-–—|:]\s*/g, ' ');
  t = t.replace(/[._]+/g, ' ');
  t = t.replace(/\s{2,}/g, ' ').trim();
  return t;
}

function scoreMatch(query, item) {
  const a = query.toLowerCase().replace(/[^a-z0-9 ]+/g, '');
  const b = String(item.name || '').toLowerCase().replace(/[^a-z0-9 ]+/g, '');
  if (!b) return 0;
  if (a === b) return 1;
  if (b.startsWith(a)) return 0.92;
  if (a.startsWith(b)) return 0.8;
  const aw = new Set(a.split(' ').filter(Boolean));
  const bw = new Set(b.split(' ').filter(Boolean));
  const shared = [...aw].filter((w) => bw.has(w)).length;
  return shared / Math.max(aw.size, bw.size) * 0.75;
}

export class SteamArtService {
  /**
   * @param {{cachePath?: string | null, logger?: (message: string) => void,
   *          minGapMs?: number, ttlMs?: number}} [options]
   */
  constructor({ cachePath = null, logger = () => {}, minGapMs = 220, ttlMs = 1000 * 60 * 60 * 24 * 14 } = {}) {
    this.cachePath = cachePath;
    this.log = logger;
    this.minGapMs = minGapMs;
    this.ttlMs = ttlMs;
    this.cache = new Map();
    this.queue = Promise.resolve();
    this.lastCall = 0;
    this.dirty = false;
    this.loaded = false;
  }

  async load() {
    if (this.loaded || !this.cachePath) return;
    this.loaded = true;
    try {
      const raw = await readFile(this.cachePath, 'utf8');
      const data = JSON.parse(raw);
      for (const [k, v] of Object.entries(data)) this.cache.set(k, v);
    } catch {
      // No cache yet: first run writes it.
    }
  }

  async save() {
    if (!this.cachePath || !this.dirty) return;
    this.dirty = false;
    try {
      await mkdir(dirname(this.cachePath), { recursive: true });
      const obj = Object.fromEntries(this.cache);
      await writeFile(this.cachePath, JSON.stringify(obj));
    } catch (err) {
      this.log('steam cache save failed', { error: String(err) });
    }
  }

  #serial(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  async #request(url) {
    const wait = this.lastCall + this.minGapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastCall = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, {
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) RinDeck/0.1',
          accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // Title → { appid, name, cover... } or null. Negative results are cached so a
  // listing does not re-query the store every refresh.
  async lookup(rawTitle, { force = false } = {}) {
    await this.load();
    const key = normalizeTitle(rawTitle).toLowerCase();
    if (!key) return null;
    const hit = this.cache.get(key);
    if (!force && hit && (!hit.expires || hit.expires > Date.now())) return hit.art ?? null;

    return this.#serial(async () => {
      const again = this.cache.get(key);
      if (!force && again && (!again.expires || again.expires > Date.now())) return again.art ?? null;
      const url = `${SEARCH_URL}?term=${encodeURIComponent(key)}&l=english&cc=US`;
      const data = await this.#request(url);
      let art = null;
      if (data && Array.isArray(data.items) && data.items.length) {
        const ranked = data.items
          .filter((it) => it.type === 'app' || it.type === 'game')
          .map((it) => ({ it, score: scoreMatch(key, it) }))
          .sort((a, b) => b.score - a.score);
        const best = ranked[0];
        if (best && best.score >= 0.6) {
          art = {
            appid: best.it.id,
            name: best.it.name,
            metascore: best.it.metascore || null,
            platforms: best.it.platforms || null,
            controllerSupport: best.it.controller_support || null,
            ...coverUrls(best.it.id),
          };
        }
      }
      this.cache.set(key, { art, expires: Date.now() + this.ttlMs, at: Date.now() });
      this.dirty = true;
      return art;
    });
  }

  async enrichTopics(topics, { onUpdate } = {}) {
    const out = [];
    for (const topic of topics) {
      const art = await this.lookup(topic.title);
      const enriched = { ...topic, art };
      out.push(enriched);
      onUpdate?.(enriched);
    }
    await this.save();
    return out;
  }
}
