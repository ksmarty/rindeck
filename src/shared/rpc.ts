// RPC contract. The webview calls `requests`; the Bun side pushes the
// `messages` entries below. Both sides import these types, so a mismatch is a
// type error instead of a silent no-op.
import type { defineElectrobunRPC } from 'electrobun/rpc';
import type {
  AgentResult,
  AgentEvent,
  Artwork,
  DownloadItem,
  ForumCategory,
  InstalledGame,
  Settings,
  SteamStatusView,
  TopicDetail,
  TopicPage,
} from './types.ts';

export type AppRPC = {
  bun: {
    requests: {
      'settings.get': { params: void; response: Settings };
      'settings.save': { params: Partial<Settings>; response: Settings };
      'forum.forums': { params: void; response: { categories: ForumCategory[] } };
      'forum.login': { params: { username?: string; password?: string }; response: { ok: boolean; username: string | null; error?: string } };
      'forum.status': { params: void; response: { ready: boolean; username: string | null; error?: string } };
      'forum.topics': { params: { forumId: number; start?: number }; response: TopicPage };
      'forum.search': { params: { query: string; forumId?: number | null }; response: TopicPage };
      'forum.topic': { params: { topicId: number; forumId?: number | null }; response: TopicDetail };
      'steam.art': { params: { titles: string[] }; response: Record<string, Artwork | null> };
      'steam.status': { params: void; response: SteamStatusView };
      'steam.add': { params: { path?: string | null; name?: string | null }; response: { ok: boolean; appid: number; error?: string } };
      'steam.override': { params: { root: string | null }; response: { ok: boolean } };
      'agent.run': { params: { task: string; context?: Record<string, unknown> }; response: AgentResult };
      'agent.cancel': { params: void; response: { ok: boolean } };
      'agent.models': { params: void; response: { ok: boolean; models: { id: string; name: string }[]; error?: string } };
      'downloads.list': { params: void; response: DownloadItem[] };
      'downloads.action': { params: { id: string; action: 'pause' | 'resume' | 'cancel' | 'remove' }; response: { ok: boolean } };
      'downloads.openFolder': { params: { id?: string }; response: { ok: boolean } };
      'downloads.add': { params: { url: string; filename?: string | null; title?: string }; response: { ok: boolean; id?: string; error?: string } };
      'library.list': { params: void; response: { games: InstalledGame[] } };
      'library.launch': { params: { path: string }; response: { ok: boolean; error?: string } };
      'system.pickFolder': { params: void; response: { path: string | null } };
      'system.openExternal': { params: { url: string }; response: { ok: boolean } };
      'system.fullscreen': { params: { on: boolean }; response: { ok: boolean } };
      'system.info': { params: void; response: { platform: string; version: string; appData: string; canBuild: boolean } };
      'system.quit': { params: void; response: { ok: boolean } };
    };
    messages: {
      'agent.event': AgentEvent;
      'download.event': DownloadItem;
      'app.toast': { level: 'info' | 'warn' | 'error'; message: string };
    };
  };
  webview: {
    requests: Record<string, { params: unknown; response: unknown }>;
    messages: {
      'agent.event': AgentEvent;
      'download.event': DownloadItem;
      'app.toast': { level: 'info' | 'warn' | 'error'; message: string };
    };
  };
};

export type AppRPCFactory = typeof defineElectrobunRPC<AppRPC, 'bun'>;
