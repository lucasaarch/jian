import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { iconButton } from '../../../kit/icon-button';

export function MarkdownCodeBlock({ text, language }: { text: string; language?: string }) {
  const [copyState, setCopyState] = useState<'ready' | 'copied' | 'failed'>('ready');
  useEffect(() => {
    if (copyState === 'ready') return;
    const timer = setTimeout(() => setCopyState('ready'), 1_500);
    return () => clearTimeout(timer);
  }, [copyState]);

  const label =
    copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy code';

  return (
    <div className="grid min-w-0 grid-cols-1 rounded-2xl border border-glass-edge bg-surface">
      <div className="flex min-w-0 items-center justify-between gap-2 px-3 pt-1 text-xs text-muted">
        <span className="truncate">{language?.split(/\s/)[0] || 'Code'}</span>
        <button
          type="button"
          className={iconButton}
          aria-label={label}
          title={label}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopyState('copied');
            } catch {
              setCopyState('failed');
            }
          }}
        >
          {copyState === 'copied' ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      <section
        aria-label="Code block"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Long lines must be horizontally scrollable with the keyboard.
        tabIndex={0}
        className="min-w-0 overflow-x-auto px-3 pb-3 text-[13px]"
      >
        <pre className="whitespace-pre">
          <code>{text}</code>
        </pre>
      </section>
    </div>
  );
}
