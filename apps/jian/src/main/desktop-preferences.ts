import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, Notification } from 'electron';
import type { DesktopPreference, DesktopPreferences } from '../shared/desktop';

type Notifications = Pick<DesktopPreferences, 'notifyCompleted' | 'notifyAttention'>;

export class DesktopSettings {
  private readonly path = join(app.getPath('userData'), 'desktop-settings.json');
  private readonly supportsLogin = app.isPackaged && ['darwin', 'win32'].includes(process.platform);
  private notifications = this.readNotifications();

  read(): DesktopPreferences {
    return {
      ...this.notifications,
      notificationsSupported: Notification.isSupported(),
      openAtLogin: this.supportsLogin ? app.getLoginItemSettings().openAtLogin : null,
    };
  }

  set(key: DesktopPreference, checked: boolean): DesktopPreferences {
    if (key === 'openAtLogin') {
      if (!this.supportsLogin)
        throw new Error('Open at login is unavailable on this installation.');
      app.setLoginItemSettings({ openAtLogin: checked });
      const settings = app.getLoginItemSettings();
      if (checked && settings.status === 'requires-approval') {
        throw new Error('Allow Jian in your system’s Login Items settings.');
      }
      if (settings.openAtLogin !== checked) {
        throw new Error('Could not change the system’s login item.');
      }
    } else {
      const next = { ...this.notifications, [key]: checked };
      const temporary = `${this.path}.tmp`;
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
      renameSync(temporary, this.path);
      this.notifications = next;
    }
    return this.read();
  }

  permits(completed: boolean): boolean {
    return (
      Notification.isSupported() &&
      (completed ? this.notifications.notifyCompleted : this.notifications.notifyAttention)
    );
  }

  private readNotifications(): Notifications {
    try {
      const saved = JSON.parse(readFileSync(this.path, 'utf8'));
      return {
        notifyCompleted: saved?.notifyCompleted === true,
        notifyAttention: saved?.notifyAttention === true,
      };
    } catch {
      return { notifyCompleted: false, notifyAttention: false };
    }
  }
}
