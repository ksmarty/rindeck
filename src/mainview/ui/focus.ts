// Spatial focus for a TV: no tab order to maintain, no mouse required. Any
// element with [data-focus] is a stop; moving picks the nearest stop in the
// pressed direction by rectangle geometry, so laying views out with CSS is the
// only thing that defines navigation.
const FOCUSABLE = '[data-focus]:not([data-focus="off"]):not([disabled])';

let current: HTMLElement | null = null;
let scroller: HTMLElement | null = null;

export function setScroller(node: HTMLElement | null): void {
  scroller = node;
}

export function focusables(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(isVisible);
}

function isVisible(node: HTMLElement): boolean {
  if (node.hasAttribute('hidden')) return false;
  const rect = node.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  const style = getComputedStyle(node);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
}

export function focused(): HTMLElement | null {
  return current;
}

export function focusNode(node: HTMLElement | null, options: { scroll?: boolean } = {}): void {
  if (!node) return;
  if (current && current !== node) current.removeAttribute('data-focused');
  current = node;
  node.setAttribute('data-focused', 'true');
  if (options.scroll !== false) scrollIntoView(node);
  // The ambient backdrop paints the focused poster's cover, so every focus
  // move is a page-behind-glass change. Listeners do their own batching.
  window.dispatchEvent(new CustomEvent('rindeck:focus', { detail: { node } }));
}

/** Focus the first stop inside `root`, or keep the current one if it is still
 *  in there. Containment matters: the nav rail is the first stop in the
 *  document, so a global fallback hands it focus from under a screen. */
export function focusFirst(root: ParentNode = document): void {
  if (current && current.isConnected && isVisible(current) && root instanceof Node && root.contains(current)) {
    focusNode(current);
    return;
  }
  const [first] = focusables(root);
  if (first) focusNode(first);
}

export function focusSelector(selector: string): void {
  const node = document.querySelector<HTMLElement>(selector);
  if (node) focusNode(node);
}

function scrollIntoView(node: HTMLElement): void {
  const scrollerRect = scroller?.getBoundingClientRect();
  const rect = node.getBoundingClientRect();
  if (!scrollerRect) {
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return;
  }
  // Horizontal carousels inside the page scroll themselves; the page scrolls
  // vertically so a focused card is never half-hidden behind the top bar.
  const parent = node.closest<HTMLElement>('[data-scroll-x]');
  if (parent) {
    const prev = parent.getBoundingClientRect();
    const left = rect.left - prev.left;
    if (left < 0) parent.scrollLeft += left - 24;
    else if (left + rect.width > prev.width) parent.scrollLeft += left + rect.width - prev.width + 24;
  }
  // The offset is the chrome above the page, read from CSS rather than
  // assumed: a fixed 96 px left the first row's focus ring under the top bar
  // on a 1080p screen.
  const pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--u')) * 1.5;
  const top = rect.top - scrollerRect.top;
  const bottom = rect.bottom - scrollerRect.top;
  if (top < pad) scroller!.scrollTop += top - pad;
  else if (bottom > scrollerRect.height - pad / 2) scroller!.scrollTop += bottom - scrollerRect.height + pad / 2;
}

export function move(dir: 'up' | 'down' | 'left' | 'right'): boolean {
  const all = focusables();
  if (!all.length) return false;
  if (!current || !current.isConnected) {
    const [first] = focusables(scroller ?? document);
    focusNode(first ?? all[0]!, { scroll: false });
    return true;
  }
  const from = current.getBoundingClientRect();
  const cx = from.left + from.width / 2;
  const cy = from.top + from.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  let aligned: HTMLElement | null = null;
  let alignedScore = Infinity;
  for (const node of all) {
    if (node === current) continue;
    const rect = node.getBoundingClientRect();
    const nx = rect.left + rect.width / 2;
    const ny = rect.top + rect.height / 2;
    const dx = nx - cx;
    const dy = ny - cy;
    let primary: number;
    let secondary: number;
    // True while the stop sits in the same horizontal band (left/right) or the
    // same vertical column (up/down). A shelf of filter chips just above a
    // card row overlaps none of them, so it must never outbid the next card.
    let overlap: boolean;
    if (dir === 'left') {
      if (dx > -4) continue;
      primary = -dx;
      secondary = Math.max(0, Math.abs(dy) - (from.height + rect.height) / 2);
      overlap = Math.min(from.bottom, rect.bottom) - Math.max(from.top, rect.top) > 0;
    } else if (dir === 'right') {
      if (dx < 4) continue;
      primary = dx;
      secondary = Math.max(0, Math.abs(dy) - (from.height + rect.height) / 2);
      overlap = Math.min(from.bottom, rect.bottom) - Math.max(from.top, rect.top) > 0;
    } else if (dir === 'up') {
      if (dy > -4) continue;
      primary = -dy;
      secondary = Math.max(0, Math.abs(dx) - (from.width + rect.width) / 2);
      overlap = Math.min(from.right, rect.right) - Math.max(from.left, rect.left) > 0;
    } else {
      if (dy < 4) continue;
      primary = dy;
      secondary = Math.max(0, Math.abs(dx) - (from.width + rect.width) / 2);
      overlap = Math.min(from.right, rect.right) - Math.max(from.left, rect.left) > 0;
    }
    // A stop directly in line always wins over a nearer one off to the side.
    const score = primary + secondary * 2.6;
    if (overlap && score < alignedScore) {
      alignedScore = score;
      aligned = node;
    }
    if (score < bestScore) {
      bestScore = score;
      best = node;
    }
  }
  // Same-band stops win; cross-band ones are the fallback when a row ends.
  const target = aligned ?? best;
  if (!target) return false;
  focusNode(target);
  return true;
}

/** Rows and grids call this after rendering so focus never lands on a ghost.
 *  Scoped to the scroll box: the chrome is not a fallback for a screen that
 *  has nothing to focus yet. */
export function ensureFocus(): void {
  if (current && current.isConnected && isVisible(current)) return;
  const [first] = focusables(scroller ?? document);
  if (first) focusNode(first, { scroll: false });
  else current = null;
}
