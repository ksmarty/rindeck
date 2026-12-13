// src/mainview/ui/focus.ts
function setScroller(node) {
  scroller = node;
}
function focusables(root = document) {
  return [...root.querySelectorAll(FOCUSABLE)].filter(isVisible);
}
function isVisible(node) {
  if (node.hasAttribute("hidden"))
    return false;
  const rect = node.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2)
    return false;
  const style = getComputedStyle(node);
  return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0.05;
}
function focusNode(node, options = {}) {
  if (!node)
    return;
  if (current && current !== node)
    current.removeAttribute("data-focused");
  current = node;
  node.setAttribute("data-focused", "true");
  if (options.scroll !== false)
    scrollIntoView(node);
}
function focusFirst(root = document) {
  if (current && current.isConnected && isVisible(current)) {
    focusNode(current);
    return;
  }
  const [first] = focusables(root);
  if (first)
    focusNode(first);
}
function focusSelector(selector) {
  const node = document.querySelector(selector);
  if (node)
    focusNode(node);
}
function scrollIntoView(node) {
  const scrollerRect = scroller?.getBoundingClientRect();
  const rect = node.getBoundingClientRect();
  if (!scrollerRect) {
    node.scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
  const parent = node.closest("[data-scroll-x]");
  if (parent) {
    const prev = parent.getBoundingClientRect();
    const left = rect.left - prev.left;
    if (left < 0)
      parent.scrollLeft += left - 24;
    else if (left + rect.width > prev.width)
      parent.scrollLeft += left + rect.width - prev.width + 24;
  }
  const top = rect.top - scrollerRect.top;
  const bottom = rect.bottom - scrollerRect.top;
  if (top < 96)
    scroller.scrollTop += top - 96;
  else if (bottom > scrollerRect.height - 24)
    scroller.scrollTop += bottom - scrollerRect.height + 24;
}
function move(dir) {
  const all = focusables();
  if (!all.length)
    return false;
  if (!current || !current.isConnected) {
    focusNode(all[0], { scroll: false });
    return true;
  }
  const from = current.getBoundingClientRect();
  const cx = from.left + from.width / 2;
  const cy = from.top + from.height / 2;
  let best = null;
  let bestScore = Infinity;
  for (const node of all) {
    if (node === current)
      continue;
    const rect = node.getBoundingClientRect();
    const nx = rect.left + rect.width / 2;
    const ny = rect.top + rect.height / 2;
    const dx = nx - cx;
    const dy = ny - cy;
    let primary;
    let secondary;
    if (dir === "left") {
      if (dx > -4)
        continue;
      primary = -dx;
      secondary = Math.max(0, Math.abs(dy) - (from.height + rect.height) / 2);
    } else if (dir === "right") {
      if (dx < 4)
        continue;
      primary = dx;
      secondary = Math.max(0, Math.abs(dy) - (from.height + rect.height) / 2);
    } else if (dir === "up") {
      if (dy > -4)
        continue;
      primary = -dy;
      secondary = Math.max(0, Math.abs(dx) - (from.width + rect.width) / 2);
    } else {
      if (dy < 4)
        continue;
      primary = dy;
      secondary = Math.max(0, Math.abs(dx) - (from.width + rect.width) / 2);
    }
    const score = primary + secondary * 2.6;
    if (score < bestScore) {
      bestScore = score;
      best = node;
    }
  }
  if (!best)
    return false;
  focusNode(best);
  return true;
}
function ensureFocus() {
  if (!current || !current.isConnected || !isVisible(current)) {
    const [first] = focusables();
    if (first)
      focusNode(first, { scroll: false });
    else
      current = null;
  }
}
var FOCUSABLE = '[data-focus]:not([data-focus="off"]):not([disabled])', current = null, scroller = null;

// scripts/preview/mock-electrobun.ts
var listeners = new Map;
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var BOOT_SETTINGS = {
  installDir: "C:\\Games\\RinDeck",
  libraryDirs: ["D:\\SteamLibrary"],
  agent: {
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    apiKey: "oc_sk_preview",
    model: "subq-savant-1.4-free",
    temperature: 0.2,
    maxSteps: 14
  },
  forum: { username: "ksmarty", password: "preview" },
  ui: { fullscreen: true, cardsPerRow: 6, reduceMotion: false, theme: "rin" },
  steam: { addShortcut: true, shortcutName: "RinDeck" },
  lastForumId: 29
};
var TITLES = [
  [620, "Portal 2", ["Valve", "Puzzle"]],
  [1174180, "Red Dead Redemption 2", ["Rockstar", "Action"]],
  [292030, "The Witcher 3: Wild Hunt", ["CD PROJEKT RED", "RPG"]],
  [105600, "Terraria", ["Re-Logic", "Sandbox"]],
  [220, "Half-Life 2", ["Valve", "Shooter"]],
  [570, "Dota 2", ["Valve", "MOBA"]],
  [1091500, "Cyberpunk 2077", ["CD PROJEKT RED", "RPG"]],
  [1245620, "ELDEN RING", ["FromSoftware", "Action RPG"]],
  [413150, "Stardew Valley", ["ConcernedApe", "Simulation"]],
  [367520, "Hollow Knight", ["Team Cherry", "Metroidvania"]],
  [289070, "Sid Meier’s Civilization VI", ["Firaxis", "Strategy"]],
  [255710, "Cities: Skylines", ["Colossal Order", "City builder"]]
];
var topics = TITLES.map(([appid, name, [dev, genre]], index) => ({
  id: 90000 + index,
  forumId: 29,
  title: name,
  label: index === 0 ? "Info" : "",
  url: `https://cs.rin.ru/forum/viewtopic.php?f=29&t=${90000 + index}`,
  author: index % 3 === 0 ? "RessourectoR" : "Taremi_M",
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
    score: 70 + index
  },
  _meta: `${dev} · ${genre}`
}));
var page = (forumId, start) => ({
  topics: topics.slice(start, start + 12),
  forumName: "Releases",
  forumId,
  start,
  total: topics.length,
  perPage: 12,
  pagination: { current: Math.floor(start / 12) + 1, total: 1 }
});
var downloads = [
  {
    id: "d1",
    url: "https://example.invalid/Portal.2.part01.rar",
    filename: "Portal.2.part01.rar",
    title: "Portal 2",
    dir: "C:\\Games\\RinDeck\\Portal 2",
    status: "downloading",
    received: 734003200,
    total: 1073741824,
    speed: 8400000,
    etaSeconds: 40,
    error: null,
    createdAt: new Date(Date.now() - 90000).toISOString(),
    finishedAt: null
  },
  {
    id: "d2",
    url: "https://example.invalid/Hollow.Knight.zip",
    filename: "Hollow.Knight.zip",
    title: "Hollow Knight",
    dir: "C:\\Games\\RinDeck\\Hollow Knight",
    status: "queued",
    received: 0,
    total: 6442450944,
    speed: 0,
    etaSeconds: null,
    error: null,
    createdAt: new Date(Date.now() - 40000).toISOString(),
    finishedAt: null
  }
];
var handlers = {
  "settings.get": () => BOOT_SETTINGS,
  "settings.save": (params) => ({ ...BOOT_SETTINGS, ...params }),
  "forum.status": () => ({ ready: true, username: "ksmarty" }),
  "forum.forums": () => ({
    categories: [
      {
        id: 27,
        name: "English Forums",
        forums: [
          {
            id: 10,
            name: "Main Forum",
            description: "Discussions and support.",
            topics: 128402,
            posts: 4902113,
            subforums: [
              { id: 29, name: "Releases", topics: 64676, posts: 2403624 },
              { id: 32, name: "Standalones", topics: 8411, posts: 212005 },
              { id: 38, name: "Other Gaming Platforms", topics: 3190, posts: 74882 }
            ]
          },
          { id: 14, name: "Off Topic", topics: 21004, posts: 902441 },
          { id: 20, name: "Developer Forum", topics: 2884, posts: 61119 },
          { id: 22, name: "Steam Content Sharing", topics: 41772, posts: 1884020 }
        ]
      }
    ]
  }),
  "forum.login": () => ({ ok: true, username: "ksmarty" }),
  "forum.topics": (params) => page(params.forumId, params.start ?? 0),
  "forum.search": (params) => ({
    topics: topics.slice(0, 8),
    forumName: "Search",
    forumId: null,
    start: 0,
    total: 171,
    perPage: 15,
    pagination: { current: 1, total: 12 },
    query: params.query
  }),
  "forum.topic": () => ({
    ...topics[0],
    posts: [
      {
        id: 1,
        author: "RessourectoR",
        posted: "Wednesday, 13 Apr 2011, 19:52",
        subject: "Portal 2",
        text: `Portal 2

Details
Store Page: http://store.steampowered.com/app/620
Genre(s): Action, Adventure
Developer: Valve

Steam files at Steam Content Sharing: ( CLICK HERE )

The game itself is not included in this thread.`,
        links: [
          { url: "https://cs.rin.ru/forum/viewforum.php?f=22", label: "Steam Content Sharing", kind: "forum" },
          { url: "http://store.steampowered.com/app/620", label: "Store Page", kind: "steam" }
        ]
      },
      {
        id: 2,
        author: "Taremi_M",
        posted: "Monday, 07 Dec 2026, 05:17",
        subject: "Mirror 1",
        text: "Mirror 1 → privatebin link | Portal 2 (build 8551890) | 07.12.2026 ⚠ Unsafe filehosts (Multiple Hosts) pw: cs.rin.ru",
        links: [
          {
            url: "https://privatebin.rinuploads.org/?d0e5f1a2b3c4d5e6#key",
            label: "privatebin link",
            kind: "paste",
            service: "privatebin"
          }
        ]
      }
    ],
    pagination: { current: 1, total: 161 },
    perPage: 15,
    total: 161,
    start: 0
  }),
  "steam.art": (params) => {
    const out = {};
    params.titles.forEach((title, index) => {
      out[title] = topics[index % topics.length]?.art ?? null;
    });
    return out;
  },
  "downloads.list": () => downloads,
  "downloads.action": () => ({ ok: true }),
  "downloads.add": () => ({ ok: true, id: `d-${Date.now()}` }),
  "downloads.openFolder": () => ({ ok: true }),
  "library.list": () => ({
    games: [
      { name: "Portal 2", path: "C:\\Games\\RinDeck\\Portal 2\\portal2.exe", folder: "Portal 2", executable: "portal2.exe", sizeBytes: 12884901888, modified: "2026-12-11T18:04:00.000Z" },
      { name: "Hollow Knight", path: "C:\\Games\\RinDeck\\Hollow Knight\\hollow_knight.exe", folder: "Hollow Knight", executable: "hollow_knight.exe", sizeBytes: 6442450944, modified: "2026-12-09T21:31:00.000Z" },
      { name: "Terraria", path: "C:\\Games\\RinDeck\\Terraria\\Terraria.exe", folder: "Terraria", executable: "Terraria.exe", sizeBytes: 421527552, modified: "2026-12-02T09:12:00.000Z" }
    ]
  }),
  "library.launch": () => ({ ok: true }),
  "agent.models": () => ({ ok: true, models: [{ id: "subq-savant-1.4-free", name: "SubQ Savant 1.4 Free" }] }),
  "agent.cancel": () => ({ ok: true }),
  "system.pickFolder": () => ({ path: "C:\\Games\\RinDeck" }),
  "system.openExternal": () => ({ ok: true }),
  "system.fullscreen": () => ({ ok: true }),
  "system.info": () => ({ platform: "preview", version: "0.1.0", appData: "C:\\Users\\you\\AppData\\Roaming\\RinDeck", canBuild: false }),
  "system.quit": () => ({ ok: true }),
  "ui.ready": () => ({ ok: true }),
  "agent.run": async () => {
    const emit = (event) => {
      for (const fn of listeners.get("agent.event") ?? [])
        fn(event);
    };
    const steps = [
      { type: "answer", text: "Looking for Portal 2 in Releases." },
      { type: "tool", name: "search_games", args: { query: "portal 2" } },
      { type: "toolResult", name: "search_games", text: "3 results: Portal 2, Portal, Portal Stories: Mel" },
      { type: "tool", name: "open_thread", args: { topicId: 59237 } },
      { type: "toolResult", name: "open_thread", text: "12 pastes, 9 steam links" },
      { type: "tool", name: "resolve_source", args: { pasteUrl: "https://privatebin.rinuploads.org/?d0e5f1a2" } },
      { type: "toolResult", name: "resolve_source", text: "3 file hosts found" },
      { type: "tool", name: "start_download", args: { url: "https://example.invalid/Portal.2.part01.rar" } }
    ];
    for (const event of steps) {
      emit(event);
      await sleep(650);
    }
    emit({ type: "done", text: "Queued Portal 2 for download." });
    return { ok: true, summary: "Queued Portal 2 for download.", downloads: [], notes: ["paste resolved in-app"] };
  }
};
function requestProxy() {
  return new Proxy({}, {
    get: (_target, name) => async (params) => {
      const handler = handlers[name];
      if (!handler)
        throw new Error(`preview: no handler for ${name}`);
      await sleep(90);
      return handler(params);
    }
  });
}
function defineElectrobunRPC(_side, config) {
  const messages = config.handlers?.messages ?? {};
  for (const key of Object.keys(messages))
    listeners.set(key, new Set);
  return {
    request: requestProxy(),
    send: new Proxy({}, {
      get: (_target, key) => (payload) => {
        messages[key]?.(payload);
      }
    }),
    addMessageListener: (key, fn) => {
      const set = listeners.get(key) ?? new Set;
      set.add(fn);
      listeners.set(key, set);
    }
  };
}

