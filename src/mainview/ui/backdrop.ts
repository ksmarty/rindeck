// The ambient artwork behind the whole app: the focused poster's cover, blown
// up, blurred and darkened, the way tvOS paints its background.
//
// The blur is baked rather than filtered. The cover is decoded into a 48x27
// canvas and stretched back over the viewport, which is a blur for free — and,
// more importantly, one that survives the html2canvas pass liquid-glass-js
// uses for its backdrop (that pass ignores CSS `filter`).
const GRID_W = 48;
const GRID_H = 27;
const CROSSFADE_MS = 420;

interface Layer {
  node: HTMLElement;
  active: boolean;
}

let layers: Layer[] = [];
let current: string | null = null;
let token = 0;

export function mountBackdrop(host: HTMLElement): void {
  host.replaceChildren();
  layers = [];
  for (let i = 0; i < 2; i += 1) {
    const node = document.createElement('div');
    node.className = 'ambient-layer';
    host.append(node);
    layers.push({ node, active: i === 0 });
  }
  layers[0]!.node.classList.add('on');
  current = null;
}

/** Paints a cover as the background. Pass null to fall back to the gradient. */
export function setAmbient(url: string | null): void {
  if (layers.length === 0) return;
  const clean = url?.trim() || null;
  if (clean === current) return;
  current = clean;
  const mine = ++token;

  if (!clean) {
    paint(layers[0]!, null);
    fadeTo(0);
    return;
  }

  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.decoding = 'async';
  image.addEventListener('load', () => {
    if (mine !== token) return; // a newer cover won the race
    paint(layers[1]!, downscale(image));
    fadeTo(1);
  });
  image.addEventListener('error', () => {
    // A dead cover URL is not a reason to blank the screen; keep what is there.
  });
  image.src = clean;
}

function downscale(image: HTMLImageElement): string {
  const canvas = document.createElement('canvas');
  canvas.width = GRID_W;
  canvas.height = GRID_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return image.src;
  ctx.drawImage(image, 0, 0, GRID_W, GRID_H);
  try {
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return image.src;
  }
}

function paint(layer: Layer, source: string | null): void {
  if (source) layer.node.style.setProperty('--art', `url("${source}")`);
  else layer.node.style.removeProperty('--art');
  layer.node.classList.toggle('has-art', Boolean(source));
}

function fadeTo(index: number): void {
  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i]!;
    const on = i === index;
    if (on !== layer.active) {
      layer.active = on;
      layer.node.classList.toggle('on', on);
    }
  }
  // The layer that just faded out gives up its paint after the crossfade, so
  // its stale cover cannot flash back on the next swap.
  const stale = layers[index === 0 ? 1 : 0]!;
  window.setTimeout(() => {
    if (!stale.active) paint(stale, null);
  }, CROSSFADE_MS);
}

/** Reads the cover a focused element is showing, if it has one. */
export function ambientFromElement(node: Element | null): string | null {
  if (!node) return null;
  const poster = node.matches('.poster') ? node : node.querySelector('.poster');
  const raw = (poster as HTMLElement | null)?.style.getPropertyValue('--cover').trim();
  if (!raw) return null;
  const match = /url\((['"]?)(.*?)\1\)/.exec(raw);
  return match?.[2] ?? null;
}
