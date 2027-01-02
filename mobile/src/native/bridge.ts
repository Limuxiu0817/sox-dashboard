import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { LocalNotifications } from '@capacitor/local-notifications';
import { ScreenOrientation } from '@capacitor/screen-orientation';
import { Share } from '@capacitor/share';
import { StatusBar, Style } from '@capacitor/status-bar';

export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

export async function bootNativeChrome() {
  if (!isNative()) return;
  try {
    await StatusBar.setStyle({ style: Style.Dark });
    await StatusBar.setBackgroundColor({ color: '#071116' });
  } catch {
    /* web preview */
  }
}

export async function haptic(kind: 'light' | 'medium' = 'light') {
  try {
    await Haptics.impact({ style: kind === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light });
  } catch {
    if (navigator.vibrate) navigator.vibrate(kind === 'medium' ? 18 : 10);
  }
}

export async function hapticTick() {
  try {
    await Haptics.selectionChanged();
  } catch {
    try {
      await Haptics.impact({ style: ImpactStyle.Light });
    } catch {
      if (navigator.vibrate) navigator.vibrate(8);
    }
  }
}

export async function ensureNotifyPermission(): Promise<boolean> {
  try {
    const current = await LocalNotifications.checkPermissions();
    if (current.display === 'granted') return true;
    const next = await LocalNotifications.requestPermissions();
    return next.display === 'granted';
  } catch {
    if (!('Notification' in window)) return false;
    if (Notification.permission === 'granted') return true;
    const permission = await Notification.requestPermission();
    return permission === 'granted';
  }
}

export async function pushLocalNotice(title: string, body: string, id = Date.now() % 100000) {
  try {
    await LocalNotifications.schedule({
      notifications: [
        {
          id,
          title,
          body,
          schedule: { at: new Date(Date.now() + 250) }
        }
      ]
    });
  } catch {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
  }
}

export async function lockOrientation(mode: 'portrait' | 'landscape' | 'unlock') {
  try {
    if (mode === 'unlock') await ScreenOrientation.unlock();
    else await ScreenOrientation.lock({ orientation: mode });
  } catch {
    /* browser preview cannot always lock */
  }
}

export async function shareText(title: string, text: string) {
  try {
    await Share.share({ title, text, dialogTitle: title });
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
}

export async function shareImage(title: string, dataUrl: string, text: string) {
  try {
    await Share.share({ title, text, url: dataUrl, dialogTitle: title });
    return true;
  } catch {
    return shareText(title, text);
  }
}
