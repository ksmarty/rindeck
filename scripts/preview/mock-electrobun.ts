// Browser stand-in for the electrobun RPC modules, used only by the static
// preview build. It answers the same request names the Bun side does, with
// fixture data, so the TV layout can be inspected without a desktop shell.
import type { AgentEvent, DownloadItem, Settings, Topic, TopicPage } from '../../src/shared/types';

type Handler = (params: unknown) => unknown;

const listeners = new Map<string, Set<(payload: unknown) => void>>();

// Screenshots are captured within a few hundred milliseconds of load, so the
// mocked agent run is paced by ?agentpace=<ms> to make its later lines land in
// the shot instead of after it.
const pace = Number(new URLSearchParams(location.search).get('agentpace') ?? 650);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, Math.min(ms, pace)));

const BOOT_SETTINGS: Settings = {
  installDir: 'C:\\Games\\RinDeck',
  libraryDirs: ['D:\\SteamLibrary'],
  agent: {
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    apiKey: 'oc_sk_preview',
    model: 'subq-savant-1.4-free',
    temperature: 0.2,
    maxSteps: 14,
  },
  forum: { username: 'ksmarty', password: 'preview' },
  art: { steamGridDbKey: '' },
  ui: { fullscreen: true, cardsPerRow: 6, reduceMotion: false, theme: 'rin' },
  steam: { addShortcut: true, shortcutName: 'RinDeck' },
  lastForumId: 29,
};

const TITLES: Array<[number, string, string[]]> = [
  [620, 'Portal 2', ['Valve', 'Puzzle']],
  [1174180, 'Red Dead Redemption 2', ['Rockstar', 'Action']],
  [292030, 'The Witcher 3: Wild Hunt', ['CD PROJEKT RED', 'RPG']],
  [105600, 'Terraria', ['Re-Logic', 'Sandbox']],
  [220, 'Half-Life 2', ['Valve', 'Shooter']],
  [570, 'Dota 2', ['Valve', 'MOBA']],
  [1091500, 'Cyberpunk 2077', ['CD PROJEKT RED', 'RPG']],
  [1245620, 'ELDEN RING', ['FromSoftware', 'Action RPG']],
  [413150, 'Stardew Valley', ['ConcernedApe', 'Simulation']],
  [367520, 'Hollow Knight', ['Team Cherry', 'Metroidvania']],
  [289070, 'Sid Meier’s Civilization VI', ['Firaxis', 'Strategy']],
  [255710, 'Cities: Skylines', ['Colossal Order', 'City builder']],
];

const topics: Array<Topic & { _meta: string }> = TITLES.map(([appid, name, [dev, genre]], index) => ({
  id: 90000 + index,
  forumId: 29,
  title: name,
  label: index === 0 ? 'Info' : '',
  url: `https://cs.rin.ru/forum/viewtopic.php?f=29&t=${90000 + index}`,
  author: index % 3 === 0 ? 'RessourectoR' : 'Taremi_M',
  replies: 120 + index * 37,
  views: 41000 + index * 1200,
  posted: `${10 + index} Dec 2026, 1${index % 9}:0${index % 6}`,
  lastPostDate: `${10 + index} Dec 2026, 1${index % 9}:0${index % 6}`,
  sticky: index === 0,
  art: {
    appid,
    name,
    cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_600x900_2x.jpg`,
    wide: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`,
    hero: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_hero.jpg`,
    logo: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/logo.png`,
    score: 70 + index,
  },
  _meta: `${dev} · ${genre}`,
}));

const page = (forumId: number, start: number): TopicPage => ({
  topics: topics.slice(start, start + 12),
  forumName: 'Releases',
  forumId,
  start,
  total: topics.length,
  perPage: 12,
  pagination: { current: Math.floor(start / 12) + 1, total: 1 },
});

const downloads: DownloadItem[] = [
  {
    id: 'd1',
    url: 'https://example.invalid/Portal.2.part01.rar',
    filename: 'Portal.2.part01.rar',
    title: 'Portal 2',
    dir: 'C:\\Games\\RinDeck\\Portal 2',
    status: 'downloading',
    received: 734_003_200,
    total: 1_073_741_824,
    speed: 8_400_000,
    etaSeconds: 40,
    error: null,
    createdAt: new Date(Date.now() - 90_000).toISOString(),
    finishedAt: null,
  },
  {
    id: 'd2',
    url: 'https://example.invalid/Hollow.Knight.zip',
    filename: 'Hollow.Knight.zip',
    title: 'Hollow Knight',
    dir: 'C:\\Games\\RinDeck\\Hollow Knight',
    status: 'queued',
    received: 0,
    total: 6_442_450_944,
    speed: 0,
    etaSeconds: null,
    error: null,
    createdAt: new Date(Date.now() - 40_000).toISOString(),
    finishedAt: null,
  },
];

