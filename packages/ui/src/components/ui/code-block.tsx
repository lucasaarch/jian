'use client';

import { Braces, Check, Copy, FileCode2, FileJson } from 'lucide-react';
import { type CSSProperties, useState } from 'react';
import { SwitchControl } from '../../kit/toggle';
import { highlightLines } from './highlight';

/**
 * A fenced block of code in a message, read as an editor shows it: its language and a copy
 * button above, the lines numbered and coloured. The numbers are drawn, not text, so copying
 * by hand takes only the code.
 */
export function CodeBlock({
  text,
  language,
  wrapped = false,
  plain = false,
  variant = 'default',
  showWrap = true,
}: {
  text: string;
  language?: string;
  /** Whether lines start wrapped; the owner can still switch it. */
  wrapped?: boolean;
  /** Drawn without colour, as a block still being written is. */
  plain?: boolean;
  /** Use an inset surface when the surrounding dialog already provides glass. */
  variant?: 'default' | 'inset';
  /** Whether to show the user's line-wrap switch. */
  showWrap?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(wrapped);
  const lines = highlightLines(text, plain ? undefined : language);

  return (
    <figure className="code-block" data-variant={variant} data-wrap={wrap || undefined}>
      <figcaption className="code-block-head">
        <span className="code-block-language" data-language={language?.toLowerCase()}>
          {language?.toLowerCase() === 'json' ? (
            <FileJson size={14} aria-hidden="true" />
          ) : language ? (
            <FileCode2 size={14} aria-hidden="true" />
          ) : (
            <Braces size={14} aria-hidden="true" />
          )}
          {language || 'Code'}
        </span>
        <div className="code-block-actions">
          {showWrap && (
            <div className="inline-flex items-center gap-2 font-sans">
              Wrap lines
              <SwitchControl checked={wrap} onCheckedChange={setWrap} label="Wrap lines" />
            </div>
          )}
          <button
            type="button"
            aria-label={copied ? 'Copied' : 'Copy the code'}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(text);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              } catch {
                // Refused by the browser: the code stays selectable.
              }
            }}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </figcaption>
      <div
        className="code-block-body code-diff-body"
        style={{ '--line-number-width': `${String(lines.length).length}ch` } as CSSProperties}
      >
        <pre className="code-block-lines code-diff-lines">
          <code>
            {lines.map((line, row) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines are positions, never reordered.
              <span key={row} className="code-diff-line">
                <span className="code-diff-number" data-line={row + 1} aria-hidden="true" />
                <span className="code-block-line">
                  {line.map((segment, index) =>
                    segment.className ? (
                      // biome-ignore lint/suspicious/noArrayIndexKey: segments are positions too.
                      <span key={index} className={segment.className}>
                        {segment.text}
                      </span>
                    ) : (
                      segment.text
                    ),
                  )}
                  {'\n'}
                </span>
              </span>
            ))}
          </code>
        </pre>
      </div>
    </figure>
  );
}
