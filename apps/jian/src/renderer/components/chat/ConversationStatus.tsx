import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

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
            className="absolute inset-x-0 top-0 truncate"
            initial={still ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: still ? 0 : 0.14 }}
          >
            {status}
          </motion.p>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
