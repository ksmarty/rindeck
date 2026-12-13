// Poster card, shared by every grid in the app. Artwork arrives asynchronously
// so the card renders instantly with a fallback and swaps in the cover later.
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

export function posterCard(options: CardOptions): HTMLElement {
  const title = cleanTitle(options.title) || options.title;
  const poster = el('div', { class: 'poster' });

  // The title is painted onto the poster itself, not only below it: covers fail
  // (missing asset, unsupported codec) and a four-metre TV must never show a
  // nameless black rectangle.
  if (options.art?.cover) {
    const img = el('img', { src: options.art.cover, alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => {
      img.remove();
      poster.classList.remove('has-art');
    });
    img.addEventListener('load', () => poster.classList.add('has-art'));
    poster.append(img);
  }
  poster.append(el('div', { class: 'scrim' }), el('div', { class: 'fallback' }, [title]));

  if (options.badge) {
    poster.append(el('span', { class: `badge${options.important ? ' important' : ''}`, text: options.badge }));
  }

  const card = el('button', { class: 'card', type: 'button', 'data-focus': 'on' }, [
    poster,
    el('div', { class: 'label', text: title }),
    options.sub ? el('div', { class: 'sub', text: options.sub }) : null,
  ]);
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

export function skeletonRow(count: number): HTMLElement {
  const row = el('div', { class: 'row' });
  for (let i = 0; i < count; i += 1) row.append(el('div', { class: 'skeleton' }));
  return row;
}
