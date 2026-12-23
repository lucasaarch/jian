'use client';

import { Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { SectionActions } from '../../components/props';
import { useCodexLogin } from '../../components/providers/use-codex-login';
import { Action, Overlay, OverlayActions, OverlayHeading, StatusPill } from '../../kit';
import type { Provider } from '../../lib/api';
import { CodexCodeDialog } from './codex-code-dialog';
import { AccountList } from './provider-accounts';
import { ProviderTitle } from './provider-title';

/**
 * Codex: OpenAI through the owner's ChatGPT plan instead of an API key. Its accounts are listed
 * as any provider's, each a ChatGPT sign-in named by its email; signing in adds another, or
 * refreshes one already here when it is the same account, and the wait for the code to be
 * entered is said in the header.
 */
export function CodexDialog({
  open,
  onOpenChange,
  accounts,
  apiKey,
  actions,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The ChatGPT sign-ins kept, the active one among them. */
  accounts: Provider[];
  /** Whether an OpenAI API key is connected beside it. */
  apiKey: boolean;
  actions: SectionActions;
}) {
  const { api, mutate, busy } = actions;
  const { login, codeShown, start, showCode, hideCode } = useCodexLogin(api, mutate);
  const [startError, setStartError] = useState('');
  const pending = login?.status === 'pending';
  const connected = accounts.length > 0;
  // The code to enter, while a sign-in waits for it.
  const code =
    pending && login.verificationUrl && login.userCode
      ? { url: login.verificationUrl, userCode: login.userCode }
      : undefined;

  const signIn = async () => {
    setStartError('');
    try {
      await start();
    } catch (error) {
      setStartError(error instanceof Error ? error.message : 'The login is unavailable.');
    }
  };

  const failure = startError || (login?.status === 'failed' ? login.error : undefined);
  let state: ReactNode = 'Your ChatGPT plan instead of an OpenAI API key.';
  if (failure) {
    state = (
      <span role="alert" className="text-bad">
        {failure}
      </span>
    );
  } else if (code) {
    state = (
      <>
        Waiting for the ChatGPT sign-in.{' '}
        <button
          type="button"
          onClick={showCode}
          className="text-ink underline-offset-2 hover:underline"
        >
          Show the code
        </button>
      </>
    );
  } else if (connected) {
    // The sign-in takes whichever ChatGPT account the browser is logged into.
    state = `Signed in with your ChatGPT plan.${apiKey ? '' : ' An API key alongside it adds image and voice generation.'} To add another account, log in to it on chatgpt.com first.`;
  }

  return (
    <>
      <Overlay open={open} onOpenChange={onOpenChange} title="Codex" size="form">
        <div className="grid w-full gap-5 overlay-body">
          <OverlayHeading>
            <div className="grid gap-1.5">
              <h2 className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
                <ProviderTitle kind="openai">Codex</ProviderTitle>
                {connected && <StatusPill tone="good">Connected</StatusPill>}
              </h2>
            </div>
          </OverlayHeading>
          <p className="text-sm leading-relaxed text-muted">{state}</p>
          {connected && <AccountList service="Codex" accounts={accounts} actions={actions} />}
          <OverlayActions>
            {connected ? (
              <>
                <Action tone="outline" busy={busy || pending} onClick={signIn}>
                  <Plus size={14} aria-hidden="true" />
                  Add another account
                </Action>
                <span className="flex-1" />
                <Action tone="outline" onClick={() => onOpenChange(false)}>
                  OK
                </Action>
              </>
            ) : (
              <>
                <Action tone="quiet" onClick={() => onOpenChange(false)}>
                  Cancel
                </Action>
                <Action tone="primary" busy={busy || pending} onClick={signIn}>
                  Sign in
                </Action>
              </>
            )}
          </OverlayActions>
        </div>
      </Overlay>
      {code && codeShown && (
        <CodexCodeDialog
          verificationUrl={code.url}
          userCode={code.userCode}
          copied={codeShown.copied}
          close={hideCode}
        />
      )}
    </>
  );
}
