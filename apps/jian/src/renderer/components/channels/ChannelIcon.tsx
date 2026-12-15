import type { Channel } from '../../api/channels';
import telegram from '../../assets/plugin-logos/telegram.svg?no-inline';
import whatsapp from '../../assets/plugin-logos/whatsapp.svg?no-inline';

export function ChannelIcon({
  type,
  compact = false,
}: {
  type: Channel['type'];
  compact?: boolean;
}) {
  if (type !== 'telegram' && type !== 'whatsapp') return null;
  return (
    <img
      className={`${compact ? 'size-3.5' : 'size-6'} shrink-0 brightness-0 dark:invert`}
      src={type === 'telegram' ? telegram : whatsapp}
      alt=""
    />
  );
}
