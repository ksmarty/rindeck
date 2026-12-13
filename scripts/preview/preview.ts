// Static preview entry: the real renderer, with the electrobun bridge mocked.
// Bundled by `bun run preview:build` into .preview/main.js.
import '../../src/mainview/index.ts';

// ?view=settings opens a screen directly, which is how the screens get
// screenshotted without a controller in hand.
const wanted = new URLSearchParams(location.search).get('view');
if (wanted) {
  setTimeout(() => {
    const tabs = [...document.querySelectorAll('nav.tabs .tab')];
    const labels = ['library', 'browse', 'downloads', 'settings'];
    const index = labels.indexOf(wanted);
    (tabs[index] as HTMLElement | undefined)?.click();
  }, 300);
}
