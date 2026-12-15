import type { Channel } from '../../api/channels';

export const channelOptions = [
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'telegram', label: 'Telegram' },
] as const satisfies readonly { value: Channel['type']; label: string }[];

export function channelTypeLabel(type: Channel['type']) {
  return channelOptions.find((option) => option.value === type)?.label;
}

export function channelLabel({ handle, address, type }: Channel) {
  return handle || address || channelTypeLabel(type) || type;
}
