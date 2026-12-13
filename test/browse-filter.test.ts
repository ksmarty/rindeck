import { describe, expect, test } from 'bun:test';
import { isGameTopic } from '../src/bun/browse.ts';
import type { Topic } from '../src/shared/types.ts';

function topic(title: string, sticky = false): Topic {
  return { id: 1, title, url: 'https://cs.rin.ru/forum/viewtopic.php?t=1', forumId: 10, sticky, replies: 1, views: 1, art: null } as Topic;
}

describe('isGameTopic', () => {
  test('keeps a plain game thread', () => {
    expect(isGameTopic(topic('Sea Power: Naval Combat in the Missile Age'))).toBe(true);
    expect(isGameTopic(topic('UNCHARTED: Legacy of Thieves Collection'))).toBe(true);
  });

  test('keeps a tagged release thread', () => {
    expect(isGameTopic(topic('[Info] Hades'))).toBe(true);
    expect(isGameTopic(topic('[SCS] Balatro'))).toBe(true);
  });

  test('drops stickies even when they name a game', () => {
    expect(isGameTopic(topic('Hades', true))).toBe(false);
  });

  test('drops the site housekeeping that shares the listing', () => {
    for (const title of [
      'FAQ - Frequently Asked Questions [last updated: 01.12.26]',
      'Forum rules [last updated: 01.12.26]',
      'Donations for hosting expenses',
      'Downtime information, alternative domains and more',
      'Privacy policy [last updated: 31.01.25]',
      'Recommended download and upload sites',
      'Deals | Free games & software | Giveaways | Info',
      'SteamInfo BBCode generator',
      'Steam metadata (manifest and ACF) files - share them here',
      'Configuring games in Green Luma',
      'Hypervisor cracks support',
      'A Hypervisor(-less) Denuvo bypass for Linux',
      'RIN SteamInternals - A broad collection of Steam internals',
      'How to protect against malicious filehosters [updated]',
    ]) {
      expect(isGameTopic(topic(title))).toBe(false);
    }
  });

  test('a game whose name merely starts with a common word survives', () => {
    expect(isGameTopic(topic('SteamWorld Dig 2'))).toBe(true);
    expect(isGameTopic(topic('Guidebook of the Dead'))).toBe(true);
  });
});

describe('BrowseService listing', () => {
  // RinSession parses as it fetches. Running parseTopics over its return value
  // (the bug behind an empty grid) yields zero rows, so the service is handed a
  // session double here: whatever it returns is what the grid paints.
  test('paints the rows the session already parsed', async () => {
    const { BrowseService } = await import('../src/bun/browse.ts');
    const session = {
      index: async () => ({ categories: [{ name: 'Main', forums: [] }] }),
      forum: async () => ({
        forumName: 'Main Forum',
        topics: [
          { id: 1, title: 'Hades', url: 'https://cs.rin.ru/forum/viewtopic.php?t=1', forumId: 10, replies: 3, views: 9 },
          { id: 2, title: 'Forum rules', url: 'https://cs.rin.ru/forum/viewtopic.php?t=2', forumId: 10, replies: 0, views: 1 },
        ],
        pagination: { current: 1, total: 12, perPage: 15 },
      }),
      search: async () => ({ total: 1, topics: [] }),
      topic: async () => ({ title: 'Hades', label: 'Info', posts: [], url: 'https://cs.rin.ru/forum/viewtopic.php?t=1' }),
    };
    const service = new BrowseService({} as never, { session: session as never });
    const lookup = async () => null;
    (service.art as unknown as { lookup: typeof lookup }).lookup = lookup;

    const page = await service.topics(10, 0);
    expect(page.topics.map((t) => t.id)).toEqual([1]);
    expect(page.forumName).toBe('Main Forum');
    // A page count is not a thread count; the shelf must not claim "1 of 1".
    expect(page.total).toBeNull();
    expect(page.pagination).toEqual({ current: 1, total: 12, perPage: 15 });

    const categories = await service.forums();
    expect(categories.categories.length).toBe(1);
  });
});
