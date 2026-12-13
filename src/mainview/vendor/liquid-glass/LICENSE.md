# Liquid Glass JS

Vendored from [dashersw/liquid-glass-js](https://github.com/dashersw/liquid-glass-js),
MIT licensed, at commit `main` (1 commit, fetched 2026-12-13).

Files: `container.js`, `button.js`, `glass.css`.

Patched, and nothing else changed:

- `container.js` — converted to an ES module, `html2canvas` imported from the
  package instead of the global scope, `Button` injected via
  `setButtonClass()` so the two modules do not form an import cycle,
  `capturePageSnapshot(root, scale)` takes a backdrop root and a capture scale
  (a 1920×1080 capture of the whole document is too slow to repeat), and the
  two `console.log` calls in the capture path were dropped.
- `button.js` — converted to an ES module, imports `Container` explicitly, and
  registers itself with the container at load time.

MIT license, as the upstream repository ships it:

```
MIT License

Copyright (c) 2025 dashersw

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
