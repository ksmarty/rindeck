# RinDeck

A TV-first front end for the CS.RIN.RU forum. Search a game, see it as a title
card with real Steam art, and let an embedded agent walk the forum's indirection
— game thread → Steam Content Sharing thread → paste → file host — until it has
a real download queued.

Built with [Electrobun](https://electrobun.dev): Bun in the main process, the
system webview for the UI (WebView2 on Windows), typed RPC in between. No
bundler, no framework, no runtime dependency beyond the electrobun SDK.

---

## Screenshots

|  |  |
|---|---|
| ![Library](docs/screenshots/library.png) | ![Discover](docs/screenshots/discover.png) |
| **Library** — what is installed, launched from the pad | **Discover** — forum search, section chips, sort |
| ![Thread](docs/screenshots/topic.png) | ![Downloads](docs/screenshots/downloads.png) |
| **Thread** — posts parsed, every link already classified | **Downloads** — two at a time, speed, ETA, pause |
| ![Settings](docs/screenshots/settings.png) | |
| **Settings** — install folder, library roots, agent endpoint | |

Captured at 1920×1080, which is the size the layout is designed around. The
portrait tiles are the real Steam `library_600x900` covers, not placeholders.

## What it does

- **Chrome.** One material everywhere: a liquid-glass shell floating over the
  focused cover's blurred artwork. The tab capsule and the hint bar are painted
  by a WebGL shader; every pane, chip, field, key and toast is CSS glass tuned to
  the same values, so nothing reads as a flat dashboard with two glass islands on
  it. Selection is a white pill, focus is an accent ring, and the ambient art
  follows whichever poster holds focus.
- **Browse.** Forum indexes, topic lists and paged topics parsed from the live
  site, with Steam artwork (600×900 cover, 16:9 fallback) resolved per title.
- **Search.** Forum-wide search with title-only matching, plus local filters —
  section, sort by newest / replies / views, and a "hide pinned" switch.
- **Agent download.** Give it a game name. It searches, opens the thread,
  follows the section link into Steam Content Sharing, reads the paste, and
  either queues the file or tells you exactly which click a human has to make.
  Every step streams into the panel as it happens.
- **Downloads.** Resumable, two at a time, with speed and ETA, pause / resume /
  cancel, persisted across restarts, and an "open folder" that works on Windows.
- **Library.** Scans the install directory for executables and launches them,
  so the box can boot straight into a game without a mouse.
- **Steam.** When a download finishes, the app finds the game's exe, writes a
  non-Steam shortcut straight into `shortcuts.vdf`, and installs the Steam
  artwork into the grid folder — so the game shows up in your Steam library with
  a proper portrait tile instead of a blank rectangle.
- **Gamepad.** Full D-pad / stick navigation with spatial focus, A to select,
  B to go back, X for the agent, Y for search, LB/RB for tabs, Start for
  settings. Mouse and keyboard still work everywhere.

## Requirements

**To run the packaged app:** Windows 11 (WebView2 is preinstalled) or Windows 10
with the WebView2 runtime. macOS 14+ and Ubuntu 24.04+ also build.

**To build:** the Hutch CLI that ships with electrobun, plus Bun.

> Builds are host-only. `bunx electrobun build` rejects a cross-OS target, so
> the Windows `.exe` has to be produced on a Windows machine. Nothing in the
> app is platform-specific apart from the paths it resolves at runtime.

## Run it

```bash
# development, with the webview reloading on save
bun run app:dev

# release build into ./build/<env>-<os>-<arch>/
bun run build
```

Both go through `bunx electrobun`, which is the same CLI the CI runners use —
`hutch` only has to be on PATH for `electrobun prepare`, which materialises the
devkit the tsconfig extends (`bunx electrobun prepare`).

First launch opens on Browse with the Steam Content Sharing section selected.
Open Settings (Start, or the gear in the header) and fill in:

- **Install location** — where downloads land and where the library scans.
  Defaults to `Downloads\RinDeck Games`.
- **Forum login** — your CS.RIN.RU username and password. Stored under the app
  data directory in `settings.json`; the session cookie lives in memory.
- **Agent** — endpoint, API key, model. The endpoint and the model id come
  pre-filled for the free OpenCode Go endpoint (`subq-savant-1.4-free`); the
  key is empty by design and has to be pasted in. No credential ships in the
  source, in a release archive or in the history — see
  [Credentials](#credentials).
- **Artwork** — optional SteamGridDB API key. The Steam store lookup covers
  most releases on its own; when it has no match (delisted, renamed or
  non-Steam titles) and a key is set, the cover, wide, hero and logo are pulled
  from SteamGridDB instead. Empty by default; the `STEAMGRIDDB_KEY` environment
  variable is read when the settings field is blank.

## Credentials

Nothing in this repository is a credential. `src/bun/store.ts` defaults the
agent key, the forum username, the forum password and the SteamGridDB key to
empty strings, and
`scripts/live-agent.ts` reads `OPENCODE_KEY`, `RIN_USER` and `RIN_PASS` from
the environment and exits when they are missing. Your own values are typed
into Settings once and kept in the app data directory, outside the tree.

If a key was ever pasted into a source file, rotate it: rewriting history
removes it from every commit, but a value that was pushed is a value that has
been copied, indexed, archived or downloaded. Rotation is what makes the copy
harmless; the rewrite only stops it from happening again.

## Steam

Two separate integrations, both on by default:

**RinDeck itself as a Steam shortcut.** The app is a normal window, so adding it
works the usual way: **Steam → Games → Add a Non-Steam Game → Browse** to the
executable you launch — `RinDeck\bin\launcher.exe` in the bundle, or the one
`RinDeck-Setup.exe` installed. That is how it boots on a TV — Steam Big Picture,
pick RinDeck, controller in hand.

**Downloaded games into Steam.** When a transfer completes, RinDeck:

1. walks the install folder (three levels, skipping `Redist`, `support`,
   `_CommonRedist` and friends) for the largest plausible `.exe`, preferring one
   named like the folder and ignoring installers, crash reporters, Easy
   Anti-Cheat and `unins*`;
2. writes or refreshes the entry in
   `Steam\userdata\<account>\config\shortcuts.vdf` — a binary VDF edited in
   place, with the previous file kept as `shortcuts.vdf.rindeck.bak`;
3. downloads `library_600x900_2x` (or the 16:9 fallback) into
   `...\config\grid\<appid>_grid.jpg`, plus `_hero` and `_logo` when Steam has
   them.

Restart Steam and the game is in the library, playable from Big Picture. If the
automatic pass missed — a launcher buried deeper than three levels, a folder
that is not a game — **Library → To Steam** does it for that title on demand.

Turn it off, or point it at a portable Steam install, in **Settings → Steam**.
`Findings` there tells you which account folder was picked and how many
shortcuts it can already see.

## Fullscreen and controllers
Launch options the app understands:

```
--fullscreen    force fullscreen for this launch, whatever the saved setting says
--windowed      force a window, for the times a TV is not the screen
```

The window opens fullscreen on first run (`ui.fullscreen` in settings) and
`F11` toggles it. Steam Input passes a standard XInput pad straight through;
the in-app mapping is fixed and needs no configuration, so a Steam Input
controller layout is not required — but if you use one, keep it in "Gamepad"
mode rather than "Keyboard" or the app will only see keys.

## Testing

```bash
bunx electrobun prepare                   # project the devkit the tsconfig extends
bun test                                  # 145 tests: parsing, session, resolver, downloads,
                                          #   agent, settings, steam (VDF codec + shortcut writes)
bun run typecheck                         # tsc --noEmit
bun run agent:live "Portal 2"             # real endpoint + real forum, records the plan
bun run agent:live "Portal 2" --stub-browser --download   # no display: headless browser stub,
                                          #   and the transfer really runs
bun run verify:paste                      # renders a real PrivateBin paste in the app engine
```

CI runs the first three on every push (`.github/workflows/ci.yml`).

### Preview harness

The static preview renders the real UI against a mocked bridge, which is how the
screenshots above are made and how a layout can be checked without a controller
in hand. It bundles once at startup, so rebuild before taking shots:

```bash
bun run start          # http://127.0.0.1:4100 — also builds .preview/
bun run preview:build  # rebuild only, then a running server picks it up
bun run shots          # regenerate docs/screenshots/*.png at 1920×1080
```

Query parameters, all served by `scripts/preview/preview.ts`:

| parameter | effect |
|---|---|
| `?view=library\|discover\|downloads\|settings` | open a screen directly |
| `?thread=<id>` | open a forum thread in the two-column layout |
| `?osk=1` | raise the on-screen keyboard, prefilled |
| `?agent=1` | run the mocked agent so its panel is populated |
| `?agentpace=<ms>` | pace the mocked agent's events, to catch a later line in a screenshot |
| `?toast=1` | raise one toast of each level |
| `?scroll=bottom` | jump the screen to its end |
| `?zoom=<n>` | magnify the render without reflowing it, for reading small type in a 1280-wide capture |
| `?probe=1` | print the measured box of each chrome element over the page, for attributing a misalignment to an element |
| `?rail=1` | put focus on the tab rail before switching tabs, so a screen change is driven the way a pad drives it |

The live script is the honest end-to-end check: it exercises the same agent
loop the app runs, against the live forum and the live model, and prints every
tool call. Without `--download` it records what would be queued and transfers
nothing; with it, the transfer really runs into a temp folder.

## Releases

Releases are cut by CI, not by hand:

1. `.github/workflows/auto-increment.yml` runs on every push to `master`. It
   bumps the patch number in `package.json` and `electrobun.config.ts` together,
   commits `chore: release vX.Y.Z [skip version]`, tags the commit `vX.Y.Z`
   (annotated, with the commit log as the release notes — `generate_release_notes`
   is off because it assembles notes from merged pull requests, and a repo that
   commits straight to `master` would ship an empty changelog), and pushes both.
2. It then starts `.github/workflows/release.yml` with
   `gh workflow run --ref master -f tag=vX.Y.Z`. That indirection is deliberate:
   a push made with `GITHUB_TOKEN` does not trigger another workflow run, so the
   tag push alone would build nothing. `release.yml` also takes a manual `tag`
   input for a re-run.
3. `release.yml` builds on `windows-latest` — Electrobun builds the host OS and
   nothing else — runs the typecheck and the test suite before packaging, zips
   the bundle to `RinDeck-vX.Y.Z-windows-x64.zip`, writes `SHA256SUMS.txt`, and
   publishes the release with both attached.

`.github/workflows/build-windows.yml` still uploads a bare artifact on every
push, for a build you want to download without cutting a version. `[skip
version]` in a commit message skips the bump.

The Windows build is the only one released. macOS and Linux bundles build
locally (`bun run build`) and are not attached.

## How the indirection is handled

```
forum thread (f=10)  ──►  Steam Content Sharing thread (f=22)
                                │
                                ├─► PrivateBin paste (rinuploads.org)
                                │       │  Cloudflare managed challenge
                                │       ▼
                                │   rendered in the app's own engine
                                ▼
                      FileCrypt / file hosts  ──►  direct URL  ──►  download
```

- `src/core/rin/session.js` — the forum client. Solves the site's
  `securitytoken` gate, keeps cookies, logs in, rate-limits requests.
- `src/core/rin/parse.js` — the HTML to data layer, written against saved
  fixtures in `test/fixtures`.
- `src/bun/resolver.ts` — classifies a URL: direct file, paste, container,
  protected host, or "a human has to click". Uses a real HTTP probe first and
  only falls back to a hidden window when the page genuinely needs JavaScript.
- `src/bun/pageReader.ts` — that window: renders, polls for the rendered text,
  returns links, and catches the file URL a host page starts downloading. Hands
  its cookies to the HTTP client afterwards.
- `src/core/agent/` — the endpoint client and the tool loop, with a text-based
  tool protocol fallback for models that reject `tools` in the request.
- `src/mainview/` — the UI: views, spatial focus engine, gamepad polling, the
  on-screen keyboard for search on a controller.

## Known limits

- **The free model is inconsistent at native tool calling.** The agent detects
  it, retries in text-prompt mode, and both paths are covered by tests — but a
  small free model still occasionally picks a wrong tool, or stops one step
  short of the download. The panel shows every step, so a bad call is visible
  rather than silent, and four guards catch the habits that cost the most:
  a dead end (`search.php`, the forum index) returns the next call to make
  instead of only "unsupported"; an answer that arrives before a download, while
  a thread id or paste URL is already in a tool result, gets one nudge to use
  it; the search tools accept whichever argument name the model actually sends
  (`query`, `q`, `game`, `title`) and refuse an empty one rather than searching
  for nothing and reporting a convincing zero; and if the run still stops with a
  paste or container link in hand, the loop makes that one call itself — at most
  twice per run, never inventing a URL. Measured on the live forum: SubQ Savant
  1.4 Free reached a queued download with 262 KB actually transferred on
  `Portal 2` in 9 steps and 49 s, and earlier on Hades and Half-Life 2;
  `deepseek-v4.1-flash` queued Cyberpunk 2077 and Elden Ring unprompted. The
  same model failed the same `Portal 2` run twice before the guards, which is
  why they exist. A failed tool call is never memoised, so a captcha cleared in
  the window can be retried by the same run.
- **Listings carry the site's housekeeping, and it is filtered out.** The main
  forum mixes game threads with rules, FAQ, donations and support threads. Sticky
  rows are dropped, plus a short title list (`isGameTopic` in `src/bun/browse.ts`),
  because those rows never resolve to art and a grid that opens on "Privacy
  policy" reads as a page that failed to load. A real listing resolves art for
  every game row that remains — measured 7/7 on `f=10` page 1.
- **A container is reduced to one mirror.** filecrypt lists the same archive on
  several hosts, several parts each; the agent picks one host (preference order,
  or the one named in `preferredHost`) and queues every part from it, so a game
  does not arrive six times over. The window that opens for the captcha closes
  on its own once it is cleared: the reader clicks the first `/Link/` mirror from
  inside the session that passed the challenge, so filecrypt resolves it instead
  of handing back an ad farm, and the run continues on the host page it lands on.
- **A host page is caught, not scraped.** vikingfile, rootz, clicknupload and
  their neighbours never answer with the file: their page runs a countdown and
  then starts the transfer itself. The agent's `browser_download` opens the page
  in a real window, listens for the webview's `download-started` event, and hands
  the URL that transfer is reading to the download manager — which is the only
  way to get pause, resume and progress on those mirrors. The window closes the
  moment the transfer starts, so the webview's own copy never races the managed
  one for the same gigabytes. When no transfer starts, the run says so and hands
  the link over instead of pretending it succeeded.
- **A landing page is never saved as an archive.** If a host answers a download
  with `text/html` under a `.rar` name, the transfer fails with the host's flow
  named as the cause, rather than leaving a 30 KB error page in the library.
- **Pastes are read through the app's engine,** which costs a few seconds per
  paste. That is why it runs last, after a cheaper HTTP path.
- **The library scanner guesses.** It looks for `.exe` files in the install
  directory and below; a game that buries its launcher three levels deep still
  launches, but the card shows the executable name, not the marketing title.
