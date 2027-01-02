import { DEFAULT_API_BASE } from './types';

export function isNativeRuntime(): boolean {
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  try {
    return Boolean(cap?.isNativePlatform?.());
  } catch {
    return false;
  }
}

export function defaultApiBase(): string {
  if (isNativeRuntime()) return DEFAULT_API_BASE;
  if (typeof window !== 'undefined') return '';
  return DEFAULT_API_BASE;
}