class Electroview {
  rpc;
  constructor(options) {
    this.rpc = options.rpc;
  }
}

// src/mainview/rpc.ts
var rpc = defineElectrobunRPC("webview", {
  maxRequestTime: 240000,
  handlers: {
    requests: {},
    messages: {
      "agent.event": (event) => {
        for (const fn of agentListeners)
          fn(event);
      },
      "download.event": (item) => {
        for (const fn of downloadListeners)
          fn(item);
      },
      "app.toast": (payload) => {
        for (const fn of toastListeners)
          fn(payload);
      }
    }
  }
});
var view = new Electroview({ rpc });
var agentListeners = new Set;
var downloadListeners = new Set;
var toastListeners = new Set;
function onAgentEvent(fn) {
  agentListeners.add(fn);
  return () => agentListeners.delete(fn);
}
function onDownloadEvent(fn) {
  downloadListeners.add(fn);
  return () => downloadListeners.delete(fn);
}
function onToast(fn) {
  toastListeners.add(fn);
  return () => toastListeners.delete(fn);
}
async function call(name, params) {
  const request = rpc.request[name];
  try {
    return await request(params);
  } catch (error) {
    await new Promise((resolve) => setTimeout(resolve, 120));
    try {
      return await request(params);
    } catch (retryError) {
      throw retryError instanceof Error ? retryError : new Error(String(error));
    }
  }
}

// src/mainview/ui/dom.ts
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false)
      continue;
    if (key === "class")
      node.className = String(value);
    else if (key === "text")
      node.textContent = String(value);
    else if (key === "html")
      node.innerHTML = String(value);
    else
      node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined)
      continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}
function clear(node) {
  while (node.firstChild)
    node.removeChild(node.firstChild);
}
function formatBytes(bytes) {
  if (!bytes || bytes <= 0)
    return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
function formatSpeed(bytesPerSecond) {
  if (!bytesPerSecond || bytesPerSecond <= 0)
    return "";
  return `${formatBytes(bytesPerSecond)}/s`;
}
function formatEta(seconds) {
  if (!seconds || seconds <= 0 || !Number.isFinite(seconds))
    return "";
  if (seconds < 60)
    return `${Math.round(seconds)}s left`;
  if (seconds < 3600)
    return `${Math.round(seconds / 60)}m left`;
  return `${Math.round(seconds / 3600)}h left`;
}
function cleanTitle(raw) {
  return raw.replace(/^\s*(?:\[[^\]]{1,20}\]\s*)+/, "").replace(/^\s*[⚠★●•]+\s*/u, "").replace(/\s*[-–|]\s*(?:Discussion|Cracks?|Downloads?)\b.*$/i, "").replace(/\s+/g, " ").trim();
}

