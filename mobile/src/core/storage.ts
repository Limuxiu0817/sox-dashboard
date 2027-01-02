import { defaultApiBase } from './runtime';
import type { AlertEvent, AlertRule, AppSettings, WatchItem } from './types';
import { DEFAULT_SETTINGS } from './types';

const KEYS = {
  settings: 'zpw.settings',
  watchlist: 'zpw.watchlist',
  alerts: 'zpw.alerts',
  history: 'zpw.alertHistory'
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function loadSettings(): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    apiBase: defaultApiBase(),
    ...readJson<Partial<AppSettings>>(KEYS.settings, {})
  };
}

export function saveSettings(settings: AppSettings) {
  writeJson(KEYS.settings, settings);
}

export function loadWatchlist(): WatchItem[] {
  return readJson<WatchItem[]>(KEYS.watchlist, []);
}

export function saveWatchlist(items: WatchItem[]) {
  writeJson(KEYS.watchlist, items);
}

export function loadAlerts(): AlertRule[] {
  return readJson<AlertRule[]>(KEYS.alerts, []);
}

export function saveAlerts(rules: AlertRule[]) {
  writeJson(KEYS.alerts, rules);
}

export function loadAlertHistory(): AlertEvent[] {
  return readJson<AlertEvent[]>(KEYS.history, []);
}

export function saveAlertHistory(events: AlertEvent[]) {
  writeJson(KEYS.history, events.slice(0, 80));
}
