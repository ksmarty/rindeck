// Static preview entry: the real renderer, with the electrobun bridge mocked.
// Bundled by `bun run preview:build` into .preview/main.js.
import '../../src/mainview/index.ts';
import { go } from '../../src/mainview/nav.ts';

// ?view=settings opens a screen directly, which is how the screens get
// screenshotted without a controller in hand. ?scroll=bottom jumps to the end of
// the screen, for the sections below the fold in a screenshot.
const params = new URLSearchParams(location.search);
const wanted = params.get('view');
const scroll = params.get('scroll');
const thread = params.get('thread');
const rail = params.get('rail');
if (wanted) {
  setTimeout(
    () => {
      const tabs = [...document.querySelectorAll('nav.tabs .tab')];
      const labels = ['library', 'discover', 'downloads', 'settings'];
      const index = labels.indexOf(wanted);
      (tabs[index] as HTMLElement | undefined)?.click();
      if (scroll === 'bottom') {
        setTimeout(() => {
          for (const node of document.querySelectorAll<HTMLElement>('main, [data-scroll-main]')) {
            node.style.scrollBehavior = 'auto';
            node.scrollTop = node.scrollHeight;
          }
        }, 400);
      } else if (scroll) {
        // ?scroll=<heading text> lands a mid-page section under the camera.
        setTimeout(() => {
          const heading = [...document.querySelectorAll<HTMLElement>('main h2, main h1')].find(
            (node) => node.textContent?.trim().toLowerCase() === scroll.toLowerCase(),
          );
          heading?.scrollIntoView({ block: 'start', behavior: 'instant' });
        }, 400);
      }
    },
    // ?rail=1 focuses the rail first, so the switch has to come after it.
    rail ? 1100 : 300,
  );
}

// ?rail=1 puts focus on the tab rail first, so a tab switch can be driven the
// way a pad drives it — the path where the halo used to stay on Library. The
// rail is focused late because a screen's first paint would otherwise steal it,
// and the switch itself waits for that paint.
if (rail) {
  void import('../../src/mainview/ui/focus.ts').then(({ focusNode }) => {
    setTimeout(() => focusNode(document.querySelector<HTMLElement>('nav.tabs .tab')), 900);
  });
}
// ?thread=<id> opens a forum thread directly, for the two-column layout.
if (thread) {
  setTimeout(() => void go('topic', { topicId: Number(thread), forumId: 22 }), 400);
}

// ?osk=1 raises the on-screen keyboard, which is otherwise only reachable from a
// controller press — it is the largest sheet of glass in the app.
if (params.get('osk')) {
  void import('../../src/mainview/ui/osk.ts').then(({ openKeyboard }) => {
    setTimeout(() => openKeyboard({ title: 'Search the forum', value: 'hollow', onSubmit: () => {} }), 500);
  });
}

// ?zoom=<n> magnifies the render without re-laying it out, so a 1280-wide
// capture can inspect small type at 2-3x. transform, not CSS zoom: zoom halves
// the CSS viewport and drags the whole layout through the narrow media queries.
// Applied late on purpose — the glass containers re-measure their host on a
// frame callback, and a transform already in place would be measured back into
// the canvas as a 2x size.
if (params.get('zoom')) {
  setTimeout(() => {
    const root = document.documentElement;
    root.style.transformOrigin = '0 0';
    root.style.transform = `scale(${params.get('zoom')})`;
  }, 900);
}

// ?probe=1 prints the measured box of the chrome onto the screen, for the
// times a few pixels of misalignment have to be attributed to an element.
if (params.get('probe')) {
  setTimeout(() => {
    const rows: string[] = [];
    for (const sel of ['.topbar', 'nav.tabs', '.glass-shell', '.glass-shell > canvas', '.tab', '.hintbar', '.hintwrap']) {
      const node = document.querySelector<HTMLElement>(sel);
      if (!node) continue;
      const r = node.getBoundingClientRect();
      const cs = getComputedStyle(node);
      rows.push(
        `${sel}  ${Math.round(r.width)}x${Math.round(r.height)} @ ${Math.round(r.left)},${Math.round(r.top)}` +
          `  pad:${cs.padding}  radius:${cs.borderRadius}  attrs:${node.width ?? ''}${node.height ? 'x' + node.height : ''}`,
      );
    }
    const tabs = document.querySelector<HTMLElement>('nav.tabs');
    const canvas = document.querySelector<HTMLCanvasElement>('.glass-shell > canvas');
    rows.push(`tabs.class = ${tabs?.className}`);
    rows.push(
      `canvas = ${canvas ? `${canvas.width}x${canvas.height} css:${getComputedStyle(canvas).width}x${getComputedStyle(canvas).height} bg:${getComputedStyle(canvas).backgroundColor} radius:${getComputedStyle(canvas).borderRadius}` : 'none'}`,
    );
    rows.push(`canvas ctx = ${canvas ? (canvas.getContext('webgl2') ? 'webgl2' : canvas.getContext('webgl') ? 'webgl1' : 'none') : '-'}`);
    rows.push(`canvases on page = ${document.querySelectorAll('canvas').length}`);
    const shell = document.querySelector<HTMLElement>('.glass-shell');
    rows.push(`shell.class = ${shell?.className} bg:${shell ? getComputedStyle(shell).backgroundColor : '-'}`);
    rows.push(`tabs bg = ${tabs ? getComputedStyle(tabs).backgroundColor : '-'}`);
    const box = document.createElement('pre');
    box.textContent = rows.join('\n');
    box.style.cssText =
      'position:fixed;left:0;top:0;z-index:9999;margin:0;padding:8px;background:#000;color:#0f0;font:11px ui-monospace,monospace;white-space:pre;';
    document.body.append(box);
  }, 800);
}

// ?toast=1 raises one toast of each level, to check that the only stacked
// notifications in the app are readable over whatever artwork is on screen.
if (params.get('toast')) {
  void import('../../src/mainview/nav.ts').then(({ toast }) => {
    setTimeout(() => {
      toast('Queued Portal 2 for download', 'good');
      toast('Forum asked for a sign in', 'info');
      toast('Steam file host refused the mirror', 'error');
    }, 500);
  });
}

// ?agent=1 runs the mocked agent so its panel is on screen with real lines in it.
if (params.get('agent')) {
  void import('../../src/mainview/ui/agentPanel.ts').then(({ runAgent }) => {
    setTimeout(() => void runAgent('Get me Portal 2', {}), 60);
  });
}
