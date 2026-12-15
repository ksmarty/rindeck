// SteamGridDB artwork fallback. The Steam store lookup only knows what Valve
// still lists by name; delisted games, non-Steam releases and titles the store
// renames end up with a bare tile. When a SteamGridDB key is configured this
// fills those in — it is never the first choice, because the store answers
// without a key and its CDN URLs are exact.
const API = 'https://www.steamgriddb.com/api/v2';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) RinDeck/0.1';
// Below this match the autocomplete row is a different game, not a typo away.
const MIN_SCORE = 0.6;

function scoreMatch(query, item) {
  const a = query.toLowerCase().replace(/[^a-z0-9 ]+/g, '');
  const b = String(item?.name ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, '');
  if (!b) return 0;
  if (a === b) return 1;
  if (b.startsWith(a)) return 0.92;
  if (a.startsWith(b)) return 0.8;
  const aw = new Set(a.split(' ').filter(Boolean));
  const bw = new Set(b.split(' ').filter(Boolean));
  const shared = [...aw].filter((word) => bw.has(word)).length;
  return (shared / Math.max(aw.size, bw.size)) * 0.75;
}

// Grid entries carry votes and flags; NSFW and photosensitive art must never
// land on a TV shelf, and the most-upvoted clean entry is the closest thing the
// API has to "the canonical cover".
function pickAsset(response) {
  const items = Array.isArray(response?.data) ? response.data : [];
  const usable = items.filter(
    (item) => item && typeof item.url === 'string' && item.url && item.nsfw !== true && item.epilepsy !== true,
  );
  if (!usable.length) return null;
  const votes = (item) => (Number(item.upvotes) || 0) - (Number(item.downvotes) || 0);
  // The sort is stable, so SteamGridDB's own ordering breaks ties.
  return [...usable].sort((a, b) => votes(b) - votes(a))[0].url;
}

export class SteamGridDbService {
  /**
   * @param {{apiKey?: string, fetchImpl?: typeof fetch, logger?: (message: string, fields?: object) => void, timeoutMs?: number}} [options]
   */
  constructor({ apiKey = '', fetchImpl = globalThis.fetch, logger = () => {}, timeoutMs = 10_000 } = {}) {
    this.apiKey = String(apiKey ?? '').trim();
    this.fetch = fetchImpl ?? globalThis.fetch;
    this.log = logger;
    this.timeoutMs = timeoutMs;
  }

  get enabled() {
    return this.apiKey.length > 0;
  }

  /** @returns {boolean} whether the key actually changed. */
  setApiKey(key) {
    const next = String(key ?? '').trim();
    if (next === this.apiKey) return false;
    this.apiKey = next;
    return true;
  }

  async #get(path) {
    if (!this.enabled) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetch(`${API}${path}`, {
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          accept: 'application/json',
          'user-agent': UA,
        },
        signal: controller.signal,
      });
      if (res.status === 401 || res.status === 403) {
        this.log('steamgriddb rejected the key', { status: res.status });
        return null;
      }
      if (!res.ok) return null;
      const body = await res.json();
      if (!body || body.success === false) return null;
      return body;
    } catch (error) {
      this.log('steamgriddb request failed', { path, error: String(error) });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Title → art object shaped like the Steam service's result, or null.
   * @param {string} rawTitle
   * @param {{terms?: string[]}} [options] terms already normalised by the caller
   */
  async lookup(rawTitle, { terms = [] } = {}) {
    if (!this.enabled) return null;
    const candidates = terms.length ? terms : [String(rawTitle ?? '').trim()].filter(Boolean);
    if (!candidates.length) return null;

    let best = null;
    for (const term of candidates) {
      const result = await this.#get(`/search/autocomplete/${encodeURIComponent(term)}`);
      const items = Array.isArray(result?.data) ? result.data : [];
      for (const item of items) {
        const score = scoreMatch(term, item);
        if (!best || score > best.score || (score === best.score && item.verified === true && best.item.verified !== true)) {
          best = { item, score };
        }
      }
      if (best && best.score >= 0.92) break;
    }
    if (!best || best.score < MIN_SCORE) return null;

    const id = best.item.id;
    const [covers, wides, heroes, logos] = await Promise.all([
      this.#get(`/grids/game/${id}?dimensions=600x900&types=static`),
      this.#get(`/grids/game/${id}?dimensions=920x430&types=static`),
      this.#get(`/heroes/game/${id}?dimensions=1920x620&types=static`),
      this.#get(`/logos/game/${id}?types=static`),
    ]);
    const cover = pickAsset(covers);
    const wide = pickAsset(wides);
    const hero = pickAsset(heroes);
    const logo = pickAsset(logos);
    if (!cover && !wide && !hero && !logo) return null;

    return {
      appid: null,
      name: best.item.name,
      cover,
      coverSmall: null,
      header: wide,
      wide,
      hero,
      logo,
      score: best.score,
      source: 'steamgriddb',
    };
  }
}
