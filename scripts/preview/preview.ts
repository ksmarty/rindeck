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
if (wanted) {
  setTimeout(() => {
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
    }
  }, 300);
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
