// One input bus for gamepad and keyboard. The app never reads device state
// directly: views subscribe to these intents, which keeps focus logic identical
// whether the user is on a TV remote, a controller, or a keyboard in a debugger.
export type Intent =
  | { type: 'move'; dir: 'up' | 'down' | 'left' | 'right' }
  | { type: 'accept' }
  | { type: 'back' }
  | { type: 'menu' }
  | { type: 'action' } // X / F2 — context action (ask the agent)
  | { type: 'page'; delta: 1 | -1 } // bumpers / Q,E / PageUp,PageDown
  | { type: 'search' } // Y / F3 — jump to search
  | { type: 'info' } // Start / F1 — help overlay
  | { type: 'key'; key: string };

type Listener = (intent: Intent) => void;

const listeners = new Set<Listener>();
export function onIntent(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit(intent: Intent): void {
  for (const fn of [...listeners]) fn(intent);
}

// Gamepad repeat: a held direction fires once immediately, then after a delay,
// then at a steady rate. Without the delay a light tap scrolls three cards.
const INITIAL_DELAY_MS = 340;
const REPEAT_MS = 120;
const DEADZONE = 0.6;

interface Held {
  since: number;
  last: number;
  fired: boolean;
}

const held = new Map<string, Held>();
const BUTTON_ACTIONS: Record<number, Intent> = {
  0: { type: 'accept' },
  1: { type: 'back' },
  2: { type: 'action' },
  3: { type: 'search' },
  4: { type: 'page', delta: -1 },
  5: { type: 'page', delta: 1 },
  6: { type: 'page', delta: -1 },
  7: { type: 'page', delta: 1 },
  8: { type: 'back' },
  9: { type: 'menu' },
  12: { type: 'move', dir: 'up' },
  13: { type: 'move', dir: 'down' },
  14: { type: 'move', dir: 'left' },
  15: { type: 'move', dir: 'right' },
};

let raf = 0;
let running = false;

function pressed(now: number, key: string, isDown: boolean): void {
  const state = held.get(key);
  if (!isDown) {
    held.delete(key);
    return;
  }
  if (!state) {
    held.set(key, { since: now, last: now, fired: true });
    const intent = repeatable(key);
    if (intent) emit(intent);
    return;
  }
  const elapsed = now - state.since;
  if (elapsed < INITIAL_DELAY_MS) return;
  if (now - state.last < REPEAT_MS) return;
  state.last = now;
  const intent = repeatable(key);
  if (intent) emit(intent);
}

function repeatable(key: string): Intent | null {
  if (key.startsWith('pad:')) return BUTTON_ACTIONS[Number(key.slice(4))] ?? null;
  if (key.startsWith('stick:')) return { type: 'move', dir: key.slice(6) as 'up' | 'down' | 'left' | 'right' };
  return null;
}

function poll(now: number): void {
  const pads = navigator.getGamepads?.() ?? [];
  const seen = new Set<string>();
  for (const pad of pads) {
    if (!pad?.connected) continue;
    pad.buttons.forEach((button, index) => {
      // Analog triggers report a value; treat them as digital past halfway.
      const down = button.pressed || button.value > 0.5;
      if (!down) return;
      const key = `pad:${index}`;
      seen.add(key);
      pressed(now, key, true);
    });
    const [x = 0, y = 0] = pad.axes;
    if (Math.abs(x) > DEADZONE) {
      const key = `stick:${x > 0 ? 'right' : 'left'}`;
      seen.add(key);
      pressed(now, key, true);
    }
    if (Math.abs(y) > DEADZONE) {
      const key = `stick:${y > 0 ? 'down' : 'up'}`;
      seen.add(key);
      pressed(now, key, true);
    }
  }
  for (const key of [...held.keys()]) {
    if (!seen.has(key)) held.delete(key);
  }
  raf = requestAnimationFrame(poll);
}

export function startInput(): void {
  if (running) return;
  running = true;
  raf = requestAnimationFrame(poll);

  window.addEventListener('keydown', (event) => {
    // Text fields keep their own keys; only Escape is stolen back.
    const target = event.target as HTMLElement | null;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
      if (event.key !== 'Escape') return;
    }
    const intent = keyboardIntent(event);
    if (!intent) return;
    event.preventDefault();
    emit(intent);
  });

  window.addEventListener('gamepadconnected', (event) => {
    const pad = event.gamepad;
    emit({ type: 'key', key: `connected:${pad.id}` });
  });
}

export function stopInput(): void {
  running = false;
  cancelAnimationFrame(raf);
}

function keyboardIntent(event: KeyboardEvent): Intent | null {
  if (event.metaKey || event.ctrlKey) return null;
  switch (event.key) {
    case 'ArrowUp':
      return { type: 'move', dir: 'up' };
    case 'ArrowDown':
      return { type: 'move', dir: 'down' };
    case 'ArrowLeft':
      return { type: 'move', dir: 'left' };
    case 'ArrowRight':
      return { type: 'move', dir: 'right' };
    case 'Enter':
      return { type: 'accept' };
    case 'Escape':
    case 'Backspace':
      return { type: 'back' };
    case 'F1':
      return { type: 'info' };
    case 'F2':
      return { type: 'action' };
    case 'F3':
      return { type: 'search' };
    case 'Tab':
      return { type: 'page', delta: event.shiftKey ? -1 : 1 };
    case ' ':
      return { type: 'accept' };
    default:
      if (event.key.length === 1) return { type: 'key', key: event.key };
      return null;
  }
}

export function padCount(): number {
  return (navigator.getGamepads?.() ?? []).filter((pad) => pad?.connected).length;
}
