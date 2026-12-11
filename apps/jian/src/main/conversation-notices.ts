import { type BrowserWindow, Notification } from 'electron';
import type { ConversationNotice } from '../shared/desktop';

const messages = {
  completed: 'Your agent finished a response.',
  waiting: 'Your agent is waiting for your input.',
  failed: 'Your agent could not finish a response.',
};
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function isConversationNotice(value: unknown): value is ConversationNotice {
  if (!value || typeof value !== 'object') return false;
  const { gatewayId, agentId, conversationId, status, viewing } =
    value as Partial<ConversationNotice>;
  return (
    typeof gatewayId === 'string' &&
    gatewayId.length <= 128 &&
    typeof agentId === 'string' &&
    uuid.test(agentId) &&
    typeof conversationId === 'string' &&
    uuid.test(conversationId) &&
    (status === 'completed' || status === 'waiting' || status === 'failed') &&
    typeof viewing === 'boolean'
  );
}

export class ConversationNotices {
  private readonly shown = new Map<string, { notification: Notification; completed: boolean }>();

  show(window: BrowserWindow, notice: ConversationNotice) {
    if (notice.viewing && window.isFocused()) return;
    const { gatewayId, agentId, conversationId, status } = notice;
    const key = JSON.stringify([gatewayId, agentId, conversationId]);
    this.dismiss(key);
    const oldest = this.shown.keys().next().value;
    if (this.shown.size >= 32 && oldest) this.dismiss(oldest);
    const notification = new Notification({ title: 'Jian', body: messages[status] });
    const forget = () => {
      if (this.shown.get(key)?.notification === notification) this.shown.delete(key);
    };
    notification.once('close', forget);
    notification.once('failed', forget);
    notification.once('click', () => {
      forget();
      if (window.isDestroyed() || window.webContents.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      window.webContents.send('desktop:conversation-notice-click', {
        gatewayId,
        agentId,
        conversationId,
      });
    });
    this.shown.set(key, { notification, completed: status === 'completed' });
    notification.show();
  }

  close(completed?: boolean) {
    for (const [key, notice] of this.shown) {
      if (completed === undefined || notice.completed === completed) this.dismiss(key);
    }
  }

  private dismiss(key: string) {
    const previous = this.shown.get(key);
    if (!previous) return;
    this.shown.delete(key);
    previous.notification.close();
  }
}
