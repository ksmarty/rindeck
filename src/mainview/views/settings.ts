// Settings. Every change saves itself; there is no Save button to hunt for with
// a controller.
import type { Settings } from '../../shared/types';
import { call } from '../rpc';
import { state, toast } from '../nav';
import type { Screen } from '../nav';
import { el } from '../ui/dom';

export function settingsScreen(): Screen {
  let host: HTMLElement | null = null;
  let saving: ReturnType<typeof setTimeout> | null = null;

  const current = (): Settings => {
    if (!state.settings) throw new Error('Settings not loaded');
    return state.settings;
  };

  const persist = (): void => {
    if (saving) clearTimeout(saving);
    saving = setTimeout(() => {
      void call('settings.save', current()).catch((error: unknown) => {
        toast(error instanceof Error ? error.message : 'Could not save settings', 'error');
      });
    }, 350);
  };

  const text = (
    label: string,
    value: string,
    onChange: (next: string) => void,
    options: { type?: string; hint?: string } = {},
  ): HTMLElement => {
    const input = el('input', { type: options.type ?? 'text', value, 'data-focus': 'on', spellcheck: 'false' });
    input.addEventListener('input', () => onChange(input.value));
    return el('div', { class: 'field' }, [
      el('label', { text: label }),
      input,
      options.hint ? el('div', { class: 'hint', text: options.hint }) : null,
    ]);
  };

  const number = (label: string, value: number, onChange: (next: number) => void, hint?: string): HTMLElement => {
    const input = el('input', { type: 'number', value: String(value), 'data-focus': 'on', min: '1', max: '60' });
    input.addEventListener('input', () => {
      const parsed = Number(input.value);
      if (Number.isFinite(parsed) && parsed > 0) onChange(parsed);
    });
    return el('div', { class: 'field' }, [el('label', { text: label }), input, hint ? el('div', { class: 'hint', text: hint }) : null]);
  };

  const toggle = (label: string, value: boolean, onChange: (next: boolean) => void, hint?: string): HTMLElement => {
    const input = el('input', { type: 'checkbox', 'data-focus': 'on' });
    input.checked = value;
    input.addEventListener('change', () => onChange(input.checked));
    return el('div', { class: 'field' }, [
      el('label', { text: label }),
      el('div', { class: 'actions' }, [input]),
      hint ? el('div', { class: 'hint', text: hint }) : null,
    ]);
  };

  const button = (label: string, cls: string, onClick: () => void | Promise<void>): HTMLElement => {
    const node = el('button', { class: `btn ${cls}`.trim(), type: 'button', 'data-focus': 'on', text: label });
    node.addEventListener('click', () => void onClick());
    return node;
  };

  const pickFolder = async (apply: (path: string) => void): Promise<void> => {
    try {
      const { path } = await call('system.pickFolder', undefined);
      if (!path) return;
      apply(path);
      persist();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Folder picker failed', 'error');
    }
  };

  const render = async (incoming: HTMLElement | null): Promise<void> => {
    if (incoming) host = incoming;
    if (!host) return;
    if (!state.settings) {
      try {
        state.settings = await call('settings.get', undefined);
      } catch (error) {
        host.replaceChildren(el('div', { class: 'muted', text: error instanceof Error ? error.message : 'Settings unavailable' }));
        return;
      }
    }
    host.replaceChildren();
    const settings = current();

    // One grid for the whole screen. A television has the width for two columns,
    // and a single 1700 px column of inputs reads like a spreadsheet; the block
    // headings span both, so each group still reads as a group.
    const grid = el('div', { class: 'settings-grid' });
    host.append(grid);

    grid.append(el('div', { class: 'block-head' }, [el('h1', { text: 'Settings' }), el('span', { class: 'muted small', text: 'Saved as you type' })]));

    // ---------------------------------------------------------------- files
    grid.append(el('div', { class: 'block-head' }, [el('h2', { text: 'Files and library' })]));
    const installValue = el('div', { class: 'hint', text: settings.installDir || 'not set' });
    const installField = el('div', { class: 'field' }, [
      el('label', { text: 'Install folder' }),
      installValue,
      el('div', { class: 'actions' }, [
        button('Choose folder…', 'primary', () =>
          pickFolder((path) => {
            settings.installDir = path;
            installValue.textContent = path;
          }),
        ),
        button('Open', '', () => {
          void call('downloads.openFolder', {});
        }),
      ]),
    ]);
    grid.append(installField);

    const libList = el('div', { class: 'list' });
    const paintLibs = (): void => {
      libList.replaceChildren();
      for (const dir of settings.libraryDirs) {
        const row = el('div', { class: 'list-row' }, [
          el('div', { class: 'grow', text: dir }),
          button('Remove', 'danger', () => {
            settings.libraryDirs = settings.libraryDirs.filter((entry) => entry !== dir);
            persist();
            paintLibs();
          }),
        ]);
        libList.append(row);
      }
      if (!settings.libraryDirs.length) libList.append(el('div', { class: 'hint', text: 'Install folder is always scanned.' }));
    };
    paintLibs();
    grid.append(
      el('div', { class: 'field' }, [
        el('label', { text: 'Extra library folders' }),
        libList,
        el('div', { class: 'actions' }, [
          button('Add folder…', '', () =>
            pickFolder((path) => {
              if (!settings.libraryDirs.includes(path)) settings.libraryDirs.push(path);
              paintLibs();
            }),
          ),
        ]),
      ]),
    );

    // ---------------------------------------------------------------- agent
    grid.append(el('div', { class: 'block-head' }, [el('h2', { text: 'Download agent' })]));
    grid.append(
      text('Endpoint base URL', settings.agent.baseUrl, (value) => {
        settings.agent.baseUrl = value;
        persist();
      }, { hint: 'OpenAI-compatible. The default is OpenCode Go, which needs the /go/ path.' }),
      text('API key', settings.agent.apiKey, (value) => {
        settings.agent.apiKey = value;
        persist();
      }, { type: 'password' }),
      text('Model', settings.agent.model, (value) => {
        settings.agent.model = value;
        persist();
      }, { hint: 'Use the exact model id, e.g. subq-savant-1.4-free.' }),
      number('Max steps per run', settings.agent.maxSteps, (value) => {
        settings.agent.maxSteps = value;
        persist();
      }),
      number('Temperature × 100', Math.round(settings.agent.temperature * 100), (value) => {
        settings.agent.temperature = value / 100;
        persist();
      }),
    );
    const agentStatus = el('div', { class: 'hint', text: '' });
    grid.append(
      el('div', { class: 'actions' }, [
        button('Test endpoint', 'primary', async () => {
          agentStatus.textContent = 'Testing…';
          try {
            const result = await call('agent.models', undefined);
            agentStatus.textContent = result.ok ? `OK — ${result.models.length} models` : `Failed: ${result.error ?? 'unknown'}`;
          } catch (error) {
            agentStatus.textContent = `Failed: ${error instanceof Error ? error.message : String(error)}`;
          }
        }),
        agentStatus,
      ]),
    );

    // ---------------------------------------------------------------- forum
    grid.append(el('div', { class: 'block-head' }, [el('h2', { text: 'Forum account' })]));
    const forumStatus = el('div', { class: 'hint', text: state.forumReady ? `Signed in as ${state.forumUser ?? '?'}` : 'Not signed in' });
    // Editing either field drops the session the old pair opened, so the status
    // line has to stop claiming the previous account is still signed in.
    grid.append(
      text('Username', settings.forum.username, (value) => {
        settings.forum.username = value;
        state.forumReady = false;
        forumStatus.textContent = 'Not signed in';
        persist();
      }),
      text('Password', settings.forum.password, (value) => {
        settings.forum.password = value;
        state.forumReady = false;
        forumStatus.textContent = 'Not signed in';
        persist();
      }, { type: 'password' }),
    );
    grid.append(
      el('div', { class: 'actions' }, [
        button('Sign in now', 'primary', async () => {
          forumStatus.textContent = 'Signing in…';
          try {
            const result = await call('forum.login', {});
            state.forumReady = result.ok;
            state.forumUser = result.username;
            forumStatus.textContent = result.ok ? `Signed in as ${result.username}` : `Failed: ${result.error ?? 'unknown'}`;
          } catch (error) {
            forumStatus.textContent = `Failed: ${error instanceof Error ? error.message : String(error)}`;
          }
        }),
        forumStatus,
      ]),
    );

    // --------------------------------------------------------------- artwork
    grid.append(el('div', { class: 'block-head' }, [el('h2', { text: 'Artwork' })]));
    grid.append(
      text(
        'SteamGridDB API key',
        settings.art.steamGridDbKey,
        (value) => {
          settings.art.steamGridDbKey = value.trim();
          persist();
        },
        {
          type: 'password',
          hint: 'Optional. Used only when the Steam store has no cover for a title. Stored in this machine’s settings file.',
        },
      ),
    );

    // ----------------------------------------------------------------- steam
    grid.append(el('div', { class: 'block-head' }, [el('h2', { text: 'Steam' })]));
    const steamStatus = el('div', { class: 'hint', text: 'Checking Steam…' });
    const steamRoot = el('div', { class: 'hint', text: '' });
    const paintSteam = (status: { installed: boolean; root: string | null; account: string | null; shortcutCount: number; error?: string }): void => {
      steamStatus.textContent = status.installed
        ? `Found${status.account ? ` · account ${status.account}` : ''} · ${status.shortcutCount} shortcut${status.shortcutCount === 1 ? '' : 's'}${status.error ? ` · ${status.error}` : ''}`
        : status.error ?? 'Steam was not found on this machine';
      steamRoot.textContent = status.root ?? 'not set';
    };
    grid.append(
      toggle('Add downloads to Steam automatically', settings.steam.addShortcut, (value) => {
        settings.steam.addShortcut = value;
        persist();
      }, 'Writes a non-Steam shortcut with artwork when a download finishes.'),
      el('div', { class: 'field' }, [
        el('label', { text: 'Steam folder' }),
        steamRoot,
        el('div', { class: 'actions' }, [
          button('Choose Steam folder…', '', () =>
            pickFolder((path) => {
              settings.steam.rootOverride = path;
              steamRoot.textContent = path;
              void call('steam.override', { root: path })
                .then(() => call('steam.status', undefined))
                .then(paintSteam)
                .catch(() => steamStatus.textContent = 'Could not read Steam at that path');
            }),
          ),
          button('Rescan', '', () => {
            void call('steam.status', undefined).then(paintSteam).catch(() => {
              steamStatus.textContent = 'Steam check failed';
            });
          }),
        ]),
      ]),
      el('div', { class: 'actions' }, [steamStatus]),
    );
    void call('steam.status', undefined)
      .then(paintSteam)
      .catch(() => {
        steamStatus.textContent = 'Steam check failed';
      });

    // -------------------------------------------------------------------- ui
    grid.append(el('div', { class: 'block-head' }, [el('h2', { text: 'This screen' })]));
    grid.append(
      toggle('Start fullscreen', settings.ui.fullscreen, (value) => {
        settings.ui.fullscreen = value;
        persist();
        void call('system.fullscreen', { on: value });
      }, 'Off is easier while debugging; on is what a TV wants.'),
      number('Cards per row', settings.ui.cardsPerRow, (value) => {
        settings.ui.cardsPerRow = Math.min(9, Math.max(3, value));
        persist();
        document.documentElement.style.setProperty('--cards', String(settings.ui.cardsPerRow));
      }),
      toggle('Reduce motion', settings.ui.reduceMotion, (value) => {
        settings.ui.reduceMotion = value;
        persist();
        document.documentElement.classList.toggle('reduce-motion', value);
      }),
    );

    const info = await call('system.info', undefined).catch(() => null);
    grid.append(
      el('div', { class: 'field' }, [
        el('label', { text: 'System' }),
        el('div', { class: 'hint', text: info ? `${info.platform} · RinDeck ${info.version} · data ${info.appData}` : 'unavailable' }),
        el('div', { class: 'actions' }, [
          button('Quit RinDeck', 'danger', () => {
            void call('system.quit', undefined);
          }),
        ]),
      ]),
    );
  };

  return {
    title: 'Settings',
    render,
    destroy() {
      if (saving) clearTimeout(saving);
    },
  };
}
