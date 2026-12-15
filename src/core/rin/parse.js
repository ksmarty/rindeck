// HTML → data for the CS.RIN.RU forum skin (phpBB3, "rinDark").
// Regex based on purpose: the app runs in Electron's main process where no DOM
// parser exists, and the markup below is stable across the pages we read.

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', bull: '•', raquo: '»', laquo: '«',
  copy: '©', reg: '®', trade: '™', deg: '°', middot: '·', times: '×',
  euro: '€', pound: '£', yen: '¥', sect: '§', para: '¶', dagger: '†',
};

export function decodeEntities(input) {
  if (!input) return '';
  return String(input).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      return String.fromCodePoint(code);
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

export function stripTags(html) {
  return String(html ?? '').replace(/<[^>]*>/g, '');
}

// Posts are stored as HTML; this flattens them to readable text and keeps
// block boundaries as newlines so line-oriented extraction still works.
export function htmlToText(html) {
  let s = String(html ?? '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, '\n- ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/\u00a0/g, ' ');
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function cleanText(html) {
  return decodeEntities(stripTags(html)).replace(/\s+/g, ' ').trim();
}

function attr(tag, name) {
  const m = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag);
  return m ? decodeEntities(m[1]) : null;
}

const FORUM_LINK = /href="\.?\/?viewforum\.php\?(?:[^"]*?)f=(\d+)[^"]*"/g;

export function absolutize(href, base = 'https://cs.rin.ru/forum/') {
  if (!href) return null;
  let h = decodeEntities(href).trim();
  if (!h || h.startsWith('#') || h.startsWith('javascript:')) return null;
  h = h.replace(/^\.\//, '');
  try {
    return new URL(h, base).toString();
  } catch {
    return null;
  }
}

// Forum index: categories (td.cat) each followed by rows whose title anchor is
// a.forumlink, with subforums living inside p.forumdesc.
export function parseIndex(html) {
  const categories = [];
  const catRe = /<td class="cat"[^>]*>([\s\S]*?)<\/td>/g;
  const catStarts = [];
  let m;
  while ((m = catRe.exec(html))) {
    catStarts.push({ index: m.index, header: m[1] });
  }
  for (let i = 0; i < catStarts.length; i += 1) {
    const start = catStarts[i].index;
    const end = i + 1 < catStarts.length ? catStarts[i + 1].index : html.length;
    const block = html.slice(start, end);
    const name = cleanText(catStarts[i].header).replace(/^[-–]\s*/, '');
    const forums = [];
    const rowRe = /<a class="forumlink"[^>]*href="[^"]*?f=(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a class="forumlink"|<\/table>|<td class="cat")/g;
    let row;
    while ((row = rowRe.exec(block))) {
      const descHtml = row[3] || '';
      // The first forumdesc paragraph is the description; subforums sit in a
      // second one, and their anchors carry class after href.
      const descMatch = /<p class="forumdesc"[^>]*>([\s\S]*?)<\/p>/.exec(descHtml);
      const subforums = [];
      const subRe = /<a\s+[^>]*?href="[^"]*?f=(\d+)[^"]*"[^>]*?class="subforum[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
      let sub;
      while ((sub = subRe.exec(descHtml))) {
        subforums.push({ id: Number(sub[1]), name: cleanText(sub[2]) });
      }
      forums.push({
        id: Number(row[1]),
        name: cleanText(row[2]),
        description: descMatch ? cleanText(descMatch[1]) : '',
        subforums,
      });
    }
    if (forums.length) categories.push({ name, forums });
  }
  return { categories, title: pageTitle(html) };
}

export function pageTitle(html) {
  const t = /<title>([\s\S]*?)<\/title>/i.exec(html);
  return t ? cleanText(t[1]) : '';
}

function stripLabel(raw) {
  // "[Info] Portal 2" → { label: 'Info', title: 'Portal 2' }
  const text = raw.replace(/\s+/g, ' ').trim();
  const m = /^\[([^\]]{1,24})\]\s*(.*)$/.exec(text);
  if (m) return { label: m[1], title: m[2].trim() };
  return { label: '', title: text };
}

