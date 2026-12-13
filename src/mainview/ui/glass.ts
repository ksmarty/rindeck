// Frosted chrome, the way tvOS draws it: each panel refracts and tints a
// downscaled capture of the ambient artwork behind it.
//
// liquid-glass-js renders with WebGL and reads its backdrop from a snapshot of
// the page (html2canvas). That snapshot is expensive, so nothing here runs per
// frame: a panel is captured once when it mounts, then again only when the
// caller says the page behind it changed (view switch, focus settle, resize).
import { Container } from '../vendor/liquid-glass/container.js';

export type GlassShape = 'rounded' | 'pill';

export interface GlassOptions {
  shape?: GlassShape;
  /** Corner radius in CSS pixels. A pill ignores this and uses half its height. */
  radius?: number;
  /** 0..1 white wash laid over the refracted backdrop. */
  tint?: number;
}

interface Mounted {
  container: Container;
  host: HTMLElement;
}

const MOUNTED = new Map<HTMLElement, Mounted>();

let backdrop: HTMLElement | null = null;
let captureSource: Container | null = null;
let pending = 0;
let lastCapture = 0;
let capturing = false;

// A capture costs 100-300 ms at half scale, so it is rate limited and batched:
// ten focus moves in a row collapse into one snapshot.
const MIN_INTERVAL_MS = 220;

export function setGlassBackdrop(node: HTMLElement | null): void {
  backdrop = node;
}

let support: boolean | null = null;

/** WebGL2 is what the shader needs; without it the panels stay plain CSS. */
export function glassSupported(): boolean {
  if (support !== null) return support;
  try {
    const probe = document.createElement('canvas');
    support = Boolean(probe.getContext('webgl2'));
  } catch {
    support = false;
  }
  return support;
}

/**
 * Wraps a panel in a glass container. The host element keeps its own class,
 * padding and children; the wrapper only provides the shader behind it.
 */
export function mountGlass(host: HTMLElement, options: GlassOptions = {}): void {
  if (MOUNTED.has(host) || !host.parentElement) return;

  const shape: GlassShape = options.shape ?? 'rounded';

  // No WebGL2: the panel keeps a frosted CSS fill instead of a shader, so the
  // chrome still groups visually on a machine without a GPU.
  if (!glassSupported()) {
    host.classList.add('glass-host', 'glass-static');
    if (shape === 'pill') host.classList.add('glass-pill');
    return;
  }

  const container = new Container({
    type: shape === 'pill' ? 'pill' : 'rounded',
    borderRadius: options.radius ?? 26,
    tintOpacity: options.tint ?? 0.14,
  });

  const wrapper = container.element;
  wrapper.classList.add('glass-shell', `glass-${shape}`);
  host.parentElement.insertBefore(wrapper, host);
  wrapper.append(host);
  host.classList.add('glass-host');

  MOUNTED.set(host, { container, host });
  // capturePageSnapshot is an instance method, not a static: the snapshot has
  // to be taken through a live container.
  captureSource ??= container;

  // The element has to be laid out before its size can be measured, and the
  // library measures on a frame callback — doing it again here is what makes
  // the first paint correct rather than 0x0.
  requestAnimationFrame(() => {
    container.updateSizeFromDOM();
    refreshGlass(0);
  });
}

/** Schedules a backdrop capture. Multiple calls inside the window collapse. */
export function refreshGlass(delay = 90): void {
  if (MOUNTED.size === 0 || !glassSupported()) return;
  window.clearTimeout(pending);
  const notBefore = Math.max(0, lastCapture + MIN_INTERVAL_MS - performance.now());
  pending = window.setTimeout(captureNow, Math.max(delay, notBefore));
}

function captureNow(): void {
  if (capturing) {
    // A capture is already in flight; queue one more behind it rather than
    // stacking a second html2canvas pass on the main thread.
    pending = window.setTimeout(captureNow, MIN_INTERVAL_MS);
    return;
  }
  const root = backdrop?.isConnected ? backdrop : document.body;
  const source = captureSource;
  if (!source) return;
  capturing = true;
  lastCapture = performance.now();
  void source.capturePageSnapshot(root, 0.5)
    .then(() => {
      for (const mount of MOUNTED.values()) mount.container.updateSnapshot();
    })
    .catch(() => {
      // A failed capture leaves the last frame on screen. Chrome panels going
      // stale for one view change is invisible; throwing is not.
    })
    .finally(() => {
      capturing = false;
    });
}

/** Re-measures every panel. Call on resize, after fonts load, on rotation. */
export function resizeGlass(): void {
  for (const mount of MOUNTED.values()) mount.container.updateSizeFromDOM();
  refreshGlass(0);
}

export function glassMountCount(): number {
  return MOUNTED.size;
}

if (typeof window !== 'undefined') {
  let resizeTimer: number | undefined;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resizeGlass, 160);
  });
}