// src/mainview/nav.ts
var factories = new Map;
var stack = [];
var active = null;
var host = null;
var onTabChange = null;
var state = {
  settings: null,
  categories: [],
  downloads: [],
  art: new Map,
  forumUser: null,
  forumReady: false,
  agentBusy: false
};
function registerScreen(name, factory) {
  factories.set(name, factory);
}
function bindHost(node, tabCallback) {
  host = node;
  onTabChange = tabCallback;
}
function activeScreen() {
  return active;
}
async function go(name, params = {}, options = {}) {
  const factory = factories.get(name);
  if (!factory || !host)
    return;
  active?.destroy?.();
  if (options.replace && stack.length)
    stack.pop();
  if (stack.length === 0 || stack[stack.length - 1].name !== name)
    stack.push({ name, params });
  active = factory(params);
  onTabChange?.(name);
  writeHash(name, params);
  clear(host);
  host.scrollTop = 0;
  const pending = active.render(host);
  if (pending instanceof Promise) {
    try {
      await pending;
    } catch (error) {
      host.append(el("div", { class: "list" }, [
        el("div", { class: "list-row" }, [
          el("div", { class: "grow" }, [
            el("div", { class: "name", text: "That screen failed to load" }),
            el("div", { class: "hint", text: error instanceof Error ? error.message : String(error) })
          ])
        ])
      ]));
    }
  }
  if (host)
    focusFirst(host);
}
function back() {
  if (stack.length <= 1)
    return false;
  stack.pop();
  const previous = stack[stack.length - 1];
  const factory = factories.get(previous.name);
  if (!factory || !host)
    return false;
  const target = previous;
  go(target.name, target.params, { replace: true }).then(() => {
    if (host)
      focusFirst(host);
  });
  return true;
}
function goTab(name) {
  stack.length = 0;
  return go(name, {});
}
function initialRoute() {
  const raw = window.location.hash.replace(/^#/, "");
  const [name, query] = raw.split("?");
  const params = {};
  if (query) {
    const search = new URLSearchParams(query);
    const forumId = Number(search.get("forumId"));
    const topicId = Number(search.get("topicId"));
    const start = Number(search.get("start"));
    if (Number.isFinite(forumId) && forumId > 0)
      params.forumId = forumId;
    if (Number.isFinite(topicId) && topicId > 0)
      params.topicId = topicId;
    if (Number.isFinite(start) && start > 0)
      params.start = start;
    const q = search.get("q");
    if (q)
      params.query = q;
  }
  const known = ["library", "browse", "search", "topic", "downloads", "settings"];
  return { name: known.includes(name) ? name : "library", params };
}
function writeHash(name, params) {
  const search = new URLSearchParams;
  if (params.forumId)
    search.set("forumId", String(params.forumId));
  if (params.topicId)
    search.set("topicId", String(params.topicId));
  if (params.start)
    search.set("start", String(params.start));
  if (params.query)
    search.set("q", params.query);
  const suffix = search.toString();
  window.history.replaceState(null, "", `#${name}${suffix ? `?${suffix}` : ""}`);
}
function toast(message, level = "info") {
  const box = document.getElementById("toasts");
  if (!box)
    return;
  const node = el("div", { class: `toast ${level}`, text: message });
  box.append(node);
  setTimeout(() => node.remove(), level === "error" ? 6500 : 3600);
  ensureFocus();
}

// src/mainview/ui/input.ts
var listeners2 = new Set;
function onIntent(fn) {
  listeners2.add(fn);
  return () => listeners2.delete(fn);
}
function emit(intent) {
  for (const fn of [...listeners2])
    fn(intent);
}
var INITIAL_DELAY_MS = 340;
var REPEAT_MS = 120;
var DEADZONE = 0.6;
var held = new Map;
var BUTTON_ACTIONS = {
  0: { type: "accept" },
  1: { type: "back" },
  2: { type: "action" },
  3: { type: "search" },
  4: { type: "page", delta: -1 },
  5: { type: "page", delta: 1 },
  6: { type: "page", delta: -1 },
  7: { type: "page", delta: 1 },
  8: { type: "back" },
  9: { type: "menu" },
  12: { type: "move", dir: "up" },
  13: { type: "move", dir: "down" },
  14: { type: "move", dir: "left" },
  15: { type: "move", dir: "right" }
};
var raf = 0;
var running = false;
function pressed(now, key, isDown) {
  const state = held.get(key);
  if (!isDown) {
    held.delete(key);
    return;
  }
  if (!state) {
    held.set(key, { since: now, last: now, fired: true });
    const intent = repeatable(key);
    if (intent)
      emit(intent);
    return;
  }
  const elapsed = now - state.since;
  if (elapsed < INITIAL_DELAY_MS)
    return;
  if (now - state.last < REPEAT_MS)
    return;
  state.last = now;
  const intent = repeatable(key);
  if (intent)
    emit(intent);
}
function repeatable(key) {
  if (key.startsWith("pad:"))
    return BUTTON_ACTIONS[Number(key.slice(4))] ?? null;
  if (key.startsWith("stick:"))
    return { type: "move", dir: key.slice(6) };
  return null;
}
function poll(now) {
  const pads = navigator.getGamepads?.() ?? [];
  const seen = new Set;
  for (const pad of pads) {
    if (!pad?.connected)
      continue;
    pad.buttons.forEach((button, index) => {
      const down = button.pressed || button.value > 0.5;
      if (!down)
        return;
      const key = `pad:${index}`;
      seen.add(key);
      pressed(now, key, true);
    });
    const [x = 0, y = 0] = pad.axes;
    if (Math.abs(x) > DEADZONE) {
      const key = `stick:${x > 0 ? "right" : "left"}`;
      seen.add(key);
      pressed(now, key, true);
    }
    if (Math.abs(y) > DEADZONE) {
      const key = `stick:${y > 0 ? "down" : "up"}`;
      seen.add(key);
      pressed(now, key, true);
    }
  }
  for (const key of [...held.keys()]) {
    if (!seen.has(key))
      held.delete(key);
  }
  raf = requestAnimationFrame(poll);
}
function startInput() {
  if (running)
    return;
  running = true;
  raf = requestAnimationFrame(poll);
  window.addEventListener("keydown", (event) => {
    const target = event.target;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
      if (event.key !== "Escape")
        return;
    }
    const intent = keyboardIntent(event);
    if (!intent)
      return;
    event.preventDefault();
    emit(intent);
  });
  window.addEventListener("gamepadconnected", (event) => {
    const pad = event.gamepad;
    emit({ type: "key", key: `connected:${pad.id}` });
  });
}
function keyboardIntent(event) {
  if (event.metaKey || event.ctrlKey)
    return null;
  switch (event.key) {
    case "ArrowUp":
      return { type: "move", dir: "up" };
    case "ArrowDown":
      return { type: "move", dir: "down" };
    case "ArrowLeft":
      return { type: "move", dir: "left" };
    case "ArrowRight":
      return { type: "move", dir: "right" };
    case "Enter":
      return { type: "accept" };
    case "Escape":
    case "Backspace":
      return { type: "back" };
    case "F1":
      return { type: "info" };
    case "F2":
      return { type: "action" };
    case "F3":
      return { type: "search" };
    case "Tab":
      return { type: "page", delta: event.shiftKey ? -1 : 1 };
    case " ":
      return { type: "accept" };
    default:
      if (event.key.length === 1)
        return { type: "key", key: event.key };
      return null;
  }
}
function padCount() {
  return (navigator.getGamepads?.() ?? []).filter((pad) => pad?.connected).length;
}
// src/mainview/ui/osk.ts
var ROWS = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"];
var ACTIONS = ["Space", "Back", "Clear", "Cancel", "Search"];
function openKeyboard(options) {
  const panel = el("div", { class: "osk", role: "dialog", "aria-modal": "true" });
  const display = el("div", { class: "osk-value" });
  const grid = el("div", { class: "osk-grid" });
  let value = options.value ?? "";
  let closed = false;
  const paint = () => {
    display.textContent = value.length ? value : "Type or pick letters…";
    display.classList.toggle("empty", value.length === 0);
  };
  const close = () => {
    if (closed)
      return;
    closed = true;
    unsubscribe();
    window.removeEventListener("keydown", hardware);
    panel.remove();
    setScroller(document.querySelector("[data-scroll-main]"));
    focusNode(document.querySelector("[data-focus-restore]") ?? null, { scroll: false });
  };
  const submit = () => {
    const text = value.trim();
    if (!text)
      return;
    close();
    options.onSubmit(text);
  };
  const press = (action) => {
    if (action === "Space")
      value += " ";
    else if (action === "Back")
      value = value.slice(0, -1);
    else if (action === "Clear")
      value = "";
    else if (action === "Cancel") {
      close();
      options.onCancel?.();
      return;
    } else if (action === "Search") {
      submit();
      return;
    }
    paint();
  };
  const letters = new Map;
  for (const row of ROWS) {
    const line = el("div", { class: "osk-row" });
    for (const letter of row) {
      const key = el("button", { class: "osk-key", type: "button", "data-focus": "on" }, [letter.toUpperCase()]);
      const fn = () => {
        value += letter;
        paint();
      };
      letters.set(letter, fn);
      key.addEventListener("click", fn);
      line.append(key);
    }
    grid.append(line);
  }
  const actions = el("div", { class: "osk-row osk-actions" });
  for (const action of ACTIONS) {
    const key = el("button", { class: `osk-key osk-${action.toLowerCase()}`, type: "button", "data-focus": "on" }, [action === "Space" ? "␣ Space" : action]);
    key.addEventListener("click", () => press(action));
    actions.append(key);
  }
  grid.append(actions);
  panel.append(el("div", { class: "osk-head" }, [el("span", { class: "osk-title", text: options.title ?? "Search" })]), display, grid, el("div", { class: "osk-hint", text: "A select · B back · Search submits" }));
  document.body.append(panel);
  paint();
  function hardware(event) {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      submit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }
  const unsubscribe = onIntent((intent) => {
    if (closed)
      return;
    if (intent.type === "key") {
      if (intent.key === " ") {
        value += " ";
        paint();
        return;
      }
      if (intent.key.length === 1 && /[\w.\-:'&]/.test(intent.key)) {
        value += intent.key;
        paint();
      }
      return;
    }
    if (intent.type === "search" || intent.type === "accept") {
      const node = panel.querySelector("[data-focused]");
      if (node)
        node.click();
      else
        submit();
    }
  });
  window.addEventListener("keydown", hardware);
  setScroller(null);
  const first = grid.querySelector("[data-focus]");
  if (first)
    focusNode(first, { scroll: false });
  else
    letters.clear();
}

// src/mainview/views/cards.ts
function posterCard(options) {
  const title = cleanTitle(options.title) || options.title;
  const poster = el("div", { class: "poster" });
  if (options.art?.cover) {
    const img = el("img", { src: options.art.cover, alt: "", loading: "lazy", decoding: "async" });
    img.addEventListener("error", () => {
      img.remove();
      poster.classList.remove("has-art");
    });
    img.addEventListener("load", () => poster.classList.add("has-art"));
    poster.append(img);
  }
  poster.append(el("div", { class: "scrim" }), el("div", { class: "fallback" }, [title]));
  if (options.badge) {
    poster.append(el("span", { class: `badge${options.important ? " important" : ""}`, text: options.badge }));
  }
  const card = el("button", { class: "card", type: "button", "data-focus": "on" }, [
    poster,
    el("div", { class: "label", text: title }),
    options.sub ? el("div", { class: "sub", text: options.sub }) : null
  ]);
  card.addEventListener("click", () => options.onActivate());
  if (options.onAlt)
    card.addEventListener("auxclick", (event) => event.preventDefault());
  card.dataset["alt"] = options.onAlt ? "1" : "";
  if (options.onAlt) {
    card.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      options.onAlt?.();
    });
  }
  return card;
}
function skeletonRow(count) {
  const row = el("div", { class: "row" });
  for (let i = 0;i < count; i += 1)
    row.append(el("div", { class: "skeleton" }));
  return row;
}