// Topic listings appear on viewforum and on search results; the row details
// (replies, views, author, date) always follow the title anchor.
export function parseTopics(html) {
  const topics = [];
  // Attribute order differs between viewforum (title first) and search results
  // (no title at all), so match on the class and pull the attributes out.
  const markRe = /<a\s+([^>]*class="topictitle"[^>]*)>([\s\S]*?)<\/a>/g;
  const marks = [];
  let m;
  while ((m = markRe.exec(html))) {
    const tag = m[1];
    const href = attr(tag, 'href');
    const posted = attr(tag, 'title');
    if (!href) continue;
    marks.push({
      index: m.index,
      end: markRe.lastIndex,
      posted: posted ? decodeEntities(posted).replace(/^Posted:\s*/i, '') : '',
      href,
      raw: m[2],
    });
  }
  for (let i = 0; i < marks.length; i += 1) {
    const cur = marks[i];
    const next = i + 1 < marks.length ? marks[i + 1].index : Math.min(html.length, cur.end + 4000);
    const row = html.slice(cur.end, next);
    const href = absolutize(cur.href);
    if (!href) continue;
    const url = new URL(href);
    const tid = Number(url.searchParams.get('t'));
    if (!tid) continue;
    const fid = Number(url.searchParams.get('f')) || null;
    const { label, title } = stripLabel(cleanText(cur.raw));
    const numbers = [...row.matchAll(/<p class="topicdetails"[^>]*>\s*([\d,]+)\s*<\/p>/g)]
      .map((n) => Number(n[1].replace(/,/g, '')));
    const author = /<p class="topicauthor">[\s\S]*?<a [^>]*>([\s\S]*?)<\/a>/.exec(row);
    const dateMatch = /<p class="topicdetails"[^>]*style="white-space:\s*nowrap;"[^>]*>\s*([^<]+?)\s*<\/p>/.exec(row);
    const iconMatch = /icon_topic_(sticky|announce|moved|latest)/.exec(html.slice(Math.max(0, cur.index - 900), cur.index));
    topics.push({
      id: tid,
      forumId: fid,
      title,
      label,
      url: href.split('&hilit')[0].split('&start=')[0],
      author: author ? cleanText(author[1]) : '',
      replies: numbers[0] ?? null,
      views: numbers[1] ?? null,
      posted: cur.posted,
      lastPostDate: dateMatch ? decodeEntities(dateMatch[1]).trim() : '',
      sticky: iconMatch ? iconMatch[1] === 'sticky' || iconMatch[1] === 'announce' : /^Important$/i.test(label),
    });
  }
  return {
    topics,
    forumName: parseForumHeader(html),
    pagination: parsePagination(html),
  };
}

