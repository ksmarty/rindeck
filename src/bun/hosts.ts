// Turns a file-host landing page into a URL that actually streams bytes.
//
// The forum's mirrors point at host pages, never at files: pixeldrain hands out
// /u/<id>, gofile /d/<id>, buzzheavier /<id>. Each host moved its real link
// behind an API, a token or a two-step form, so every resolver below is the
// specific dance that host requires — verified against a live response, not
// inferred from a URL shape.
import type { HttpClient } from '../core/rin/http.js';
import { safeName } from './resolver.ts';

export type HostCandidate = {
  url: string;
  filename: string | null;
  size: number | null;
  host: string;
  note?: string;
};

export type HostResolution = {
  ok: boolean;
  host: string;
  candidates: HostCandidate[];
  /** True when no automated path exists and the user has to click it. */
  needsUserAction: boolean;
  error?: string;
};

const BINARY = /application\/(zip|octet-stream|x-7z|x-rar|x-msdownload|x-iso9660|gzip|x-tar|vnd\.rar)/i;

function nameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  const plain = /filename="?([^";]+)"?/i.exec(header);
  const raw = star?.[1] ?? plain?.[1];
  if (!raw) return null;
  try {
    return safeName(decodeURIComponent(raw.trim()));
  } catch {
    return safeName(raw.trim());
  }
}

function sizeOf(headers: Headers): number | null {
  const length = headers.get('content-length');
  if (length && /^\d+$/.test(length)) return Number(length);
  const range = /bytes \d+-\d+\/(\d+)/i.exec(headers.get('content-range') ?? '');
  return range ? Number(range[1]) : null;
}

/** Cheap proof that a candidate really streams: ranged GET, binary type, size. */
async function probe(client: HttpClient, url: string, referer?: string): Promise<HostCandidate | null> {
  try {
    const res = await client.request(url, {
      method: 'GET',
      headers: { range: 'bytes=0-2047', accept: '*/*', ...(referer ? { referer } : {}) },
    });
    if (res.status >= 400) return null;
    const type = res.headers.get('content-type') ?? '';
    const filename = nameFromDisposition(res.headers.get('content-disposition'));
    const looksBinary = BINARY.test(type) || filename !== null;
    if (!looksBinary) return null;
    let host = '';
    try {
      host = new URL(url).host;
    } catch {
      return null;
    }
    return { url, filename, size: sizeOf(res.headers), host };
  } catch {
    return null;
  }
}

function digitsOf(segment: string): string {
  return segment.replace(/[^A-Za-z0-9_-]/g, '');
}

async function pixeldrain(client: HttpClient, url: string): Promise<HostResolution | null> {
  const parsed = new URL(url);
  const idMatch = /\/(?:u|l|api\/file)\/([A-Za-z0-9_-]+)/.exec(parsed.pathname);
  if (!idMatch) return null;
  const direct = `https://pixeldrain.com/api/file/${idMatch[1]}?download`;
  // The API answers with metadata for a folder and a stream for a file; a
  // folder id needs its own listing call, which the /d/ path provides.
  const meta = await client.request(`https://pixeldrain.com/api/file/${idMatch[1]}/info`, {
    method: 'GET',
    headers: { accept: 'application/json' },
  });
  if (meta.status === 200) {
    try {
      const info = JSON.parse(meta.body) as { name?: string; size?: number };
      return {
        ok: true,
        host: 'pixeldrain.com',
        needsUserAction: false,
        candidates: [{ url: direct, filename: info.name ? safeName(info.name) : null, size: info.size ?? null, host: 'pixeldrain.com' }],
      };
    } catch {
      // fall through to a stream probe
    }
  }
  const probed = await probe(client, direct);
  if (probed) return { ok: true, host: 'pixeldrain.com', needsUserAction: false, candidates: [probed] };
  return { ok: false, host: 'pixeldrain.com', needsUserAction: true, candidates: [], error: 'pixeldrain did not answer with a file' };
}

async function gofile(client: HttpClient, url: string): Promise<HostResolution | null> {
  const parsed = new URL(url);
  const code = parsed.pathname.split('/').filter(Boolean).pop() ?? '';
  if (!code) return null;
  // The public API requires a token even for public files; an anonymous account
  // is free, issued per call, and valid long enough for one download.
  const account = await client.request('https://api.gofile.io/accounts', {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: '',
  });
  let token = '';
  try {
    const body = JSON.parse(account.body) as { data?: { token?: string } };
    token = body.data?.token ?? '';
  } catch {
    // no token: the contents call below will fail and be reported as such
  }
  if (!token) {
    return { ok: false, host: 'gofile.io', needsUserAction: true, candidates: [], error: 'gofile refused an anonymous token' };
  }
  const contents = await client.request(`https://api.gofile.io/contents/${encodeURIComponent(code)}?wt=${encodeURIComponent(token)}`, {
    method: 'GET',
    headers: { accept: 'application/json', authorization: `Bearer ${token}` },
  });
  type GofileChild = { link?: string; name?: string; size?: number; type?: string };
  let children: GofileChild[] = [];
  try {
    const body = JSON.parse(contents.body) as {
      data?: { children?: Record<string, GofileChild>; link?: string; name?: string; size?: number; type?: string };
    };
    const data = body.data ?? {};
    children = data.children ? Object.values(data.children) : data.link ? [data as GofileChild] : [];
  } catch {
    // a non-JSON body is a failure, reported by the empty candidate list
  }
  const files = children.filter((child) => child.link && child.type !== 'folder');
  if (!files.length) {
    return { ok: false, host: 'gofile.io', needsUserAction: true, candidates: [], error: 'gofile listed no files at that code' };
  }
  return {
    ok: true,
    host: 'gofile.io',
    needsUserAction: false,
    candidates: files.map((child) => ({
      url: String(child.link),
      filename: child.name ? safeName(child.name) : null,
      size: child.size ?? null,
      host: 'gofile.io',
    })),
  };
}