// src/mainview/views/browse.ts
var FORUM_TABS = [
  { id: 29, label: "Releases" },
  { id: 32, label: "Standalones" },
  { id: 38, label: "Other Platforms" },
  { id: 22, label: "Steam Content" },
  { id: 10, label: "Main Forum" }
];
async function loadArt(titles) {
  const wanted = titles.filter((title) => !state.art.has(title));
  if (wanted.length) {
    try {
      const result = await call("steam.art", { titles: wanted });
      for (const [title, art] of Object.entries(result))
        state.art.set(title, art);
    } catch {
      for (const title of wanted)
        state.art.set(title, null);
    }
  }
  const map = new Map;
  for (const title of titles) {
    const art = state.art.get(title);
    if (art)
      map.set(title, art);
  }
  return map;
}
function topicCard(topic, art, onAlt) {
  const art2 = art.get(cleanTitle(topic.title)) ?? art.get(topic.title) ?? null;
  return posterCard({
    title: topic.title,
    sub: `${topic.replies ?? 0} replies · ${topic.views ?? 0} views`,
    badge: topic.label ?? undefined,
    important: Boolean(topic.label),
    art: art2,
    onActivate: () => go("topic", { topicId: topic.id, forumId: topic.forumId ?? undefined }),
    onAlt
  });
}
function browseScreen(params) {
  let sort = "date";
  let forumId = params.forumId ?? 0;
  let start = params.start ?? 0;
  let page = null;
  let host = null;
  const goForum = (id) => {
    forumId = id;
    start = 0;
    render(null);
  };
  const render = async (incoming) => {
    if (incoming)
      host = incoming;
    if (!host)
      return;
    host.replaceChildren();
    if (!forumId) {
      await renderForums(host);
      return;
    }
    const heading = el("h1", { text: "Loading…" });
    const meta = el("span", { class: "muted small", text: "" });
    const head = el("div", { class: "block-head" }, [heading, meta]);
    host.append(head);
    const tabs = el("div", { class: "actions" });
    for (const tab of FORUM_TABS) {
      const button = el("button", {
        class: `btn${tab.id === forumId ? " primary" : ""}`,
        type: "button",
        "data-focus": "on",
        text: tab.label
      });
      button.addEventListener("click", () => goForum(tab.id));
      tabs.append(button);
    }
    const searchButton = el("button", { class: "btn", type: "button", "data-focus": "on", text: "Search… (Y)" });
    searchButton.addEventListener("click", () => openSearch());
    tabs.append(searchButton);
    const sortChip = el("button", {
      class: "btn",
      type: "button",
      "data-focus": "on",
      text: `Sort: ${sort === "date" ? "newest" : sort === "replies" ? "most replies" : sort === "views" ? "most viewed" : "A–Z"}`
    });
    sortChip.addEventListener("click", () => {
      sort = sort === "date" ? "replies" : sort === "replies" ? "views" : sort === "views" ? "title" : "date";
      sortChip.textContent = `Sort: ${sort === "date" ? "newest" : sort === "replies" ? "most replies" : sort === "views" ? "most viewed" : "A–Z"}`;
      paintGrid();
    });
    tabs.append(sortChip);
    host.append(tabs);
    const grid = el("div", { class: "grid", "data-focus-region": "topics" });
    host.append(grid);
    const footer = el("div", { class: "actions" });
    host.append(footer);
    const paintGrid = async () => {
      grid.replaceChildren(...Array.from({ length: 6 }, () => el("div", { class: "skeleton" })));
      try {
        page = await call("forum.topics", { forumId, start });
      } catch (error) {
        grid.replaceChildren();
        toast(error instanceof Error ? error.message : "Could not load topics", "error");
        return;
      }
      const topics = sorted(page.topics);
      const art = await loadArt(topics.map((topic) => topic.title));
      grid.replaceChildren();
      for (const topic of topics) {
        grid.append(topicCard(topic, art, () => askAgentForTopic(topic)));
      }
      if (!topics.length)
        grid.append(el("div", { class: "muted", text: "No topics on this page." }));
      heading.textContent = page.forumName ? cleanTitle(page.forumName) : `Forum ${forumId}`;
      meta.textContent = page.pagination ? `page ${page.pagination.current} of ${page.pagination.total}` : `${page.total ?? topics.length} topics`;
      paintFooter();
    };
    const sorted = (topics) => {
      const copy = [...topics];
      if (sort === "replies")
        copy.sort((a, b) => (b.replies ?? 0) - (a.replies ?? 0));
      else if (sort === "views")
        copy.sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
      else if (sort === "title")
        copy.sort((a, b) => cleanTitle(a.title).localeCompare(cleanTitle(b.title)));
      return copy;
    };
    const paintFooter = () => {
      footer.replaceChildren();
      if (!page)
        return;
      const pageSize = page.perPage ?? 50;
      const prev = el("button", { class: "btn", type: "button", "data-focus": "on", text: "◀ Previous page" });
      const next = el("button", { class: "btn", type: "button", "data-focus": "on", text: "Next page ▶" });
      if (start <= 0 || (page.pagination?.current ?? 1) <= 1)
        prev.setAttribute("disabled", "");
      prev.addEventListener("click", () => {
        start = Math.max(0, start - pageSize);
        render(null);
      });
      next.addEventListener("click", () => {
        start += pageSize;
        render(null);
      });
      footer.append(prev, el("span", { class: "muted small", text: `Page ${page.pagination?.current || 1} of ${page.pagination?.total || 1}` }), next);
    };
    await paintGrid();
  };
  const askAgentForTopic = (topic) => {
    go("topic", { topicId: topic.id, forumId: topic.forumId ?? undefined });
  };
  return {
    title: "Browse",
    render,
    onIntent(intent) {
      if (intent.type === "search") {
        openSearch();
        return true;
      }
      if (intent.type === "action") {
        const node = document.querySelector(".card[data-focused]");
        if (node) {
          const label = node.querySelector(".label")?.textContent ?? "";
          toast(`Selected: ${label}`);
        }
        return true;
      }
      if (intent.type === "back" && forumId) {
        forumId = 0;
        start = 0;
        page = null;
        render(null);
        return true;
      }
      return false;
    }
  };
}
async function renderForums(host) {
  host.append(el("div", { class: "block-head" }, [
    el("h1", { text: "Browse the forum" }),
    el("span", { class: "muted small", text: "cs.rin.ru" })
  ]));
  const quick = el("section", { class: "block" }, [el("div", { class: "block-head" }, [el("h2", { text: "Quick jump" })])]);
  const quickRow = el("div", { class: "actions" });
  for (const tab of FORUM_TABS) {
    const button = el("button", { class: "btn primary", type: "button", "data-focus": "on", text: tab.label });
    button.addEventListener("click", () => go("browse", { forumId: tab.id }));
    quickRow.append(button);
  }
  const search = el("button", { class: "btn", type: "button", "data-focus": "on", text: "Search… (Y)" });
  search.addEventListener("click", () => openSearch());
  quickRow.append(search);
  quick.append(quickRow);
  host.append(quick);
  if (!state.categories.length) {
    try {
      const { categories } = await call("forum.forums", undefined);
      state.categories = categories;
    } catch (error) {
      host.append(el("div", { class: "muted", text: error instanceof Error ? error.message : "Forum unreachable" }));
      return;
    }
  }
  for (const category of state.categories) {
    const block = el("section", { class: "block" }, [el("div", { class: "block-head" }, [el("h2", { text: category.name })])]);
    const list = el("div", { class: "list" });
    for (const forum of flatten(category.forums)) {
      const row = el("button", { class: "list-row", type: "button", "data-focus": "on" }, [
        el("div", { class: "grow" }, [
          el("div", { class: "name", text: `${"· ".repeat(forum.depth ?? 0)}${forum.name}` }),
          el("div", { class: "hint", text: `${forum.topics ?? 0} topics · ${forum.posts ?? 0} posts` })
        ]),
        el("span", { class: "chip", text: `f=${forum.id}` })
      ]);
      row.addEventListener("click", () => go("browse", { forumId: forum.id }));
      list.append(row);
    }
    block.append(list);
    host.append(block);
  }
}
function flatten(forums, depth = 0) {
  const out = [];
  for (const forum of forums) {
    out.push({ ...forum, depth });
    if (forum.subforums?.length)
      out.push(...flatten(forum.subforums, depth + 1));
  }
  return out;
}
function openSearch(prefill = "") {
  openKeyboard({
    title: "Search games",
    value: prefill,
    onSubmit: (query) => {
      go("search", { query });
    },
    onCancel: () => focusSelector(".tab[data-focus]") ?? focusNode(focusables()[0] ?? null)
  });
}
function searchScreen(params) {
  let page = null;
  let query = params.query ?? "";
  let host = null;
  const render = async (incoming) => {
    if (incoming)
      host = incoming;
    if (!host)
      return;
    host.replaceChildren();
    const head = el("div", { class: "block-head" }, [
      el("h1", { text: query ? `Results for “${query}”` : "Search" }),
      el("span", { class: "muted small", text: page ? `${page.total ?? page.topics.length} matches` : "" })
    ]);
    const again = el("button", { class: "btn", type: "button", "data-focus": "on", text: "Search again…" });
    again.addEventListener("click", () => openSearch(query));
    head.append(again);
    host.append(head);
    const grid = el("div", { class: "grid" });
    host.append(grid);
    grid.append(skeletonRow(1).firstElementChild ?? el("div", { class: "skeleton" }));
    if (!query) {
      grid.replaceChildren(el("div", { class: "muted", text: "Press Y or pick Search to type a game name." }));
      return;
    }
    try {
      page = await call("forum.search", { query });
    } catch (error) {
      grid.replaceChildren(el("div", { class: "muted", text: error instanceof Error ? error.message : "Search failed" }));
      return;
    }
    const topics = page.topics;
    const art = await loadArt(topics.map((topic) => topic.title));
    grid.replaceChildren();
    for (const topic of topics)
      grid.append(topicCard(topic, art, () => go("topic", { topicId: topic.id, forumId: topic.forumId ?? undefined })));
    if (!topics.length)
      grid.append(el("div", { class: "muted", text: "Nothing matched. Try fewer words." }));
  };
  return {
    title: "Search",
    render,
    onIntent(intent) {
      if (intent.type === "search") {
        openSearch(query);
        return true;
      }
      if (intent.type === "key" && intent.key.length === 1) {
        openSearch(query + intent.key);
        return true;
      }
      return false;
    }
  };
}
// src/mainview/ui/agentPanel.ts
var panel = null;
var log = null;
var unsubscribe = null;
var running2 = false;
function ensurePanel(title) {
  if (panel) {
    panel.querySelector(".agent-title").textContent = title;
    return;
  }
  log = el("div", { class: "agent-log" });
  const cancel = el("button", { class: "btn danger", type: "button", "data-focus": "on", text: "Stop" });
  cancel.addEventListener("click", () => {
    call("agent.cancel", undefined).then(() => push({ type: "log", message: "Cancelling…" }));
  });
  const close = el("button", { class: "btn", type: "button", "data-focus": "on", text: "Hide" });
  close.addEventListener("click", () => panel?.remove());
  panel = el("div", { class: "agent-panel" }, [
    el("header", {}, [el("span", { class: "agent-title", text: title }), el("span", { class: "spacer" }), close, cancel]),
    log
  ]);
  document.body.append(panel);
}
function push(event) {
  if (!log)
    return;
  const kind = event.type === "error" ? "error" : event.type === "done" ? "done" : event.type === "tool" ? "tool" : "note";
  const text = describe(event);
  if (!text)
    return;
  log.append(el("div", { class: `line ${kind}`, text }));
  log.scrollTop = log.scrollHeight;
  while (log.childElementCount > 120)
    log.firstElementChild?.remove();
}
function describe(event) {
  switch (event.type) {
    case "thinking":
      return event.text ? `… ${event.text.slice(0, 220)}` : "";
    case "note":
      return event.message ?? "";
    case "tool":
      return `→ ${event.name}${event.args ? ` ${preview(event.args)}` : ""}`;
    case "toolResult":
      return event.text ? `← ${event.text.slice(0, 240)}` : "";
    case "answer":
      return event.text ?? "";
    case "done":
      return `✔ ${event.text ?? "Done"}`;
    case "error":
      return `✖ ${event.message ?? "Failed"}`;
    default:
      return event.message ?? "";
  }
}
function preview(args) {
  const entries = Object.entries(args).slice(0, 3);
  return entries.map(([key, value]) => `${key}=${typeof value === "string" ? value.slice(0, 60) : JSON.stringify(value)?.slice(0, 40)}`).join(" ");
}
async function runAgent(task, context, options = {}) {
  if (running2) {
    toast("The agent is already working on something", "error");
    return { ok: false, text: "", steps: 0, error: "busy" };
  }
  running2 = true;
  ensurePanel(options.title ?? "Download agent");
  push({ type: "log", message: task });
  unsubscribe ??= onAgentEvent(push);
  try {
    const result = await call("agent.run", { task, context });
    push({ type: result.ok ? "done" : "error", text: result.text, message: result.error ?? result.text });
    if (!result.ok)
      toast(result.error ?? "Agent failed", "error");
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    push({ type: "error", message });
    toast(message, "error");
    return { ok: false, text: "", steps: 0, error: message };
  } finally {
    running2 = false;
  }
}

