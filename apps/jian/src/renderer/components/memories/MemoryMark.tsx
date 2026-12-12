import { Brain, Zap } from 'lucide-react';

const moment = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function memoryTimestamp(value: string) {
  return moment.format(new Date(value));
}

export function MemoryMark({ flash }: { flash: boolean }) {
  const Icon = flash ? Zap : Brain;
  return (
    <Icon
      size={16}
      className={flash ? 'shrink-0 text-warn' : 'shrink-0 text-muted'}
      aria-hidden="true"
    />
  );
}
