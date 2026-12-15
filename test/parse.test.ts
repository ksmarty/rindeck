import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import {
  absolutize,
  classifyLink,
  decodeEntities,
  extractLinks,
  htmlToText,
  pageTitle,
  parseIndex,
  parsePagination,
  parseSearchResults,
  parseTopic,
  parseTopics,
  stripTags,
} from '../src/core/rin/parse.js';

const fixture = (name: string) => readFileSync(`test/fixtures/${name}`, 'utf8');

describe('entities and text', () => {
  test('decodes named and numeric entities', () => {
    expect(decodeEntities('Portal 2 &amp; &quot;mods&quot; &#39;x&#39; &#8212; y')).toBe(
      'Portal 2 & "mods" \'x\' — y',
    );
  });

  test('stripTags drops markup but keeps text', () => {
    expect(stripTags('<b>Releases</b><br /><span>2</span>')).toBe('Releases2');
  });

  test('htmlToText turns block tags and breaks into newlines', () => {
    const text = htmlToText('<p>one</p><p>two</p>three<br />four');
    expect(text.split('\n').map((line) => line.trim())).toEqual(['one', 'two', 'three', 'four']);
  });

  test('absolutize resolves relative hrefs against the forum base', () => {
    expect(absolutize('./viewtopic.php?f=10&t=1')).toBe('https://cs.rin.ru/forum/viewtopic.php?f=10&t=1');
    expect(absolutize('https://filecrypt.cc/Container/ABC.html')).toBe('https://filecrypt.cc/Container/ABC.html');
    expect(absolutize('#anchor')).toBeNull();
  });
});

describe('forum index', () => {
  const index = parseIndex(fixture('index.html'));

  test('finds both top-level categories', () => {
    expect(index.categories.map((c) => c.name)).toEqual(['Russian Forums (Форумы)', 'English Forums']);
  });

  test('keeps English forum order and ids', () => {
    const english = index.categories.find((c) => c.name === 'English Forums');
    expect(english?.forums.map((f) => f.id)).toEqual([10, 14, 20, 22, 19, 15, 24]);
  });

  test('attaches subforums to their parent', () => {
    const main = index.categories.flatMap((c) => c.forums).find((f) => f.id === 10);
    expect(main?.subforums.map((s) => s.id)).toEqual([29, 32, 38]);
    expect(main?.subforums.map((s) => s.name)).toEqual([
      'Releases',
      'Standalones',
      'Other Gaming Platforms',
    ]);
  });
});

describe('topic lists', () => {
  const forum = parseTopics(fixture('forum-29.html'));

  test('parses every row on a full page', () => {
    expect(forum.topics.length).toBe(108);
  });

  test('reads label, author and counters from a sticky', () => {
    const sticky = forum.topics.find((t) => t.id === 98066);
    expect(sticky).toMatchObject({
      forumId: 29,
      label: 'Important',
      author: 'RessourectoR',
      views: 176601,
    });
    expect(sticky?.replies).toBeGreaterThan(400);
  });

  test('reads pagination from the header', () => {
    expect(forum.pagination).toMatchObject({ current: 1, total: 1 });
  });
});

describe('search results', () => {
  const results = parseSearchResults(fixture('search.html'));

  test('parses the reported total and the rows', () => {
    expect(results.total).toBe(171);
    expect(results.topics.length).toBeGreaterThan(50);
  });

  test('rows without a title attribute still parse', () => {
    const first = results.topics[0];
    expect(first?.id).toBeGreaterThan(0);
    expect(first?.title).toBe('Portal');
    expect(first?.label).toBe('Info');
  });
});

