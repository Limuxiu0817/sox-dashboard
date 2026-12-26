const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { IPC, PRELOAD_API } = require('../src/shared/constants');

const root = path.join(__dirname, '..');
const preload = fs.readFileSync(path.join(root, 'src/preload/preload.js'), 'utf8');
const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');

describe('Electron IPC contract', () => {
  it('exposes the documented preload bridge methods', () => {
    for (const name of PRELOAD_API) {
      assert.match(preload, new RegExp(`${name}\\s*:`));
    }
    assert.match(preload, /contextBridge\.exposeInMainWorld\('zpw'/);
    assert.match(preload, /contextIsolation|ipcRenderer/);
  });

  it('registers matching main-process handlers for every invoke channel', () => {
    const invokeChannels = [
      IPC.API_DATA,
      IPC.API_INDEX_KLINE,
      IPC.API_KLINE,
      IPC.API_QUOTE,
      IPC.API_META,
      IPC.API_REFRESH,
      IPC.SETTINGS_GET,
      IPC.SETTINGS_SET,
      IPC.WINDOW_MINIMIZE,
      IPC.WINDOW_MAXIMIZE,
      IPC.WINDOW_CLOSE,
      IPC.WINDOW_ALWAYS_ON_TOP,
      IPC.WINDOW_TOGGLE_MINI,
      IPC.WINDOW_SHOW_MAIN,
      IPC.APP_QUIT,
      IPC.FORCE_REFRESH,
      IPC.SET_BOARD,
      IPC.SET_VISIBILITY,
      IPC.ALERTS_GET,
      IPC.ALERTS_SET,
      IPC.WATCHLIST_GET,
      IPC.WATCHLIST_SET,
      IPC.CLIPBOARD_TEXT,
      IPC.CLIPBOARD_IMAGE,
      IPC.SAVE_PNG
    ];
    for (const channel of invokeChannels) {
      assert.match(main, new RegExp(`ipcMain\\.handle\\(IPC\\.${channelKey(channel)}`));
    }
    assert.match(main, /MARKET_SNAPSHOT/);
    assert.match(preload, /IPC\.MARKET_SNAPSHOT/);
  });
});

function channelKey(channel) {
  return Object.entries(IPC).find(([, value]) => value === channel)[0];
}
