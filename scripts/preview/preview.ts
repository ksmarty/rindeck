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
