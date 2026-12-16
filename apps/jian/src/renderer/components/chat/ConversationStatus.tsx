import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ShinyText } from '../ui/ShinyText';

export function ConversationStatus({
  status,
  className = '',
  working = false,
}: {
  status: string;
  className?: string;
  working?: boolean;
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
            {working ? (
              <ShinyText
                text={status}
                direction="right"
                className="max-w-full truncate align-bottom"
              />
            ) : (
              status
            )}
          </motion.p>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
