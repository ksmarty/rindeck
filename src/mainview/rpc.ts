// The single bridge to the Bun process. Every call in the renderer goes through
// this object, so there is exactly one place where IPC can fail.
import { defineElectrobunRPC } from 'electrobun/rpc';
import { Electroview } from 'electrobun/view';
import type { AppRPC } from '../shared/rpc';
import type { AgentEvent, DownloadItem } from '../shared/types';

export const rpc = defineElectrobunRPC<AppRPC, 'webview'>('webview', {
  maxRequestTime: 240_000,
  handlers: {
    requests: {},
    messages: {
      'agent.event': (event: AgentEvent) => {
        for (const fn of agentListeners) fn(event);
      },
      'download.event': (item: DownloadItem) => {
        for (const fn of downloadListeners) fn(item);
      },
      'app.toast': (payload) => {
        for (const fn of toastListeners) fn(payload);
      },
    },
  },
});

export const view = new Electroview({ rpc });

const agentListeners = new Set<(event: AgentEvent) => void>();
const downloadListeners = new Set<(item: DownloadItem) => void>();
const toastListeners = new Set<(payload: { level: 'info' | 'warn' | 'error'; message: string }) => void>();

export function onAgentEvent(fn: (event: AgentEvent) => void): () => void {
  agentListeners.add(fn);
  return () => agentListeners.delete(fn);
}

export function onDownloadEvent(fn: (item: DownloadItem) => void): () => void {
  downloadListeners.add(fn);
  return () => downloadListeners.delete(fn);
}

export function onToast(fn: (payload: { level: 'info' | 'warn' | 'error'; message: string }) => void): () => void {
  toastListeners.add(fn);
  return () => toastListeners.delete(fn);
}

/** Requests are retried once on transport failure; the surface is idempotent. */
export async function call<K extends keyof AppRPC['bun']['requests']>(
  name: K,
  params: AppRPC['bun']['requests'][K]['params'],
): Promise<AppRPC['bun']['requests'][K]['response']> {
  const request = rpc.request[name] as (arg: unknown) => Promise<unknown>;
  try {
    return (await request(params)) as AppRPC['bun']['requests'][K]['response'];
  } catch (error) {
    await new Promise((resolve) => setTimeout(resolve, 120));
    try {
      return (await request(params)) as AppRPC['bun']['requests'][K]['response'];
    } catch (retryError) {
      throw retryError instanceof Error ? retryError : new Error(String(error));
    }
  }
}