export function parseForumHeader(html) {
  const m = /<div id="pageheader">[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(html);
  if (!m) return '';
  return cleanText(m[1]);
}

export function parsePagination(html) {
  // The skin renders "Go to page <strong>1</strong>, <a …start=15>2</a>, …",
  // so the active page is the first <strong> inside the header paragraph.
  const header = /<div id="pageheader">([\s\S]*?)<div id="pagecontent">/i.exec(html)
    || /<p class="gensmall">([\s\S]*?)<\/p>/i.exec(html);
  const scope = header ? header[1] : '';
  const active = /<strong>\s*(\d+)\s*<\/strong>/.exec(scope);
  const startLinks = [...scope.matchAll(/start=(\d+)/g)].map((x) => Number(x[1]));
  const labels = [...scope.matchAll(/<a [^>]*start=\d+[^>]*>\s*(\d+)\s*<\/a>/g)].map((x) => Number(x[1]));
  const perPage = startLinks.length ? Math.min(...startLinks.filter((n) => n > 0)) : 0;
  const lastStart = startLinks.length ? Math.max(...startLinks) : 0;
  const totalLabels = labels.length ? Math.max(...labels) : 0;
  const total = Math.max(
    totalLabels,
    perPage > 0 && lastStart > 0 ? Math.round(lastStart / perPage) + 1 : 1,
  );
  return { current: active ? Number(active[1]) : 1, total, perPage: perPage || 15 };
}

// One topic page → posts, each with its links already classified.
const SIGNATURE_CHUNK = /^<div class="postbody">\s*(?:<br\s*\/?>\s*)*_{5,}\s*(?:<br\s*\/?>)?/i;
export function parseTopic(html) {
  const header = /<div id="pageheader">[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(html);
  const rawTitle = header ? cleanText(header[1]) : pageTitle(html);
  const { label, title } = stripLabel(rawTitle);
  const posts = [];
  const starts = [];
  const bodyRe = /<div class="postbody">/g;
  let m;
  while ((m = bodyRe.exec(html))) starts.push(m.index);
  for (let i = 0; i < starts.length; i += 1) {
    const from = starts[i];
    const to = i + 1 < starts.length ? starts[i + 1] : html.length;
    const chunk = html.slice(from, to);
    // rinDark renders a member's signature as a second postbody opening with
    // phpBB's _________________ rule. It is not a post: its links belong to the
    // poster's footer, and an uploader's signature container must never be
    // read as the newest download for the thread.
    if (SIGNATURE_CHUNK.test(chunk)) continue;
    const context = html.slice(Math.max(0, from - 4000), from);
    const postId = [...context.matchAll(/viewtopic\.php\?p=(\d+)#p\d+/g)].pop();
    // rinDark writes the poster as a bare <b class="postauthor">Name</b> with no
    // profile link; the linked forms below are for other skins.
    const author = [...context.matchAll(/<b class="postauthor"[^>]*>([\s\S]*?)<\/b>|<span class="username-coloured"[^>]*>([\s\S]*?)<\/span>|<a[^>]*memberlist\.php\?mode=viewprofile[^>]*>([\s\S]*?)<\/a>/g)]
      .pop();
    const posted = [...context.matchAll(/Posted:<\/b>\s*([^<\/]+)/g)].pop();
    const subject = [...context.matchAll(/Post subject:<\/b>\s*([\s\S]*?)(?:&nbsp;|<)/g)].pop();
    const text = htmlToText(chunk);
    posts.push({
      id: postId ? Number(postId[1]) : null,
      author: author ? cleanText(author[1] ?? author[2] ?? author[3]) : '',
      posted: posted ? decodeEntities(posted[1]).trim() : '',
      subject: subject ? cleanText(subject[1]) : '',
      html: chunk,
      text,
      links: extractLinks(chunk),
    });
  }
  return { title, label, posts, pagination: parsePagination(html) };
}

const HOSTS = [
  { name: 'privatebin', match: /privatebin|rinuploads/i, kind: 'paste' },
  { name: 'filecrypt', match: /(^|\.)filecrypt\.(cc|to)$/i, kind: 'container' },
  { name: '1fichier', match: /(^|\.)1fichier\.com$/i },
  { name: 'mega', match: /(^|\.)mega\.nz$/i },
  { name: 'pixeldrain', match: /(^|\.)pixeldrain\.com$/i },
  { name: 'gofile', match: /(^|\.)gofile\.io$/i },
  { name: 'buzzheavier', match: /buzzheavier\.com$/i },
  { name: 'mediafire', match: /mediafire\.com$/i },
  { name: 'rootz', match: /rootz\.so$/i },
  { name: 'datanodes', match: /datanodes\.to$/i },
  { name: 'mixdrop', match: /mixdrop\./i },
  { name: 'krakenfiles', match: /krakenfiles\.com$/i },
  { name: 'scribd', match: /scribd\./i },
  { name: 'megaup', match: /megaup\.net$/i },
  { name: 'ranoz', match: /ranoz\./i },
  { name: 'vikingfile', match: /vikingfile\./i },
  { name: 'transfer', match: /transfer\.sh$/i },
  { name: 'filemoon', match: /filemoon\./i },
  { name: 'fileditch', match: /fileditch\.com$/i },
  { name: 'steamdb', match: /steamdb\.info$/i },
  { name: 'youtube', match: /youtube(-nocookie)?\.com$|youtu\.be$/i },
];

const FILE_EXT = /\.(zip|rar|7z|iso|bin|part\d+|tar|gz|exe|msi|torrent|txt|nfo|sfv|rev|r\d\d)\b/i;

export function classifyLink(href) {
  const url = absolutize(href);
  if (!url) return null;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  if (/(^|\.)cs\.rin\.ru$/i.test(host)) {
    if (/\/viewtopic\.php$/i.test(path)) {
      return {
        kind: 'topic', service: 'forum', url,
        forumId: Number(parsed.searchParams.get('f')) || null,
        topicId: Number(parsed.searchParams.get('t')) || null,
        postId: Number(parsed.searchParams.get('p')) || null,
      };
    }
    if (/\/viewforum\.php$/i.test(path)) {
      return { kind: 'forum', service: 'forum', url, forumId: Number(parsed.searchParams.get('f')) || null };
    }
    if (/\/download\/file\.php$/i.test(path)) {
      return { kind: 'attachment', service: 'forum', url, attachmentId: parsed.searchParams.get('id') };
    }
    if (/\/search\.php$/i.test(path)) return { kind: 'search', service: 'forum', url };
    return { kind: 'forum-other', service: 'forum', url };
  }

  if (/store\.steampowered\.com$/i.test(host) && /\/app\/(\d+)/.test(path)) {
    return { kind: 'steam', service: 'steam', url, appid: Number(/\/app\/(\d+)/.exec(path)[1]) };
  }

  const hostEntry = HOSTS.find((h) => h.match.test(host));
  if (hostEntry && hostEntry.kind === 'paste') return { kind: 'paste', service: 'privatebin', url };
  if (hostEntry && hostEntry.kind === 'container') return { kind: 'container', service: 'filecrypt', url, host };
  if (hostEntry) {
    return {
      kind: FILE_EXT.test(path) ? 'file' : 'host',
      service: hostEntry.name,
      url,
      host,
    };
  }
  if (FILE_EXT.test(path)) return { kind: 'file', service: host, url, host };
  return { kind: 'web', service: host, url, host };
}

export function extractLinks(html) {
  const out = [];
  const seen = new Set();
  const anchorRe = /<a\s+([^>]*?)href="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = anchorRe.exec(html))) {
    const info = classifyLink(m[2]);
    if (!info) continue;
    const text = cleanText(m[4]);
    const key = `${info.url}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const hidden = /link_unsafe/.test(m[1] + m[3]);
    out.push({ ...info, text, hidden });
  }
  // Bare URLs pasted as text (common in newer release posts).
  const bareRe = /(?:^|[\s(>])((?:https?:\/\/)[^\s<>"')]+)/g;
  const textOnly = html.replace(/<a[\s\S]*?<\/a>/g, ' ');
  let b;
  while ((b = bareRe.exec(textOnly))) {
    const info = classifyLink(b[1]);
    if (!info) continue;
    if (seen.has(`${info.url}|`)) continue;
    seen.add(`${info.url}|`);
    out.push({ ...info, text: '', hidden: false });
  }
  return out;
}

export function parseSearchResults(html) {
  const { topics } = parseTopics(html);
  const summary = /Found\s+([\d,]+)\s+result/i.exec(html) || /Search found\s+([\d,]+)/i.exec(html);
  return {
    topics,
    total: summary ? Number(summary[1].replace(/,/g, '')) : topics.length,
    pagination: parsePagination(html),
  };
}
