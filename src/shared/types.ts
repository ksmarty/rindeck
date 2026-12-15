// Domain types shared by the Bun main process and the webview.
// Kept dependency-free: both sides import this file, and the bundler inlines it.

export type SectionId = number;

export interface ForumRef {
  id: number;
  name: string;
  description?: string;
  topics?: number;
  posts?: number;
  subforums?: ForumRef[];
}

export interface ForumCategory {
  name: string;
  forums: ForumRef[];
}

export interface Artwork {
  appid: number | null;
  name: string;
  cover: string | null;
  wide: string | null;
  hero: string | null;
  logo: string | null;
  score: number;
}

export interface Topic {
  id: number;
  forumId: number | null;
  title: string;
  label: string;
  url: string;
  author: string;
  replies: number | null;
  views: number | null;
  posted: string;
  lastPostDate: string;
  sticky: boolean;
  art?: Artwork | null;
}

export interface TopicPage {
  topics: Topic[];
  forumName: string;
  forumId: number | null;
  start: number;
  total: number | null;
  perPage?: number;
  pagination?: { current: number; total: number };
  query?: string;
  art?: Record<string, Artwork | null>;
}

export interface PostLink {
  url: string;
  text: string;
  kind: string;
  service: string;
  hidden?: boolean;
}

export interface Post {
  id: number | null;
  author: string;
  posted: string;
  subject: string;
  text: string;
  links: PostLink[];
}

export interface TopicDetail {
  id: number;
  forumId: number | null;
  title: string;
  label: string;
  url: string;
  posts: Post[];
  art?: Artwork | null;
}

export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'done' | 'error' | 'cancelled';

export interface DownloadItem {
  id: string;
  url: string;
  title: string;
  filename: string;
  dir: string;
  path?: string;
  status: DownloadStatus;
  received: number;
  total: number | null;
  speed: number;
  etaSeconds: number | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AgentSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxSteps: number;
  /**
   * "auto" starts with native tool_calls and degrades to the text protocol when
   * the endpoint rejects a tool round-trip. "text" skips that first failure.
   */
  toolMode: 'auto' | 'native' | 'text';
}

export interface ForumSettings {
  username: string;
  password: string;
}

export interface UiSettings {
  fullscreen: boolean;
  cardsPerRow: number;
  reduceMotion: boolean;
  theme: 'rin' | 'noir';
}

export interface ArtSettings {
  /**
   * SteamGridDB key, used only when the Steam store has no cover for a title.
   * Kept in the local settings file, never in the repository.
   */
  steamGridDbKey: string;
}

export interface Settings {
  installDir: string;
  libraryDirs: string[];
  agent: AgentSettings;
  forum: ForumSettings;
  art: ArtSettings;
  ui: UiSettings;
  steam: {
    /** Register every finished download as a non-Steam shortcut. */
    addShortcut: boolean;
    /** Fallback shortcut name when the download has no usable title. */
    shortcutName: string;
    /** Manual Steam install path, for portable installs. */
    rootOverride: string | null;
  };
  lastForumId: number;
}

export interface SteamStatusView {
  installed: boolean;
  root: string | null;
  account: string | null;
  shortcutsFile: string | null;
  shortcutCount: number;
  error?: string;
}

export interface InstalledGame {
  name: string;
  path: string;
  folder: string;
  executable: string | null;
  sizeBytes: number;
  modified: string;
}

export interface AgentNote {
  type: 'note' | 'step' | 'tool' | 'result' | 'done' | 'error';
  message?: string;
  name?: string;
  args?: unknown;
  detail?: string;
  step?: number;
}

export interface AgentResult {
  ok: boolean;
  text: string;
  steps: number;
  error?: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
}

/** One line of agent progress pushed to the UI as it happens. */
export type AgentEvent = {
  type: 'thinking' | 'note' | 'tool' | 'toolResult' | 'answer' | 'done' | 'error' | 'log' | 'cancelled';
  step?: number;
  name?: string;
  text?: string;
  message?: string;
  args?: unknown;
};

export interface ResolvedSource {
  url: string;
  kind: string;
  service: string;
  text?: string;
  direct?: boolean;
  filename?: string | null;
  size?: number | null;
  contentType?: string | null;
  needsBrowser?: boolean;
  note?: string;
}

export interface PasteResult {
  ok: boolean;
  via: 'http' | 'webview' | 'manual' | 'cache';
  text: string;
  links: PostLink[];
  error?: string;
  needsUserAction?: boolean;
}
