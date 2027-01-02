const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadSettings, saveSettings, sanitizeSettings } = require('../src/shared/settings-store');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zpw-settings-'));
const file = path.join(dir, 'settings.json');

describe('settings persistence', () => {
  it('sanitizes invalid values back to defaults', () => {
    const settings = sanitizeSettings({
      apiBaseUrl: 'not-a-url',
      defaultBoard: 'foo',
      colorConvention: 'xx',
      refreshRateMs: 12,
      closeToTray: false
    });
    assert.equal(settings.apiBaseUrl, 'https://limuxiu.xyz');
    assert.equal(settings.defaultBoard, 'sox');
    assert.equal(settings.colorConvention, 'us');
    assert.equal(settings.refreshRateMs, 1000);
    assert.equal(settings.closeToTray, false);
  });

  it('round-trips settings through the userData JSON file', () => {
    const saved = saveSettings(file, {
      apiBaseUrl: 'http://127.0.0.1:8787/',
      defaultBoard: 'ndx',
      colorConvention: 'cn',
      alwaysOnTop: true,
      refreshRateMs: 2000,
      windowBounds: { width: 1280, height: 800, x: 20, y: 30 }
    });
    const loaded = loadSettings(file);
    assert.equal(saved.apiBaseUrl, 'http://127.0.0.1:8787');
    assert.deepEqual(loaded, saved);
    assert.equal(loaded.defaultBoard, 'ndx');
    assert.equal(loaded.colorConvention, 'cn');
  });
});

after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
