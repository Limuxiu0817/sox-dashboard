const fs = require('fs');
const path = require('path');
const { DEFAULT_SETTINGS, INDEX_KEYS } = require('./constants');

function clampRefreshRate(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_SETTINGS.refreshRateMs;
  return Math.min(10000, Math.max(1000, Math.round(number)));
}

function sanitizeBaseUrl(value) {
  const text = String(value || '').trim().replace(/\/+$/, '');
  if (!text) return DEFAULT_SETTINGS.apiBaseUrl;
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return DEFAULT_SETTINGS.apiBaseUrl;
    return url.origin;
  } catch {
    return DEFAULT_SETTINGS.apiBaseUrl;
  }
}

function sanitizeSettings(input) {
  const source = input && typeof input === 'object' ? input : {};
  const bounds = source.windowBounds && typeof source.windowBounds === 'object' ? source.windowBounds : {};
  return {
    apiBaseUrl: sanitizeBaseUrl(source.apiBaseUrl ?? DEFAULT_SETTINGS.apiBaseUrl),
    defaultBoard: INDEX_KEYS.includes(source.defaultBoard) ? source.defaultBoard : DEFAULT_SETTINGS.defaultBoard,
    colorConvention: source.colorConvention === 'cn' ? 'cn' : 'us',
    closeToTray: source.closeToTray !== false,
    alwaysOnTop: Boolean(source.alwaysOnTop),
    refreshRateMs: clampRefreshRate(source.refreshRateMs ?? DEFAULT_SETTINGS.refreshRateMs),
    windowBounds: {
      x: Number.isFinite(bounds.x) ? bounds.x : undefined,
      y: Number.isFinite(bounds.y) ? bounds.y : undefined,
      width: Number.isFinite(bounds.width) ? Math.max(960, bounds.width) : DEFAULT_SETTINGS.windowBounds.width,
      height: Number.isFinite(bounds.height) ? Math.max(640, bounds.height) : DEFAULT_SETTINGS.windowBounds.height
    },
    miniMode: Boolean(source.miniMode)
  };
}

function loadSettings(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return sanitizeSettings(JSON.parse(raw));
  } catch {
    return sanitizeSettings(DEFAULT_SETTINGS);
  }
}

function saveSettings(filePath, settings) {
  const next = sanitizeSettings(settings);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tempPath, filePath);
  return next;
}

module.exports = {
  clampRefreshRate,
  sanitizeBaseUrl,
  sanitizeSettings,
  loadSettings,
  saveSettings
};
