import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { thinkingStatus } from '../../lib/chat/activity';
import { ShinyText } from '../ui/ShinyText';

export function ConversationStatusLabel({ status }: { status: string }) {
  if (status !== thinkingStatus) return status;

  return <ShinyText text={status} color="var(--muted)" shineColor="var(--ink)" />;
}

export function ConversationStatus({
  status,
  className = '',
}: {
  status: string;
  className?: string;
}) {
  const still = useReducedMotion();
  return (
    <div className={`relative min-w-0 text-[13px] text-muted ${className}`}>
      <span role="status" className="sr-only">
        {status}
      </span>
      <AnimatePresence initial={false}>
        {status ? (
          <motion.p
            key={status}
            aria-hidden="true"
            className="truncate"
            initial={still ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: still ? 0 : 0.14 }}
          >
            <ConversationStatusLabel status={status} />
          </motion.p>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