// src/mainview/views/topic.ts
function topicScreen(params) {
  let host = null;
  let detail = null;
  const topicId = params.topicId ?? 0;
  const render = async (incoming) => {
    if (incoming)
      host = incoming;
    if (!host)
      return;
    host.replaceChildren(el("div", { class: "muted", text: "Loading thread…" }));
    try {
      detail = await call("forum.topic", { topicId, forumId: params.forumId ?? null });
    } catch (error) {
      host.replaceChildren(el("div", { class: "muted", text: error instanceof Error ? error.message : "Thread failed to load" }));
      return;
    }
    host.replaceChildren();
    paint(host, detail);
  };
  const paint = (target, topic) => {
    const art = topic.art ?? state.art.get(cleanTitle(topic.title)) ?? null;
    const poster = el("div", { class: "poster" });
    if (art?.cover) {
      const img = el("img", { src: art.cover, alt: "", loading: "lazy" });
      img.addEventListener("error", () => img.remove());
      poster.append(img);
    }
    const head = el("div", { class: "topic-head" }, [
      poster,
      el("div", { class: "grow" }, [
        el("h1", { text: cleanTitle(topic.title) }),
        el("div", { class: "muted small", text: `#${topic.id} · forum ${topic.forumId ?? "?"} · ${topic.posts.length} posts` }),
        el("div", { class: "actions" }, [
          actionButton("⬇ Ask the agent to find downloads", "primary", () => askAgent(topic)),
          actionButton("Open in browser", "", () => {
            call("system.openExternal", { url: topic.url });
          }),
          actionButton("Back", "", () => {
            go("browse", { forumId: topic.forumId ?? 29 });
          })
        ])
      ])
    ]);
    target.append(head);
    const posts = el("div", { class: "posts" });
    for (const post of topic.posts)
      posts.append(postBlock(post));
    target.append(posts);
  };
  const actionButton = (label, cls, onClick) => {
    const button = el("button", { class: `btn ${cls}`.trim(), type: "button", "data-focus": "on", text: label });
    button.addEventListener("click", onClick);
    return button;
  };
  const postBlock = (post) => {
    const visible = collectLinks(post).slice(0, 12);
    const links = el("div", { class: "links" });
    for (const link of visible)
      links.append(linkPill(link));
    const body = el("div", { class: "body", text: post.text.slice(0, 2600) });
    const block = el("div", { class: "post" }, [
      el("div", { class: "meta" }, [
        el("strong", { text: post.author || "unknown" }),
        el("span", { text: post.posted }),
        post.id ? el("span", { class: "chip", text: `#${post.id}` }) : null
      ]),
      body,
      links
    ]);
    block.addEventListener("click", () => {
      block.classList.toggle("expanded");
      body.classList.toggle("open");
    });
    return block;
  };
  const linkPill = (link) => {
    const label = linkLabel(link);
    const pill = el("button", {
      class: "link-pill",
      type: "button",
      "data-focus": "on",
      "data-kind": link.kind,
      title: link.url,
      text: label
    });
    pill.addEventListener("click", () => {
      if (link.kind === "download") {
        call("downloads.add", { url: link.url, title: detail?.title ?? "download" }).then((result) => {
          toast(result.ok ? "Queued download" : result.error ?? "Could not queue", result.ok ? "good" : "error");
        });
        return;
      }
      call("system.openExternal", { url: link.url });
    });
    return pill;
  };
  const askAgent = (topic) => {
    runAgent(`Find a downloadable source for the game in the thread below and start the download. ` + `Use search_forum_for_game_files and resolve_source before start_download. ` + `Game: ${cleanTitle(topic.title)} (thread ${topic.id}).`, { topicId: topic.id, forumId: topic.forumId, title: topic.title }, { title: `Agent · ${cleanTitle(topic.title)}` }).then((result) => {
      if (result.ok)
        toast("Agent finished — check Downloads", "good");
    });
  };
  return {
    title: "Thread",
    render,
    onIntent(intent) {
      if (intent.type === "action") {
        if (!detail)
          return true;
        askAgent(detail);
        return true;
      }
      if (intent.type === "back") {
        go("browse", { forumId: detail?.forumId ?? params.forumId ?? 29 });
        return true;
      }
      return false;
    },
    destroy() {
      focusNode(focusables()[0] ?? null, { scroll: false });
    }
  };
}
function collectLinks(post) {
  const seen = new Set;
  const out = [];
  for (const link of post.links) {
    if (!link.url || seen.has(link.url))
      continue;
    seen.add(link.url);
    out.push(link);
  }
  const rank = (link) => link.kind === "download" ? 0 : link.kind === "paste" ? 1 : 2;
  return out.sort((a, b) => rank(a) - rank(b));
}
function linkLabel(link) {
  if (link.kind === "download")
    return `⬇ ${link.text || "attachment"}`;
  if (link.kind === "paste")
    return `\uD83D\uDD11 paste ${shortUrl(link.url)}`;
  try {
    return `${new URL(link.url).hostname.replace(/^www\./, "")}${new URL(link.url).pathname === "/" ? "" : "…"}`;
  } catch {
    return link.url.slice(0, 40);
  }
}
function shortUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 24);
  }
}

