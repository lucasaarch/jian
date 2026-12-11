import { Check, Copy, ExternalLink } from 'lucide-react';
import type { useDeviceVerification } from '../../hooks/providers/useDeviceVerification';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';

export function CodexVerification({
  verification,
}: {
  verification: ReturnType<typeof useDeviceVerification>;
}) {
  const { login, copied, notice, waiting, failure, canCheckAgain, checkAgain, open, copy } =
    verification;

  return login ? (
    <div className="grid gap-3 rounded-panel border border-glass-edge bg-glass-hover p-4">
      <p className="text-sm leading-relaxed text-ink">
        1. Open ChatGPT and sign in to your account.
      </p>
      <Button type="button" variant="outline" onClick={open}>
        <ExternalLink size={15} aria-hidden="true" />
        Open ChatGPT verification
      </Button>
      <InputField
        label="Code to enter on ChatGPT"
        hint="Paste this code on the page that opens, then approve Jian's access."
        value={login.userCode}
        readOnly
        spellCheck={false}
        className="font-mono text-base font-semibold tracking-widest"
      />
      <Button type="button" variant="outline" aria-live="polite" onClick={copy}>
        {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        {copied ? 'Copied' : 'Copy code'}
      </Button>
      {notice ? (
        <p role="alert" className="text-xs text-bad">
          {notice}
        </p>
      ) : null}
      {failure ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-xs text-bad">
            {failure}
          </p>
          {canCheckAgain ? (
            <Button type="button" size="sm" variant="ghost" onClick={checkAgain}>
              Check again
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <p className="text-xs leading-relaxed text-muted">
            2. Paste the code in your browser and approve access. Jian will finish connecting
            automatically.
          </p>
          <p role="status" className="text-xs text-muted">
            {waiting ? 'Waiting for ChatGPT authorization…' : 'Checking for authorization…'}
          </p>
        </>
      )}
    </div>
  ) : (
    <p className="rounded-panel border border-glass-edge bg-glass-hover p-4 text-sm leading-relaxed text-muted">
      Continue to sign in with your ChatGPT account. Jian will connect Codex without asking you to
      create or paste an API key.
    </p>
  );
}