describe('topic pages', () => {
  const topic = parseTopic(fixture('topic-portal2.html'));

  test('reads the poster from a bare postauthor tag', () => {
    expect(topic.title).toContain('Portal 2');
    expect(topic.posts[0]?.author).toBe('Whatever.');
    expect(topic.posts.every((post) => post.author.length > 0)).toBe(true);
  });

  test('reads the title, post count and pagination', () => {
    expect(topic.title).toContain('Portal 2');
    expect(topic.posts.length).toBe(15);
    expect(topic.pagination).toMatchObject({ current: 1, total: 161, perPage: 15 });
  });

  test('a signature block is not a post and its links stay out', () => {
    const html = [
      `<div id="pageheader"><h2>Luna's Fishing Garden</h2></div>`,
      '<b class="postauthor">uploader</b><b>Posted:</b> Today',
      '<div class="postbody">Mirror: <a href="https://privatebin.rinuploads.org/?abc#key">paste</a></div>',
      '<div class="postbody"><br />_________________<br /><a href="https://filecrypt.cc/Container/DEADBEEF.html">my uploads</a></div>',
    ].join('\n');
    const parsed = parseTopic(html);
    expect(parsed.posts.length).toBe(1);
    expect(parsed.posts[0]?.links.map((l) => l.kind)).toContain('paste');
    expect(parsed.posts.flatMap((p) => p.links).some((l) => l.kind === 'container')).toBe(false);
  });

  test('first post text keeps the store link and drops markup', () => {
    const post = topic.posts[0];
    expect(post?.text).toContain('store.steampowered.com/app/620');
    expect(post?.text).not.toContain('<');
  });

  test('classifies the links inside a post', () => {
    const kinds = new Set(topic.posts[0]?.links.map((l) => l.kind));
    expect(kinds.has('steam')).toBe(true);
    expect(kinds.has('topic')).toBe(true);
  });

  test('finds the privatebin pastes in a sharing thread', () => {
    const scs = parseTopic(fixture('scs-portal2.html'));
    const pastes = scs.posts.flatMap((p) => p.links).filter((l) => l.kind === 'paste');
    expect(pastes.length).toBeGreaterThan(5);
    expect(pastes[0]?.url.startsWith('https://privatebin.')).toBe(true);
  });

  test('pageTitle survives a page with no h2', () => {
    expect(pageTitle('<html><head><title>CS.RIN.RU</title></head></html>')).toContain('CS.RIN.RU');
  });
});

describe('link classification', () => {
  test('recognises the kinds the resolver acts on', () => {
    expect(classifyLink('https://cs.rin.ru/forum/viewtopic.php?f=10&t=59237')).toMatchObject({
      kind: 'topic',
      topicId: 59237,
      forumId: 10,
    });
    expect(classifyLink('https://filecrypt.cc/Container/A3A2BFCA89.html')).toMatchObject({
      kind: 'container',
      service: 'filecrypt',
    });
    expect(classifyLink('https://privatebin.rinuploads.org/?abc#key')).toMatchObject({ kind: 'paste' });
    expect(classifyLink('https://store.steampowered.com/app/620')).toMatchObject({ kind: 'steam', appid: 620 });
    expect(classifyLink('https://cs.rin.ru/forum/download/file.php?id=42')).toMatchObject({
      kind: 'attachment',
    });
    expect(classifyLink('not a url')).toMatchObject({ kind: 'forum-other' });
    expect(classifyLink('./download/file.php?id=9')).toMatchObject({ kind: 'attachment' });
  });

  test('extractLinks skips navigation chrome', () => {
    const links = extractLinks(
      '<a href="./ucp.php?mode=login">Login</a><a href="https://gofile.io/d/x">file</a><a href="#top">top</a>',
    );
    expect(links.map((l) => l.kind)).toContain('host');
    expect(links.length).toBeLessThan(3);
  });

  test('pagination reads the active page out of the strong tag', () => {
    const html =
      '<p class="gensmall"><b>Go to page <strong>3</strong><span class="page-sep">, </span><a href="?start=45">4</a> <a href="?start=0">1</a></b></p>';
    expect(parsePagination(html).current).toBe(3);
  });
});
