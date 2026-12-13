// Download queue bridge: keeps the downloader's state file under appData and
// forwards its events to the renderer, where the TV UI shows progress bars.
import { DownloadManager } from '../core/net/downloader.js';
import type { DownloadItem } from '../shared/types.ts';

type Forward = (event: string, payload: unknown) => void;

export class DownloadService {
  readonly manager: DownloadManager;
  private readonly forward: Forward;

  constructor(opts: { stateFile: string; defaultDir: string; forward: Forward }) {
    this.forward = opts.forward;
    this.manager = new DownloadManager({
      stateFile: opts.stateFile,
      defaultDir: opts.defaultDir,
      maxConcurrency: 2,
    });
    for (const event of ['added', 'progress', 'done', 'paused', 'error', 'removed', 'log'] as const) {
      this.manager.on(event, (payload: unknown) => this.forward(event, payload));
    }
  }

  setDefaultDir(dir: string): void {
    this.manager.defaultDir = dir;
  }

  list(): DownloadItem[] {
    return this.manager.list() as DownloadItem[];
  }

  add(input: { url: string; filename?: string | null; dir?: string | null; title?: string; referer?: string | null; headers?: Record<string, string>; topicId?: number | null }): DownloadItem {
    return this.manager.add(input) as DownloadItem;
  }

  action(id: string, action: 'pause' | 'resume' | 'retry' | 'cancel' | 'remove'): { ok: boolean; item?: DownloadItem; error?: string } {
    const manager = this.manager as unknown as Record<string, (arg: string) => DownloadItem>;
    const item = this.manager.get(id);
    if (!item) return { ok: false, error: `unknown download ${id}` };
    try {
      if (action === 'pause') manager['pause'](id);
      else if (action === 'resume') manager['resume'](id);
      else if (action === 'retry') manager['retry'](id);
      else if (action === 'cancel' || action === 'remove') manager['remove'](id);
      else return { ok: false, error: `unsupported action ${action}` };
      return { ok: true, item: this.manager.get(id) ?? undefined };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  shutdown(): Promise<void> {
    return this.manager.shutdown();
  }
}
