import { describe, expect, test } from 'bun:test';
import { SteamArtService } from '../src/core/steam/art.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function storeSays(items) {
  return json({ items });
}

function fakeFetch({ store = { items: [] }, sgdb = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} });
    const href = String(url);
    if (href.includes('store.steampowered.com')) return storeSays(store.items);
    if (href.includes('/search/autocomplete/')) {
      return json({ success: true, data: sgdb.autocomplete ?? [] });
    }
    if (href.includes('/grids/game/') && href.includes('600x900')) {
      return json({ success: true, data: sgdb.covers ?? [] });
    }
    if (href.includes('/grids/game/')) return json({ success: true, data: sgdb.wides ?? [] });
    if (href.includes('/heroes/game/')) return json({ success: true, data: sgdb.heroes ?? [] });
    if (href.includes('/logos/game/')) return json({ success: true, data: sgdb.logos ?? [] });
    return json({ error: 'unexpected' }, 404);
  };
  return { fetchImpl, calls };
}

const LUNA = {
  id: 5272332,
  name: "Luna's Fishing Garden",
  verified: true,
};

describe('SteamGridDB artwork fallback', () => {
  test('the Steam store answers first and SteamGridDB is never called', async () => {
    const { fetchImpl, calls } = fakeFetch({
      store: { items: [{ id: 620, name: 'Portal 2', type: 'app' }] },
      sgdb: { autocomplete: [LUNA] },
    });
    const art = new SteamArtService({ steamGridDbKey: 'key', fetchImpl });
    const result = await art.lookup('Portal 2');
    expect(result.appid).toBe(620);
    expect(result.wide).toContain('/apps/620/header.jpg');
    expect(calls.some((c) => c.url.includes('steamgriddb'))).toBe(false);
  });

  test('a title the store misses falls back to SteamGridDB', async () => {
    const { fetchImpl, calls } = fakeFetch({
      sgdb: {
        autocomplete: [LUNA],
        covers: [
          { url: 'https://cdn2.steamgriddb.com/grid/bad.png', nsfw: true, upvotes: 99, downvotes: 0 },
          { url: 'https://cdn2.steamgriddb.com/grid/cover.png', nsfw: false, epilepsy: false, upvotes: 4, downvotes: 1 },
          { url: 'https://cdn2.steamgriddb.com/grid/cover2.png', nsfw: false, upvotes: 1, downvotes: 0 },
        ],
        wides: [{ url: 'https://cdn2.steamgriddb.com/grid/wide.png', nsfw: false, upvotes: 2 }],
        heroes: [],
        logos: [],
      },
    });
    const art = new SteamArtService({ steamGridDbKey: 'key', fetchImpl });
    const result = await art.lookup("[Info] Luna's Fishing Garden");
    expect(result).not.toBeNull();
    expect(result.appid).toBeNull();
    expect(result.name).toBe("Luna's Fishing Garden");
    expect(result.cover).toBe('https://cdn2.steamgriddb.com/grid/cover.png');
    expect(result.wide).toBe('https://cdn2.steamgriddb.com/grid/wide.png');
    expect(result.hero).toBeNull();
    expect(result.logo).toBeNull();
    const sgdbCall = calls.find((c) => c.url.includes('steamgriddb'));
    expect(sgdbCall.headers.authorization).toBe('Bearer key');
  });

  test('without a key the fallback stays silent', async () => {
    const { fetchImpl, calls } = fakeFetch({ sgdb: { autocomplete: [LUNA] } });
    const art = new SteamArtService({ fetchImpl });
    expect(await art.lookup('Luna’s Fishing Garden')).toBeNull();
    expect(calls.some((c) => c.url.includes('steamgriddb'))).toBe(false);
  });

  test('a miss cached before the key existed is retried once the key is added', async () => {
    const { fetchImpl } = fakeFetch({
      sgdb: {
        autocomplete: [LUNA],
        covers: [{ url: 'https://cdn2.steamgriddb.com/grid/cover.png', nsfw: false }],
      },
    });
    const art = new SteamArtService({ fetchImpl });
    expect(await art.lookup("Luna's Fishing Garden")).toBeNull();
    expect(art.setSteamGridDbKey('key')).toBe(true);
    const result = await art.lookup("Luna's Fishing Garden");
    expect(result?.cover).toBe('https://cdn2.steamgriddb.com/grid/cover.png');
    // The second lookup must not re-query once a keyed answer is cached.
    expect(art.setSteamGridDbKey('key')).toBe(false);
  });

  test('a rejected key returns null instead of throwing', async () => {
    const fetchImpl = async (url) => {
      if (String(url).includes('steamgriddb')) return json({ success: false }, 401);
      return storeSays({ items: [] });
    };
    const art = new SteamArtService({ steamGridDbKey: 'wrong', fetchImpl });
    expect(await art.lookup('Luna’s Fishing Garden')).toBeNull();
  });

  test('an unrelated autocomplete row is rejected', async () => {
    const { fetchImpl } = fakeFetch({
      sgdb: {
        autocomplete: [{ id: 7, name: 'Completely Different Game', verified: true }],
        covers: [{ url: 'https://cdn2.steamgriddb.com/grid/x.png', nsfw: false }],
      },
    });
    const art = new SteamArtService({ steamGridDbKey: 'key', fetchImpl });
    expect(await art.lookup("Luna's Fishing Garden")).toBeNull();
  });
});
