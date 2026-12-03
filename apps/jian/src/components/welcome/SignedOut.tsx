import { type FormEvent, useRef, useState } from 'react';
import mark from '../../assets/jian.svg';
import { Button } from '../Button';
import { InputField } from '../InputField';

export interface SignedOutProps {
  /** Opens the Cloud's sign-in in the browser. Resolves when the person is back, rejects with why. */
  onSignIn: () => Promise<unknown>;
  /** Stops waiting for the browser. */
  onCancelSignIn: () => Promise<unknown>;
  /** Signs in to a server of the person's own. Rejects with why, in words. */
  onUseOwnServer: (gatewayUrl: string, token: string) => Promise<unknown>;
}

function reason(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return typeof error === 'string' && error ? error : 'The server could not be reached.';
}

/** What the desktop app shows with no session: sign in, or the discreet way to an own server. */
export function SignedOut({ onSignIn, onCancelSignIn, onUseOwnServer }: SignedOutProps) {
  const [ownServer, setOwnServer] = useState(false);
  const [gatewayUrl, setGatewayUrl] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  // Set by Cancel, so the rejection it causes is not shown as a failure.
  const cancelled = useRef(false);

  const signIn = () => {
    cancelled.current = false;
    setWaiting(true);
    setError(null);
    onSignIn()
      .catch((failure: unknown) => {
        if (!cancelled.current) setError(reason(failure));
      })
      .finally(() => setWaiting(false));
  };

  const cancelSignIn = () => {
    cancelled.current = true;
    setWaiting(false);
    onCancelSignIn().catch(() => {});
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    onUseOwnServer(gatewayUrl, token)
      .catch((failure: unknown) => setError(reason(failure)))
      .finally(() => setBusy(false));
  };

  return (
    <section aria-label="Sign in" className="grid w-full max-w-sm justify-items-center gap-6">
      <img src={mark} alt="Jian" className="size-12 dark:invert" />
      <h1 className="text-center text-3xl leading-tight font-medium tracking-[-0.03em] text-balance">
        Welcome to Jian
      </h1>
      {waiting ? (
        <div className="grid w-full justify-items-center gap-3" role="status">
          <p className="text-center text-sm text-muted">Finish signing in in your browser…</p>
          <Button type="button" variant="ghost" onClick={cancelSignIn}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button type="button" variant="primary" className="w-full" onClick={signIn}>
          Sign in
        </Button>
      )}
      {error && !ownServer && (
        <p role="alert" className="text-xs leading-snug text-bad">
          {error}
        </p>
      )}
      {ownServer ? (
        <form className="grid w-full gap-4" onSubmit={submit}>
          <InputField
            label="Server address"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://jian.example.com"
            value={gatewayUrl}
            onChange={(event) => setGatewayUrl(event.target.value)}
            required
          />
          <InputField
            label="Token"
            type="password"
            autoComplete="off"
            hint="The server's JIAN_API_TOKEN, or the owner.token file in its data folder."
            value={token}
            onChange={(event) => setToken(event.target.value)}
            required
          />
          {error && (
            <p role="alert" className="text-xs leading-snug text-bad">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOwnServer(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !gatewayUrl || !token}>
              Connect
            </Button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          className="text-xs text-muted underline-offset-4 hover:text-ink hover:underline"
          onClick={() => {
            setError(null);
            setOwnServer(true);
          }}
        >
          Use your own server
        </button>
      )}
    </section>
  );
}
