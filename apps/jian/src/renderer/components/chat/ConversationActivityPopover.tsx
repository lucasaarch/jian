import { Bell, BellDot } from 'lucide-react';
import type { ComponentProps } from 'react';
import { ConversationInterventions } from './ConversationInterventions';
import { ConversationToolbarPopover } from './ConversationToolbarPopover';

export function ConversationActivityPopover(
  props: ComponentProps<typeof ConversationInterventions>,
) {
  const { control, error } = props;
  if (!control && !error) return null;
  const requests = control?.requests.length ?? 0;
  const steering = control?.steering.length ?? 0;
  const label = requests
    ? `Review ${requests} pending ${requests === 1 ? 'request' : 'requests'}`
    : error
      ? 'Conversation activity needs attention'
      : steering
        ? 'Review queued steering'
        : 'Conversation activity';
  const attention = Boolean(requests || error || steering);
  return (
    <ConversationToolbarPopover
      title="Conversation activity"
      label={label}
      caption={requests ? `${requests} pending` : steering ? 'Steering queued' : 'Activity'}
      icon={attention ? BellDot : Bell}
      iconTone={requests || error ? 'bad' : undefined}
      count={requests || steering}
    >
      <ConversationInterventions {...props} />
    </ConversationToolbarPopover>
  );
}
