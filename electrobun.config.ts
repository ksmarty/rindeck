import type { ElectrobunConfig } from 'electrobun';

export default {
  app: {
    name: 'RinDeck',
    identifier: 'dev.rindeck.app',
    version: '0.1.10',
  },
  build: {
    mainProcess: 'bun',
    bun: {
      entrypoint: 'src/bun/index.ts',
    },
    views: {
      mainview: {
        entrypoint: 'src/mainview/index.ts',
      },
    },
    copy: {
      'src/mainview/index.html': 'views/mainview/index.html',
      'src/mainview/index.css': 'views/mainview/index.css',
    },
    // WebView2 is present on every Windows 11 machine; bundling CEF would add
    // 200 MB to a download the user runs on a TV stick.
    win: {
      bundleCEF: false,
      icon: 'assets/icon.ico',
    },
    linux: {
      bundleCEF: false,
      icon: 'assets/icon.png',
    },
    mac: {
      bundleCEF: false,
      icons: 'assets/icon.iconset',
    },
  },
} satisfies ElectrobunConfig;