// A full wall, because a three-card library says nothing about how the grid
// behaves on a television.
const installed = [
  { name: 'Elden Ring', appid: 1245620, sizeBytes: 59_948_843_008, modified: '2026-12-12T20:41:00.000Z' },
  { name: 'Cyberpunk 2077', appid: 1091500, sizeBytes: 71_094_861_568, modified: '2026-12-12T18:12:00.000Z' },
  { name: 'Hades', appid: 1145360, sizeBytes: 15_728_640_000, modified: '2026-12-11T22:05:00.000Z' },
  { name: 'Portal 2', appid: 620, sizeBytes: 12_884_901_888, modified: '2026-12-11T18:04:00.000Z' },
  { name: 'The Witcher 3: Wild Hunt', appid: 292030, sizeBytes: 50_000_000_000, modified: '2026-12-10T19:30:00.000Z' },
  { name: 'Hollow Knight', appid: 367520, sizeBytes: 6_442_450_944, modified: '2026-12-09T21:31:00.000Z' },
  { name: 'Stardew Valley', appid: 413150, sizeBytes: 1_073_741_824, modified: '2026-12-08T20:15:00.000Z' },
  { name: 'Celeste', appid: 504230, sizeBytes: 1_288_490_188, modified: '2026-12-06T17:48:00.000Z' },
  { name: 'Terraria', appid: 105600, sizeBytes: 421_527_552, modified: '2026-12-02T09:12:00.000Z' },
].map((game) => ({
  name: game.name,
  path: `C:\\Games\\RinDeck\\${game.name}\\game.exe`,
  folder: game.name,
  executable: 'game.exe',
  sizeBytes: game.sizeBytes,
  modified: game.modified,
}));

const libraryArt: Record<string, unknown> = Object.fromEntries(
  [
    ['Elden Ring', 1245620],
    ['Cyberpunk 2077', 1091500],
    ['Hades', 1145360],
    ['Portal 2', 620],
    ['The Witcher 3: Wild Hunt', 292030],
    ['Hollow Knight', 367520],
    ['Stardew Valley', 413150],
    ['Celeste', 504230],
    ['Terraria', 105600],
  ].map(([title, appid]) => [
    title,
    {
      appid: Number(appid),
      name: title,
      cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_600x900_2x.jpg`,
      wide: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`,
      hero: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_hero.jpg`,
      logo: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/logo.png`,
    },
  ]),
);