// src/mainview/views/downloads.ts
var rows = new Map;
function downloadsScreen() {
  let host = null;
  let unsubscribe = null;
  const render = async (incoming) => {
    if (incoming)
      host = incoming;
    if (!host)
      return;
    host.replaceChildren();
    host.append(el("div", { class: "block-head" }, [
      el("h1", { text: "Downloads" }),
      el("span", { class: "muted small", text: "Right where you left them — the queue survives a restart." })
    ]));
    const list = el("div", { class: "list", "data-scroll-main": "true" });
    host.append(list);
    try {
      state.downloads = await call("downloads.list", undefined);
    } catch (error) {
      list.append(el("div", { class: "muted", text: error instanceof Error ? error.message : "Queue unavailable" }));
      return;
    }
    if (!state.downloads.length) {
      list.append(el("div", { class: "muted", text: "Nothing queued yet. Open a game and ask the agent." }));
    }
    for (const item of state.downloads)
      list.append(row(list, item));
    ensureFocus();
    unsubscribe ??= onDownloadEvent((item) => {
      const index = state.downloads.findIndex((entry) => entry.id === item.id);
      if (index >= 0)
        state.downloads[index] = item;
      else
        state.downloads.push(item);
      const existing = rows.get(item.id);
      if (existing)
        updateRow(existing, item);
      else if (host) {
        const list2 = host.querySelector(".list");
        if (list2)
          list2.append(row(list2, item));
      }
    });
  };
  const row = (_parent, item) => {
    const bar = el("div", { class: "bar" }, [el("i", { style: "width:0%" })]);
    const meta = el("div", { class: "hint" });
    const buttons = el("div", { class: "actions" });
    const root = el("div", { class: "download-row", "data-focus": "on", tabindex: "0" }, [
      el("div", {}, [el("div", { class: "name", text: item.title || item.filename }), meta]),
      buttons,
      bar
    ]);
    const handle = { root, bar, meta, buttons };
    rows.set(item.id, handle);
    updateRow(handle, item);
    root.addEventListener("click", () => {
      if (item.status === "downloading")
        act(item.id, "pause");
      else if (item.status === "paused" || item.status === "error")
        act(item.id, "resume");
      else
        call("downloads.openFolder", { id: item.id });
    });
    return root;
  };
  const updateRow = (handle, item) => {
    const fill = handle.bar.firstElementChild;
    const pct = item.total ? Math.min(100, item.received / item.total * 100) : 0;
    if (fill)
      fill.style.width = `${pct.toFixed(1)}%`;
    handle.bar.classList.toggle("indeterminate", !item.total && item.status === "downloading");
    const parts = [
      statusLabel(item.status),
      `${formatBytes(item.received)}${item.total ? ` / ${formatBytes(item.total)}` : ""}`,
      formatSpeed(item.speed),
      formatEta(item.etaSeconds),
      item.error ? `· ${item.error}` : ""
    ].filter(Boolean);
    handle.meta.textContent = parts.join(" · ");
    handle.root.dataset["status"] = item.status;
    handle.buttons.replaceChildren();
    const addButton = (label, action) => {
      const button = el("button", { class: "btn", type: "button", "data-focus": "on", text: label });
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        if (action === "folder")
          call("downloads.openFolder", { id: item.id });
        else
          act(item.id, action);
      });
      handle.buttons.append(button);
    };
    if (item.status === "downloading" || item.status === "queued")
      addButton("Pause", "pause");
    if (item.status === "paused" || item.status === "error")
      addButton("Resume", "resume");
    if (item.status === "downloading" || item.status === "queued" || item.status === "paused")
      addButton("Cancel", "cancel");
    addButton("Folder", "folder");
    if (item.status === "done" || item.status === "cancelled")
      addButton("Remove", "remove");
  };
  const act = async (id, action) => {
    try {
      const result = await call("downloads.action", { id, action });
      if (!result.ok)
        toast("That action did not stick", "error");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Action failed", "error");
    }
  };
  return {
    title: "Downloads",
    render,
    onIntent(intent) {
      if (intent.type === "action") {
        const node = focusables().find((entry) => entry.classList.contains("download-row"));
        if (node)
          node.click();
        return true;
      }
      return false;
    },
    destroy() {
      unsubscribe?.();
      unsubscribe = null;
      rows.clear();
      focusNode(focusables()[0] ?? null, { scroll: false });
    }
  };
}
function statusLabel(status) {
  switch (status) {
    case "downloading":
      return "downloading";
    case "queued":
      return "queued";
    case "paused":
      return "paused";
    case "done":
      return "done";
    case "error":
      return "failed";
    default:
      return "cancelled";
  }
}

