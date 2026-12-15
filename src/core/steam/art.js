// Steam Store metadata: turns a forum thread title into an appid and cover art.
// Keyless endpoints, cached on disk, with a small concurrency gate because the
// store API is rate limited per IP.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SteamGridDbService } from './sgdb.js';

const SEARCH_URL = 'https://store.steampowered.com/api/storesearch/';
const CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps';

export function coverUrls(appid) {
  const header = `${CDN}/${appid}/header.jpg`;
  return {
    cover: `${CDN}/${appid}/library_600x900_2x.jpg`,
    coverSmall: `${CDN}/${appid}/library_600x900.jpg`,
    header,
    // `wide` is the shape the Artwork type and the Steam shortcut writer read.
    wide: header,
    hero: `${CDN}/${appid}/library_hero.jpg`,
    capsule: `${CDN}/${appid}/capsule_616x353.jpg`,
    logo: `${CDN}/${appid}/logo.png`,
  };
}

// Forum titles carry decoration: "[Info] Portal 2", "Skull & Bones [Online Only]
// [NOT CRACKED]", "Baldur's Gate III", "Shank 1 + Shank 2". Strip it down to
// something the store can match.
export function normalizeTitle(raw) {
  let t = String(raw ?? '');
  t = t.replace(/\[[^\]]{1,64}\]/g, ' ');
  t = t.replace(/\([^)]*\)/g, ' ');
  t = t.replace(
    /\b(discussion|cracks?|cracked|download|update|updates|dlc|goty|deluxe|definitive|edition|remaster(ed)?|repack|multi\d*|online only|early access|pre-?release|pre-?order|not cracked|hypervisor playable|f2p|free to play|v?\d+(\.\d+)+)\b/gi,
    ' ',
  );
  t = t.replace(/\s*[-–—|:]\s*/g, ' ');
  t = t.replace(/[._]+/g, ' ');
  t = t.replace(/\s{2,}/g, ' ').trim();
  return t;
}

const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11 };

// "Baldur's Gate III" is "Baldur's Gate 3" in the store, "Shank 1 + Shank 2" is
// two games, "Metro 2033 Redux and Metro Last Light Redux" is a bundle. Try the
// literal title, then the numeral translation, then the first clause of a
// compound title, and keep whichever the store ranks highest.
export function searchTerms(raw) {
  const base = normalizeTitle(raw);
  if (!base) return [];
  const terms = [base];

  const roman = base.replace(/\b(i{1,3}|iv|v|vi{1,3}|ix|x|xi)\b$/i, (word) => String(ROMAN[word.toLowerCase()] ?? word));
  if (roman !== base) terms.push(roman);

  const firstClause = base.split(/\s+(?:and|\+|&|vs\.?)\s+/i)[0].trim();
  if (firstClause && firstClause.length >= 3 && !terms.includes(firstClause)) terms.push(firstClause);

  if (roman !== base) {
    const romanClause = roman.split(/\s+(?:and|\+|&|vs\.?)\s+/i)[0].trim();
    if (romanClause.length >= 3 && !terms.includes(romanClause)) terms.push(romanClause);
  }

  // "UTOPIA 9 - A Volatile Vacation" and "Crimson Banner: The War of
  // Liberation" put the game before a subtitle, so drop the subtitle too.
  const cleaned = String(raw ?? '')
    .replace(/\[[^\]]{1,64}\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .trim();
  const head = normalizeTitle(cleaned.split(/\s*[-–—:|]\s+/)[0]);
  if (head && head.length >= 3 && !terms.includes(head)) terms.push(head);
  return terms;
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
   *          minGapMs?: number, concurrency?: number, ttlMs?: number,
   *          steamGridDbKey?: string, fetchImpl?: typeof fetch}} [options]
   */
  constructor({
    cachePath = null,
    logger = () => {},
    minGapMs = 40,
    concurrency = 6,
    ttlMs = 1000 * 60 * 60 * 24 * 14,
    steamGridDbKey = '',
    fetchImpl = globalThis.fetch,
  } = {}) {
    this.cachePath = cachePath;
    this.log = logger;
    this.minGapMs = minGapMs;
    this.concurrency = concurrency;
    this.ttlMs = ttlMs;
    this.fetchImpl = fetchImpl ?? globalThis.fetch;
    this.sgdb = new SteamGridDbService({ apiKey: steamGridDbKey, fetchImpl: this.fetchImpl, logger });
    this.cache = new Map();
    // The store answers twenty simultaneous title searches in well under a
    // second (measured 418 ms for 20, all 200s), so a strict one-at-a-time
    // queue only made a shelf of ninety tiles take half a minute.
    this.active = 0;
    this.waiters = [];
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

  async #slot() {
    if (this.active < this.concurrency) {
      this.active += 1;
      return;
    }
    await new Promise((resolve) => this.waiters.push(resolve));
  }

  #release() {
    const next = this.waiters.shift();
    // A handed-over slot is not returned here: the queue keeps the count.
    if (next) next();
    else this.active -= 1;
  }

  async #request(url) {
    const wait = this.lastCall + this.minGapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastCall = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await this.fetchImpl(url, {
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
    if (this.#cached(hit, force)) return hit.art ?? null;

    await this.#slot();
    try {
      const again = this.cache.get(key);
      if (this.#cached(again, force)) return again.art ?? null;
      let art = null;
      let bestScore = 0;
      for (const term of searchTerms(rawTitle)) {
        const data = await this.#request(`${SEARCH_URL}?term=${encodeURIComponent(term)}&l=english&cc=US`);
        if (!data || !Array.isArray(data.items) || !data.items.length) continue;
        const ranked = data.items
          .filter((it) => it.type === 'app' || it.type === 'game')
          .map((it) => ({ it, score: scoreMatch(term, it) }))
          .sort((a, b) => b.score - a.score);
        const best = ranked[0];
        if (best && best.score > bestScore) {
          bestScore = best.score;
          art = {
            appid: best.it.id,
            name: best.it.name,
            metascore: best.it.metascore || null,
            platforms: best.it.platforms || null,
            controllerSupport: best.it.controller_support || null,
            ...coverUrls(best.it.id),
          };
        }
        // A near-exact hit on the literal title is not improved by retrying.
        if (bestScore >= 0.92) break;
      }
      if (bestScore < 0.6) art = null;
      if (!art && this.sgdb.enabled) {
        art = await this.sgdb.lookup(rawTitle, { terms: searchTerms(rawTitle) });
      }
      this.cache.set(key, { art, keyed: this.sgdb.enabled, expires: Date.now() + this.ttlMs, at: Date.now() });
      this.dirty = true;
      return art;
    } finally {
      this.#release();
    }
  }

  /**
   * Whether a cached entry answers this lookup. A missing result recorded
   * before a SteamGridDB key existed is not final — adding the key must get
   * the title another chance without waiting out the TTL.
   */
  #cached(entry, force) {
    if (force || !entry) return false;
    if (entry.expires && entry.expires <= Date.now()) return false;
    if (!entry.art && Boolean(entry.keyed) !== this.sgdb.enabled) return false;
    return true;
  }

  /** @returns {boolean} whether the key actually changed. */
  setSteamGridDbKey(key) {
    const changed = this.sgdb.setApiKey(key);
    if (changed) this.dirty = true;
    return changed;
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
