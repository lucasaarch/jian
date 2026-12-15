import type { Channel } from '../../api/channels';

export const channelTypeLabels: Record<Channel['type'], string> = {
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  email: 'Email',
  api: 'API',
};

export function channelLabel({ handle, address, type }: Channel) {
  return handle || address || channelTypeLabels[type];
}
