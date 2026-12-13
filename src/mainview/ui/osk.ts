// On-screen keyboard for a controller or TV remote. Physical typing lands in the
// same buffer, so one component serves a couch and a desk.
import { el } from './dom';
import { focusNode, setScroller } from './focus';
import { onIntent } from './input';

const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const ACTIONS = ['Space', 'Back', 'Clear', 'Cancel', 'Search'] as const;
type Action = (typeof ACTIONS)[number];

export interface KeyboardOptions {
  title?: string;
  value?: string;
  onSubmit: (value: string) => void;
  onCancel?: () => void;
}

export function openKeyboard(options: KeyboardOptions): void {
  const panel = el('div', { class: 'osk', role: 'dialog', 'aria-modal': 'true' });
  const display = el('div', { class: 'osk-value' });
  const grid = el('div', { class: 'osk-grid' });
  let value = options.value ?? '';
  let closed = false;

  const paint = (): void => {
    display.textContent = value.length ? value : 'Type or pick letters…';
    display.classList.toggle('empty', value.length === 0);
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    unsubscribe();
    window.removeEventListener('keydown', hardware);
    panel.remove();
    document.body.classList.remove('osk-open');
    setScroller(document.querySelector<HTMLElement>('[data-scroll-main]'));
    focusNode(document.querySelector<HTMLElement>('[data-focus-restore]') ?? null, { scroll: false });
  };

  const submit = (): void => {
    const text = value.trim();
    if (!text) return;
    close();
    options.onSubmit(text);
  };

  const press = (action: Action): void => {
    if (action === 'Space') value += ' ';
    else if (action === 'Back') value = value.slice(0, -1);
    else if (action === 'Clear') value = '';
    else if (action === 'Cancel') {
      close();
      options.onCancel?.();
      return;
    } else if (action === 'Search') {
      submit();
      return;
    }
    paint();
  };

  const letters = new Map<string, () => void>();
  for (const row of ROWS) {
    const line = el('div', { class: 'osk-row' });
    for (const letter of row) {
      const key = el('button', { class: 'osk-key', type: 'button', 'data-focus': 'on' }, [letter.toUpperCase()]);
      const fn = (): void => {
        value += letter;
        paint();
      };
      letters.set(letter, fn);
      key.addEventListener('click', fn);
      line.append(key);
    }
    grid.append(line);
  }
  const actions = el('div', { class: 'osk-row osk-actions' });
  for (const action of ACTIONS) {
    const key = el(
      'button',
      { class: `osk-key osk-${action.toLowerCase()}`, type: 'button', 'data-focus': 'on' },
      [action === 'Space' ? 'Space' : action],
    );
    key.addEventListener('click', () => press(action));
    actions.append(key);
  }
  grid.append(actions);

  panel.append(
    el('div', { class: 'osk-head' }, [el('span', { class: 'osk-title', text: options.title ?? 'Search' })]),
    display,
    grid,
    el('div', { class: 'osk-hint', text: 'A select · B back · Search submits' }),
  );
  document.body.append(panel);
  // The sheet brings its own button legend, so the app's capsule is redundant
  // while it is up — and the two rows of small type land on the same pixels.
  document.body.classList.add('osk-open');
  paint();

  function hardware(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      submit();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }

  const unsubscribe = onIntent((intent) => {
    if (closed) return;
    if (intent.type === 'key') {
      if (intent.key === ' ') {
        value += ' ';
        paint();
        return;
      }
      if (intent.key.length === 1 && /[\w.\-:'&]/.test(intent.key)) {
        value += intent.key;
        paint();
      }
      return;
    }
    if (intent.type === 'search' || intent.type === 'accept') {
      const node = panel.querySelector<HTMLElement>('[data-focused]');
      if (node) node.click();
      else submit();
    }
  });

  window.addEventListener('keydown', hardware);
  setScroller(null);
  const first = grid.querySelector<HTMLElement>('[data-focus]');
  if (first) focusNode(first, { scroll: false });
  else letters.clear();
}