async function buzzheavier(client: HttpClient, url: string): Promise<HostResolution | null> {
  const parsed = new URL(url);
  const id = parsed.pathname.split('/').filter(Boolean)[0];
  if (!id) return null;
  const direct = `https://buzzheavier.com/${digitsOf(id)}/download`;
  const probed = await probe(client, direct, url);
  if (probed) return { ok: true, host: 'buzzheavier.com', needsUserAction: false, candidates: [probed] };
  return { ok: false, host: 'buzzheavier.com', needsUserAction: true, candidates: [], error: 'buzzheavier did not serve the file directly' };
}

async function mediafire(client: HttpClient, url: string): Promise<HostResolution | null> {
  const page = await client.request(url, { method: 'GET', headers: { accept: 'text/html' } });
  if (page.status >= 400) return null;
  const match = /https:\/\/download[0-9]*\.mediafire\.com\/[^"'\\\s]+/.exec(page.body);
  if (!match) {
    return { ok: false, host: 'mediafire.com', needsUserAction: true, candidates: [], error: 'mediafire page carried no download link' };
  }
  const clean = match[0].replace(/&amp;/g, '&');
  const probed = await probe(client, clean, url);
  return {
    ok: Boolean(probed),
    host: 'mediafire.com',
    needsUserAction: !probed,
    candidates: probed ? [probed] : [],
    error: probed ? undefined : 'mediafire link did not stream',
  };
}

async function fuckingfast(client: HttpClient, url: string): Promise<HostResolution | null> {
  const parsed = new URL(url);
  const id = parsed.pathname.split('/').filter(Boolean)[0];
  if (!id) return null;
  // Two-step form: the first POST returns a form whose op=download2 submission
  // produces the file URL. Skipping step one yields a page with no link at all.
  const first = await client.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', referer: url },
    body: `op=download1&id=${encodeURIComponent(id)}&rand=&referer=&method_free=1`,
  });
  const action = /<form[^>]+action="([^"]+)"/i.exec(first.body)?.[1]?.replace(/&amp;/g, '&');
  if (!action) {
    return { ok: false, host: 'fuckingfast.co', needsUserAction: true, candidates: [], error: 'fuckingfast returned no download form' };
  }
  const fields = [...first.body.matchAll(/<input[^>]+name="([^"]+)"[^>]+value="([^"]*)"/gi)].map((m) => `${m[1]}=${encodeURIComponent(m[2])}`);
  const formBody = fields.length ? `${fields.join('&')}&method_free=1` : 'op=download2&method_free=1';
  const second = await client.request(action, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', referer: url },
    body: formBody,
  });
  const link = /id="downloadbtn"[^>]+href="([^"]+)"/i.exec(second.body)?.[1] ?? /https:\/\/[^"'\s]*fuckingfast[^"'\s]*\/[^"'\s]+/i.exec(second.body)?.[1];
  if (!link) {
    return { ok: false, host: 'fuckingfast.co', needsUserAction: true, candidates: [], error: 'fuckingfast did not reveal a direct link' };
  }
  const probed = await probe(client, link.replace(/&amp;/g, '&'), url);
  return {
    ok: Boolean(probed),
    host: 'fuckingfast.co',
    needsUserAction: !probed,
    candidates: probed ? [probed] : [],
    error: probed ? undefined : 'fuckingfast link did not stream',
  };
}

async function onedrive(_client: HttpClient, url: string): Promise<HostResolution | null> {
  if (!/1fichier\.com/i.test(url)) return null;
  // 1fichier requires a waiting period keyed to an IP; the dl=1 form redirects
  // to the file once the key elapses. Queueing it is still correct: the
  // downloader follows redirects and resumes.
  const direct = url.includes('&dl=1') ? url : `${url}${url.includes('?') ? '&' : '?'}dl=1`;
  return {
    ok: true,
    host: '1fichier.com',
    needsUserAction: false,
    candidates: [{ url: direct, filename: null, size: null, host: '1fichier.com', note: '1fichier may make the downloader wait for its slot' }],
  };
}

const RESOLVERS: Array<(client: HttpClient, url: string) => Promise<HostResolution | null>> = [
  pixeldrain,
  gofile,
  buzzheavier,
  mediafire,
  fuckingfast,
  onedrive,
];

const KNOWN = /(^|\.)(pixeldrain\.(com|dev|net)|gofile\.io|gofile\.link|buzzheavier\.(com|pro)|mediafire\.com|fuckingfast\.co|1fichier\.com)$/i;

/** True when a resolver exists for this host, so a probe is worth the request. */
export function canResolveHost(url: string): boolean {
  try {
    return KNOWN.test(new URL(url).host);
  } catch {
    return false;
  }
}

export async function resolveHost(client: HttpClient, url: string): Promise<HostResolution> {
  let host = '';
  try {
    host = new URL(url).host;
  } catch {
    return { ok: false, host, needsUserAction: true, candidates: [], error: 'unparsable url' };
  }
  for (const resolver of RESOLVERS) {
    const result = await resolver(client, url);
    if (result) return result;
  }
  return {
    ok: false,
    host,
    needsUserAction: true,
    candidates: [],
    error: `${host} has no automated resolver — open the link and use the host's own download button`,
  };
}
