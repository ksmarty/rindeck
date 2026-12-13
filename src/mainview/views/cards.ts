// Poster card, shared by every grid in the app. Artwork is optional and often
// late: the card paints immediately with the title, and the cover fades in over
// the top when its bytes actually arrive. Nothing here waits on an image.
import type { Artwork } from '../../shared/types';
import { cleanTitle, el } from '../ui/dom';

export interface CardOptions {
  title: string;
  sub?: string;
  badge?: string;
  important?: boolean;
  art?: Artwork | null;
  onActivate: () => void;
  onAlt?: () => void;
}

// Covers are painted by a background layer rather than an <img>: the browser
// starts drawing the moment the first scanlines decode, so a 12-card wall on a
// slow CDN shows thumbnails progressively instead of twelve black rectangles.
function paintCover(poster: HTMLElement, cover: string): void {
  if (!poster.querySelector('.art')) poster.prepend(el('div', { class: 'art' }));
  poster.style.setProperty('--cover', `url("${cover}")`);
  const probe = new Image();
  probe.decoding = 'async';
  probe.addEventListener('load', () => {
    poster.classList.add('has-art');
    poster.querySelector('.fallback')?.remove();
  });
  probe.addEventListener('error', () => {
    poster.classList.remove('has-art');
    poster.style.removeProperty('--cover');
  });
  probe.src = cover;
}

export function posterCard(options: CardOptions): HTMLElement {
  const title = cleanTitle(options.title) || options.title;
  const poster = el('div', { class: 'poster' });

  // The title is painted onto the poster itself, not only below it: covers fail
  // (missing asset, throttled CDN) and a four-metre TV must never show a
  // nameless black rectangle.
  poster.append(el('div', { class: 'scrim' }), el('div', { class: 'fallback' }, [title]));

  if (options.badge) {
    poster.append(el('span', { class: `badge${options.important ? ' important' : ''}`, text: options.badge }));
  }

  const card = el('button', { class: 'card', type: 'button', 'data-focus': 'on' }, [
    poster,
    el('div', { class: 'label', text: title }),
    options.sub ? el('div', { class: 'sub', text: options.sub }) : null,
  ]);

  if (options.art?.cover) paintCover(poster, options.art.cover);

  card.addEventListener('click', () => options.onActivate());
  // Long-press / Y would be nicer, but a right-click from a keyboard-less TV is
  // never seen: the alt action is bound to the 'action' intent by the view.
  if (options.onAlt) card.addEventListener('auxclick', (event) => event.preventDefault());
  card.dataset['alt'] = options.onAlt ? '1' : '';
  if (options.onAlt) {
    card.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      options.onAlt?.();
    });
  }
  return card;
}

/** Attaches a cover to a card that was already built without one. */
export function setCardArt(card: HTMLElement, art: Artwork | null): void {
  const poster = card.querySelector<HTMLElement>('.poster');
  if (!poster || !art?.cover) return;
  paintCover(poster, art.cover);
}

export function skeletonRow(count: number): HTMLElement {
  const row = el('div', { class: 'row' });
  for (let i = 0; i < count; i += 1) row.append(el('div', { class: 'skeleton' }));
  return row;
}