const handlers: Record<string, Handler> = {
  'settings.get': () => BOOT_SETTINGS,
  'settings.save': (params) => ({ ...BOOT_SETTINGS, ...(params as Partial<Settings>) }),
  'forum.status': () => ({ ready: true, username: 'ksmarty' }),
  'forum.forums': () => ({
    categories: [
      {
        id: 27,
        name: 'English Forums',
        forums: [
          {
            id: 10,
            name: 'Main Forum',
            description: 'Discussions and support.',
            topics: 128_402,
            posts: 4_902_113,
            subforums: [
              { id: 29, name: 'Releases', topics: 64_676, posts: 2_403_624 },
              { id: 32, name: 'Standalones', topics: 8_411, posts: 212_005 },
              { id: 38, name: 'Other Gaming Platforms', topics: 3_190, posts: 74_882 },
            ],
          },
          { id: 14, name: 'Off Topic', topics: 21_004, posts: 902_441 },
          { id: 20, name: 'Developer Forum', topics: 2_884, posts: 61_119 },
          { id: 22, name: 'Steam Content Sharing', topics: 41_772, posts: 1_884_020 },
        ],
      },
    ],
  }),
  'forum.login': () => ({ ok: true, username: 'ksmarty' }),
  'forum.topics': (params) => page((params as { forumId: number }).forumId, (params as { start?: number }).start ?? 0),
  'forum.search': (params) => ({
    topics: topics.slice(0, 8),
    forumName: 'Search',
    forumId: null,
    start: 0,
    total: 171,
    perPage: 15,
    pagination: { current: 1, total: 12 },
    query: (params as { query: string }).query,
  }),
  'forum.topic': () => ({ ...topics[0], posts: [
      {
        id: 1,
        author: 'RessourectoR',
        posted: 'Wednesday, 13 Apr 2011, 19:52',
        subject: 'Portal 2',
        text: 'Portal 2\n\nDetails\nStore Page: http://store.steampowered.com/app/620\nGenre(s): Action, Adventure\nDeveloper: Valve\n\nSteam files at Steam Content Sharing: ( CLICK HERE )\n\nThe game itself is not included in this thread.',
        links: [
          { url: 'https://cs.rin.ru/forum/viewforum.php?f=22', label: 'Steam Content Sharing', kind: 'forum' },
          { url: 'http://store.steampowered.com/app/620', label: 'Store Page', kind: 'steam' },
        ],
      },
      {
        id: 2,
        author: 'Taremi_M',
        posted: 'Monday, 07 Dec 2026, 05:17',
        subject: 'Mirror 1',
        text: 'Mirror 1 → privatebin link | Portal 2 (build 8551890) | 07.12.2026 ⚠ Unsafe filehosts (Multiple Hosts) pw: cs.rin.ru',
        links: [
          {
            url: 'https://privatebin.rinuploads.org/?d0e5f1a2b3c4d5e6#key',
            label: 'privatebin link',
            kind: 'paste',
            service: 'privatebin',
          },
        ],
      },
    ],
    pagination: { current: 1, total: 161 },
    perPage: 15,
    total: 161,
    start: 0,
  }),

  'steam.art': (params) => {
    const out: Record<string, unknown> = {};
    (params as { titles: string[] }).titles.forEach((title, index) => {
      out[title] = libraryArt[title] ?? topics[index % topics.length]?.art ?? null;
    });
    return out;
  },
  'steam.status': () => ({
    installed: true,
    root: 'C:\\Program Files (x86)\\Steam',
    account: '86421137',
    shortcutsFile: 'C:\\Program Files (x86)\\Steam\\userdata\\86421137\\config\\shortcuts.vdf',
    shortcutCount: 3,
  }),
  'steam.add': () => ({ ok: true, appid: 2_539_863_897 }),
  'steam.override': () => ({ ok: true }),
  'downloads.list': () => downloads,
  'downloads.action': () => ({ ok: true }),
  'downloads.add': () => ({ ok: true, id: `d-${Date.now()}` }),
  'downloads.openFolder': () => ({ ok: true }),
  'library.list': () => ({ games: installed }),
  'library.launch': () => ({ ok: true }),
  'agent.models': () => ({ ok: true, models: [{ id: 'subq-savant-1.4-free', name: 'SubQ Savant 1.4 Free' }] }),
  'agent.cancel': () => ({ ok: true }),
  'system.pickFolder': () => ({ path: 'C:\\Games\\RinDeck' }),
  'system.openExternal': () => ({ ok: true }),
  'system.fullscreen': () => ({ ok: true }),
  'system.info': () => ({ platform: 'preview', version: '0.1.0', appData: 'C:\\Users\\you\\AppData\\Roaming\\RinDeck', canBuild: false }),
  'system.quit': () => ({ ok: true }),
  'ui.ready': () => ({ ok: true }),
  'agent.run': async () => {
    const emit = (event: AgentEvent): void => {
      for (const fn of listeners.get('agent.event') ?? []) fn(event);
    };
    const steps: AgentEvent[] = [
      { type: 'answer', text: 'Looking for Portal 2 in Releases.' },
      { type: 'tool', name: 'search_games', args: { query: 'portal 2' } },
      { type: 'toolResult', name: 'search_games', text: '3 results: Portal 2, Portal, Portal Stories: Mel' },
      { type: 'tool', name: 'open_thread', args: { topicId: 59237 } },
      { type: 'toolResult', name: 'open_thread', text: '12 pastes, 9 steam links' },
      { type: 'tool', name: 'resolve_source', args: { pasteUrl: 'https://privatebin.rinuploads.org/?d0e5f1a2' } },
      { type: 'toolResult', name: 'resolve_source', text: '3 file hosts found' },
      { type: 'tool', name: 'start_download', args: { url: 'https://example.invalid/Portal.2.part01.rar' } },
    ];
    for (const event of steps) {
      emit(event);
      await sleep(650);
    }
    emit({ type: 'done', text: 'Queued Portal 2 for download.' });
    return { ok: true, summary: 'Queued Portal 2 for download.', downloads: [], notes: ['paste resolved in-app'] };
  },
};

export type PreviewRpc = {
  request: Record<string, (params: unknown) => Promise<unknown>>;
  send: Record<string, (payload: unknown) => void>;
  addMessageListener: (key: string, fn: (payload: unknown) => void) => void;
};

type PreviewHandlers = {
  maxRequestTime?: number;
  handlers?: {
    requests?: Record<string, (params: unknown) => unknown>;
    messages?: Record<string, (payload: never) => void>;
  };
};

function requestProxy(): Record<string, (params: unknown) => Promise<unknown>> {
  return new Proxy({} as Record<string, (params: unknown) => Promise<unknown>>, {
    get: (_target, name: string) => async (params: unknown) => {
      const handler = handlers[name];
      if (!handler) throw new Error(`preview: no handler for ${name}`);
      await sleep(90);
      return handler(params);
    },
  });
}

export function defineElectrobunRPC<Schema = unknown, Side extends string = string>(
  _side: Side,
  config: PreviewHandlers,
): PreviewRpc & { __schema?: Schema } {
  const messages = (config.handlers?.messages ?? {}) as Record<string, (payload: never) => void>;
  for (const key of Object.keys(messages)) listeners.set(key, new Set());
  return {
    request: requestProxy(),
    send: new Proxy({} as Record<string, (payload: unknown) => void>, {
      get: (_target, key: string) => (payload: unknown) => {
        (messages[key] as ((value: unknown) => void) | undefined)?.(payload);
      },
    }),
    addMessageListener: (key: string, fn: (payload: unknown) => void): void => {
      const set = listeners.get(key) ?? new Set();
      set.add(fn);
      listeners.set(key, set);
    },
  };
}

export class Electroview {
  readonly rpc: unknown;

  constructor(options: { rpc?: unknown }) {
    this.rpc = options.rpc;
  }
}
