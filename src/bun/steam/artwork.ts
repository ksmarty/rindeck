// Steam library artwork for a non-Steam shortcut. Steam looks for fixed file
// names in userdata/<account>/config/grid, so the job is: fetch each source
// image and save it under the name Steam expects for this appid.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface ArtworkUrls {
  cover?: string | null;
  header?: string | null;
  hero?: string | null;
  logo?: string | null;
}

export interface ArtworkResult {
  written: string[];
  failed: Array<{ slot: string; error: string }>;
}

const SLOTS: Array<{ slot: keyof ArtworkUrls; suffix: string }> = [
  { slot: 'cover', suffix: '_grid.jpg' },
  { slot: 'header', suffix: '.jpg' },
  { slot: 'hero', suffix: '_hero.jpg' },
  { slot: 'logo', suffix: '_logo.png' },
];

const MAX_BYTES = 16 * 1024 * 1024;

/**
 * Downloads the four grid images for a shortcut. Every slot is independent:
 * a missing hero must not stop the portrait capsule from landing, because the
 * portrait is the one Steam shows in the library shelf.
 */
export async function installArtwork(options: {
  gridDir: string;
  appid: number;
  urls: ArtworkUrls;
  fetchImpl?: typeof fetch;
}): Promise<ArtworkResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  await mkdir(options.gridDir, { recursive: true });
  const written: string[] = [];
  const failed: Array<{ slot: string; error: string }> = [];

  for (const { slot, suffix } of SLOTS) {
    const url = options.urls[slot];
    if (!url) continue;
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length) throw new Error('empty image');
      if (bytes.length > MAX_BYTES) throw new Error(`${bytes.length} bytes is too large for a grid image`);
      const name = `${options.appid}${suffix}`;
      await writeFile(join(options.gridDir, name), bytes);
      written.push(name);
    } catch (error) {
      failed.push({ slot, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { written, failed };
}

/** Removes the artwork files for one appid, leaving other games' images alone. */
export async function removeArtwork(gridDir: string, appid: number, rm: (path: string) => Promise<void>): Promise<void> {
  for (const { suffix } of SLOTS) {
    try {
      await rm(join(gridDir, `${appid}${suffix}`));
    } catch {
      // Absent is the expected case for most games; nothing to report.
    }
  }
}
