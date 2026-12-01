import { Check, Copy } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { toast } from 'sonner';

/** Text that is there to be taken elsewhere, as it is. */
export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(value).then(
      () => setCopied(true),
      () => toast.error('It could not be copied.'),
    );

  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <p className="text-[13px] font-medium">{label}</p>
      <div className="flex min-w-0 items-start gap-2 rounded-xl border border-glass-edge bg-glass-hover py-1 pr-1 pl-3.5">
        <code className="min-w-0 flex-1 py-1.5 text-[13px] wrap-anywhere">
          {/* It breaks between words alone: a flag in two pieces would be typed as two. */}
          {value.split(' ').map((word, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the words never move.
            <Fragment key={at}>
              {at > 0 ? ' ' : null}
              <span className="inline-block max-w-full">{word}</span>
            </Fragment>
          ))}
        </code>
        <button
          type="button"
          aria-label={copied ? 'Copied' : `Copy: ${label}`}
          onClick={copy}
          className="grid size-8 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}
