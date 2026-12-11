import { Check, Copy } from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { Button } from './Button';
import { inputHeight } from './fieldStyle';
import { InputField } from './InputField';
import { Overlay, OverlayActions } from './Overlay';
import { ToolbarButton } from './ToolbarButton';

interface DeleteConfirmationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onExitComplete?: () => void;
  name: string;
  title: string;
  action: string;
  children?: ReactNode;
  busy?: boolean;
  error?: string;
  onConfirm: () => void;
}

/** Requires the exact displayed name before running a destructive action. */
export function DeleteConfirmationDialog({
  open,
  onOpenChange,
  onExitComplete,
  name,
  title,
  action,
  children,
  busy = false,
  error,
  onConfirm,
}: DeleteConfirmationDialogProps) {
  const input = useRef<HTMLInputElement>(null);
  const formId = useId();
  const [typed, setTyped] = useState('');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const matches = name.length > 0 && typed === name;

  async function copyName() {
    try {
      await navigator.clipboard.writeText(name);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  return (
    <Overlay
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      onExitComplete={() => {
        setTyped('');
        setCopyState('idle');
        onExitComplete?.();
      }}
      title={title}
      initialFocus={input}
      size="form"
      closeButton={false}
    >
      <form
        id={formId}
        className="grid min-w-0 grid-cols-1 gap-4 p-7"
        onSubmit={(event) => {
          event.preventDefault();
          if (open && matches && !busy) onConfirm();
        }}
      >
        <header className="grid gap-1.5">
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          {children ? <div className="text-sm text-muted">{children}</div> : null}
        </header>
        <div className="grid gap-1.5">
          <div
            className={`flex min-w-0 items-center gap-2 rounded-control border border-glass-edge bg-glass-hover pl-3 pr-1 ${inputHeight}`}
          >
            <span className="min-w-0 flex-1 truncate text-sm font-medium select-text" title={name}>
              {name}
            </span>
            <ToolbarButton
              icon={copyState === 'copied' ? Check : Copy}
              label="Copy name"
              onClick={() => void copyName()}
            />
          </div>
          <span role="status" className="sr-only">
            {copyState === 'copied' ? 'Name copied.' : ''}
          </span>
          {copyState === 'failed' ? (
            <p role="status" className="text-xs text-muted">
              Select the name above to copy it manually.
            </p>
          ) : null}
        </div>
        <InputField
          ref={input}
          label="Type the name to confirm"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={typed}
          disabled={busy}
          onChange={(event) => setTyped(event.target.value)}
        />
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : null}
        <OverlayActions>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="danger" disabled={!matches || busy}>
            {action}
          </Button>
        </OverlayActions>
      </form>
    </Overlay>
  );
}
