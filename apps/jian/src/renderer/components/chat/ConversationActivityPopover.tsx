import { CircleAlert, MessageCircleQuestion, MessagesSquare, ShieldQuestion } from 'lucide-react';
import type { ComponentProps } from 'react';
import { ConversationInterventions } from './ConversationInterventions';
import { ConversationToolbarPopover } from './ConversationToolbarPopover';

type Props = ComponentProps<typeof ConversationInterventions>;

function indicator({ control, error }: Props) {
  const requests = control?.requests ?? [];
  const count = requests.length;
  if (count) {
    const approval = requests.some(({ kind }) => kind === 'approval');
    const question = requests.some(({ kind }) => kind === 'question');
    const title = approval && question ? 'Pending requests' : approval ? 'Approvals' : 'Questions';
    return {
      title,
      label:
        count === 1
          ? approval
            ? 'Review approval'
            : 'Answer question'
          : `Review ${count} pending requests`,
      caption: count > 1 ? `${count} pending` : approval ? 'Approval' : 'Question',
      icon: approval ? ShieldQuestion : MessageCircleQuestion,
      count,
    };
  }
  const queued = control?.steering.length;
  if (queued)
    return {
      title: 'Queued messages',
      label: queued === 1 ? '1 queued message' : `${queued} queued messages`,
      caption: `${queued} queued`,
      icon: MessagesSquare,
      count: queued,
    };
  if (error)
    return {
      title: 'Control error',
      label: 'Control error',
      caption: 'Control error',
      icon: CircleAlert,
    };
}

export function ConversationActivityPopover(props: Props) {
  const trigger = indicator(props);
  if (!trigger) return null;
  return (
    <ConversationToolbarPopover {...trigger} iconTone={props.error ? 'bad' : undefined}>
      <ConversationInterventions {...props} />
    </ConversationToolbarPopover>
  );
}