// src/mainview/views/library.ts
function libraryScreen() {
  let host = null;
  const render = async (incoming) => {
    if (incoming)
      host = incoming;
    if (!host)
      return;
    host.replaceChildren();
    host.append(el("div", { class: "block-head" }, [
      el("h1", { text: "Library" }),
      el("span", { class: "muted small", text: "Scanned from your install folder" })
    ]));
    let games = [];
    try {
      games = (await call("library.list", undefined)).games;
    } catch (error) {
      host.append(el("div", { class: "muted", text: error instanceof Error ? error.message : "Scan failed" }));
      return;
    }
    if (!games.length) {
      host.append(el("div", { class: "muted", text: "No games yet. Ask the agent for a download, then point Settings at the folder." }));
      return;
    }
    const list = el("div", { class: "list", "data-scroll-main": "true" });
    for (const game of games) {
      const row = el("button", { class: "list-row", type: "button", "data-focus": "on" }, [
        el("div", { class: "grow" }, [
          el("div", { class: "name", text: game.name }),
          el("div", { class: "hint", text: `${formatBytes(game.sizeBytes)} · ${game.modified?.slice(0, 10) ?? ""}` })
        ]),
        el("span", { class: "chip", text: "Play" })
      ]);
      row.addEventListener("click", async () => {
        const result = await call("library.launch", { path: game.path });
        if (!result.ok)
          toast(result.error ?? "Could not launch", "error");
        else
          toast(`Launching ${game.name}`, "good");
      });
      list.append(row);
    }
    host.append(list);
  };
  return { title: "Library", render };
}

// src/mainview/views/settings.ts
function settingsScreen() {
  let host = null;
  let saving = null;
  const current = () => {
    if (!state.settings)
      throw new Error("Settings not loaded");
    return state.settings;
  };
  const persist = () => {
    if (saving)
      clearTimeout(saving);
    saving = setTimeout(() => {
      call("settings.save", current()).catch((error) => {
        toast(error instanceof Error ? error.message : "Could not save settings", "error");
      });
    }, 350);
  };
  const text = (label, value, onChange, options = {}) => {
    const input = el("input", { type: options.type ?? "text", value, "data-focus": "on", spellcheck: "false" });
    input.addEventListener("input", () => onChange(input.value));
    return el("div", { class: "field" }, [
      el("label", { text: label }),
      input,
      options.hint ? el("div", { class: "hint", text: options.hint }) : null
    ]);
  };
  const number = (label, value, onChange, hint) => {
    const input = el("input", { type: "number", value: String(value), "data-focus": "on", min: "1", max: "60" });
    input.addEventListener("input", () => {
      const parsed = Number(input.value);
      if (Number.isFinite(parsed) && parsed > 0)
        onChange(parsed);
    });
    return el("div", { class: "field" }, [el("label", { text: label }), input, hint ? el("div", { class: "hint", text: hint }) : null]);
  };
  const toggle = (label, value, onChange, hint) => {
    const input = el("input", { type: "checkbox", "data-focus": "on" });
    input.checked = value;
    input.addEventListener("change", () => onChange(input.checked));
    return el("div", { class: "field" }, [
      el("label", { text: label }),
      el("div", { class: "actions" }, [input]),
      hint ? el("div", { class: "hint", text: hint }) : null
    ]);
  };
  const button = (label, cls, onClick) => {
    const node = el("button", { class: `btn ${cls}`.trim(), type: "button", "data-focus": "on", text: label });
    node.addEventListener("click", () => void onClick());
    return node;
  };
  const pickFolder = async (apply) => {
    try {
      const { path } = await call("system.pickFolder", undefined);
      if (!path)
        return;
      apply(path);
      persist();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Folder picker failed", "error");
    }
  };
  const render = async (incoming) => {
    if (incoming)
      host = incoming;
    if (!host)
      return;
    if (!state.settings) {
      try {
        state.settings = await call("settings.get", undefined);
      } catch (error) {
        host.replaceChildren(el("div", { class: "muted", text: error instanceof Error ? error.message : "Settings unavailable" }));
        return;
      }
    }
    host.replaceChildren();
    const settings = current();
    host.append(el("div", { class: "block-head" }, [el("h1", { text: "Settings" }), el("span", { class: "muted small", text: "Saved as you type" })]));
    host.append(el("div", { class: "block-head" }, [el("h2", { text: "Files and library" })]));
    const installValue = el("div", { class: "hint", text: settings.installDir || "not set" });
    const installField = el("div", { class: "field" }, [
      el("label", { text: "Install folder" }),
      installValue,
      el("div", { class: "actions" }, [
        button("Choose folder…", "primary", () => pickFolder((path) => {
          settings.installDir = path;
          installValue.textContent = path;
        })),
        button("Open", "", () => {
          call("downloads.openFolder", {});
        })
      ])
    ]);
    host.append(installField);
    const libList = el("div", { class: "list" });
    const paintLibs = () => {
      libList.replaceChildren();
      for (const dir of settings.libraryDirs) {
        const row = el("div", { class: "list-row" }, [
          el("div", { class: "grow", text: dir }),
          button("Remove", "danger", () => {
            settings.libraryDirs = settings.libraryDirs.filter((entry) => entry !== dir);
            persist();
            paintLibs();
          })
        ]);
        libList.append(row);
      }
      if (!settings.libraryDirs.length)
        libList.append(el("div", { class: "hint", text: "Install folder is always scanned." }));
    };
    paintLibs();
    host.append(el("div", { class: "field" }, [
      el("label", { text: "Extra library folders" }),
      libList,
      el("div", { class: "actions" }, [
        button("Add folder…", "", () => pickFolder((path) => {
          if (!settings.libraryDirs.includes(path))
            settings.libraryDirs.push(path);
          paintLibs();
        }))
      ])
    ]));
    host.append(el("div", { class: "block-head" }, [el("h2", { text: "Download agent" })]));
    host.append(text("Endpoint base URL", settings.agent.baseUrl, (value) => {
      settings.agent.baseUrl = value;
      persist();
    }, { hint: "OpenAI-compatible. The default is OpenCode Go, which needs the /go/ path." }), text("API key", settings.agent.apiKey, (value) => {
      settings.agent.apiKey = value;
      persist();
    }, { type: "password" }), text("Model", settings.agent.model, (value) => {
      settings.agent.model = value;
      persist();
    }, { hint: "Use the exact model id, e.g. subq-savant-1.4-free." }), number("Max steps per run", settings.agent.maxSteps, (value) => {
      settings.agent.maxSteps = value;
      persist();
    }), number("Temperature × 100", Math.round(settings.agent.temperature * 100), (value) => {
      settings.agent.temperature = value / 100;
      persist();
    }));
    const agentStatus = el("div", { class: "hint", text: "" });
    host.append(el("div", { class: "actions" }, [
      button("Test endpoint", "primary", async () => {
        agentStatus.textContent = "Testing…";
        try {
          const result = await call("agent.models", undefined);
          agentStatus.textContent = result.ok ? `OK — ${result.models.length} models` : `Failed: ${result.error ?? "unknown"}`;
        } catch (error) {
          agentStatus.textContent = `Failed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }),
      agentStatus
    ]));
    host.append(el("div", { class: "block-head" }, [el("h2", { text: "Forum account" })]));
    host.append(text("Username", settings.forum.username, (value) => {
      settings.forum.username = value;
      persist();
    }), text("Password", settings.forum.password, (value) => {
      settings.forum.password = value;
      persist();
    }, { type: "password" }));
    const forumStatus = el("div", { class: "hint", text: state.forumReady ? `Signed in as ${state.forumUser ?? "?"}` : "Not signed in" });
    host.append(el("div", { class: "actions" }, [
      button("Sign in now", "primary", async () => {
        forumStatus.textContent = "Signing in…";
        try {
          const result = await call("forum.login", {});
          state.forumReady = result.ok;
          state.forumUser = result.username;
          forumStatus.textContent = result.ok ? `Signed in as ${result.username}` : `Failed: ${result.error ?? "unknown"}`;
        } catch (error) {
          forumStatus.textContent = `Failed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }),
      forumStatus
    ]));
    host.append(el("div", { class: "block-head" }, [el("h2", { text: "This screen" })]));
    host.append(toggle("Start fullscreen", settings.ui.fullscreen, (value) => {
      settings.ui.fullscreen = value;
      persist();
      call("system.fullscreen", { on: value });
    }, "Off is easier while debugging; on is what a TV wants."), number("Cards per row", settings.ui.cardsPerRow, (value) => {
      settings.ui.cardsPerRow = Math.min(9, Math.max(3, value));
      persist();
      document.documentElement.style.setProperty("--cards", String(settings.ui.cardsPerRow));
    }), toggle("Reduce motion", settings.ui.reduceMotion, (value) => {
      settings.ui.reduceMotion = value;
      persist();
      document.documentElement.classList.toggle("reduce-motion", value);
    }));
    const info = await call("system.info", undefined).catch(() => null);
    host.append(el("div", { class: "field" }, [
      el("label", { text: "System" }),
      el("div", { class: "hint", text: info ? `${info.platform} · RinDeck ${info.version} · data ${info.appData}` : "unavailable" }),
      el("div", { class: "actions" }, [
        button("Quit RinDeck", "danger", () => {
          call("system.quit", undefined);
        })
      ])
    ]));
  };
  return {
    title: "Settings",
    render,
    destroy() {
      if (saving)
        clearTimeout(saving);
    }
  };
}

// src/mainview/index.ts
var TABS = [
  { name: "library", label: "Library" },
  { name: "browse", label: "Browse" },
  { name: "downloads", label: "Downloads" },
  { name: "settings", label: "Settings" }
];
var tabs = new Map;
var downloadChip = null;
var forumChip = null;
var padChip = null;
var main;
function build(app) {
  const tabBar = el("nav", { class: "tabs" });
  for (const tab of TABS) {
    const button = el("button", { class: "tab", type: "button", "data-focus": "on", text: tab.label });
    button.addEventListener("click", () => void goTab(tab.name));
    tabs.set(tab.name, button);
    tabBar.append(button);
  }
  forumChip = el("span", { class: "chip off", text: "forum: offline" });
  downloadChip = el("span", { class: "chip", text: "0 downloads" });
  padChip = el("span", { class: "chip", text: "no pad" });
  const top = el("header", { class: "topbar" }, [
    el("div", { class: "brand" }, [el("span", { class: "dot" }), el("span", { text: "RinDeck" })]),
    tabBar,
    el("div", { class: "status" }, [forumChip, downloadChip, padChip])
  ]);
  main = el("main", { "data-scroll-main": "true" });
  const hints = el("footer", { class: "hintbar" }, [
    el("span", {}, [el("kbd", { text: "A" }), el("span", { text: "select" })]),
    el("span", {}, [el("kbd", { text: "B" }), el("span", { text: "back" })]),
    el("span", {}, [el("kbd", { text: "X" }), el("span", { text: "ask agent" })]),
    el("span", {}, [el("kbd", { text: "Y" }), el("span", { text: "search" })]),
    el("span", {}, [el("kbd", { text: "LB/RB" }), el("span", { text: "change tab" })]),
    el("span", {}, [el("kbd", { text: "Start" }), el("span", { text: "settings" })])
  ]);
  app.replaceChildren(top, main, hints);
  setScroller(main);
  bindHost(main, (name) => {
    currentTab = name;
    for (const [key, node] of tabs)
      node.setAttribute("aria-current", key === name ? "page" : "false");
    forumChip?.classList.toggle("on", state.forumReady);
    forumChip?.classList.toggle("off", !state.forumReady);
    if (forumChip)
      forumChip.textContent = state.forumReady ? `forum: ${state.forumUser ?? "ok"}` : "forum: offline";
  });
}
function registerScreens() {
  registerScreen("library", () => libraryScreen());
  registerScreen("browse", (params) => browseScreen(params));
  registerScreen("search", (params) => searchScreen(params));
  registerScreen("topic", (params) => topicScreen(params));
  registerScreen("downloads", () => downloadsScreen());
  registerScreen("settings", () => settingsScreen());
}
function cycleTab(delta) {
  const names = TABS.map((tab) => tab.name);
  const currentIndex = names.indexOf(activeScreen()?.title === "Search" ? "browse" : currentTab);
  const next = names[(currentIndex + delta + names.length) % names.length] ?? "library";
  goTab(next);
}
var currentTab = "library";
function routeIntent() {
  onIntent((intent) => {
    if (intent.type === "menu") {
      goTab("settings");
      return;
    }
    if (intent.type === "search") {
      openSearch();
      return;
    }
    if (intent.type === "page") {
      cycleTab(intent.delta);
      return;
    }
    if (intent.type === "back") {
      if (back())
        return;
      if (currentTab !== "library")
        goTab("library");
      return;
    }
    const screen = activeScreen();
    if (screen?.onIntent?.(intent))
      return;
    if (intent.type === "move" || intent.type === "accept") {
      Promise.resolve().then(() => ({})).then((focus) => {
        if (intent.type === "move")
          move(intent.dir);
        else
          document.querySelector("[data-focused]")?.click();
      });
    }
  });
}
function watchDownloads() {
  const paint = () => {
    const active = state.downloads.filter((item) => item.status === "downloading" || item.status === "queued").length;
    if (downloadChip)
      downloadChip.textContent = active ? `${active} downloading` : `${state.downloads.length} downloads`;
  };
  onDownloadEvent((item) => {
    const index = state.downloads.findIndex((entry) => entry.id === item.id);
    if (index >= 0)
      state.downloads[index] = item;
    else
      state.downloads.push(item);
    paint();
    if (item.status === "done")
      toast(`${item.title || item.filename} finished`, "good");
    if (item.status === "error")
      toast(`${item.title || item.filename}: ${item.error ?? "failed"}`, "error");
  });
  onToast((payload) => toast(payload.message, payload.level === "warn" ? "info" : payload.level));
}
async function boot() {
  const app = document.getElementById("app");
  if (!app)
    throw new Error("#app missing");
  build(app);
  registerScreens();
  watchDownloads();
  routeIntent();
  startInput();
  try {
    const settings = await call("settings.get", undefined);
    state.settings = settings;
    document.documentElement.style.setProperty("--cards", String(settings.ui.cardsPerRow || 6));
    document.documentElement.classList.toggle("reduce-motion", settings.ui.reduceMotion);
  } catch (error) {
    toast(`Settings failed to load: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
  const route = initialRoute();
  await go(route.name, route.params);
  call("forum.status", undefined).then((status) => {
    state.forumReady = status.ready;
    state.forumUser = status.username;
    if (forumChip) {
      forumChip.textContent = status.ready ? `forum: ${status.username ?? "ok"}` : "forum: offline";
      forumChip.classList.toggle("on", status.ready);
      forumChip.classList.toggle("off", !status.ready);
    }
  }).catch(() => {
    if (forumChip)
      forumChip.textContent = "forum: offline";
  });
  call("downloads.list", undefined).then((items) => {
    state.downloads = items;
    const active = items.filter((item) => item.status === "downloading" || item.status === "queued").length;
    if (downloadChip)
      downloadChip.textContent = active ? `${active} downloading` : `${items.length} downloads`;
  }).catch(() => {
    return;
  });
  setInterval(() => {
    if (padChip)
      padChip.textContent = padCount() ? `${padCount()} pad` : "no pad";
  }, 2000);
  document.getElementById("boot")?.classList.add("gone");
}
boot().catch((error) => {
  const boot = document.getElementById("boot");
  if (boot)
    boot.textContent = `RinDeck failed to start: ${error instanceof Error ? error.message : String(error)}`;
});

// scripts/preview/preview.ts
var wanted = new URLSearchParams(location.search).get("view");
if (wanted) {
  setTimeout(() => {
    const tabs = [...document.querySelectorAll("nav.tabs .tab")];
    const labels = ["library", "browse", "downloads", "settings"];
    const index = labels.indexOf(wanted);
    tabs[index]?.click();
  }, 300);
}
