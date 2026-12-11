import type { StartCodexLoginResponse } from '@jian/protocol';
import { useEffect, useState } from 'react';
import { GatewayHttpError } from '../../api/errors';
import { providersApi } from '../../api/providers';
import { useCodexLoginStatus } from './useCodexLoginStatus';

export function useDeviceVerification(
  gatewayId: string,
  onConnected: () => void,
  accountId?: string,
) {
  const [login, setLogin] = useState<StartCodexLoginResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState('');
  const status = useCodexLoginStatus(gatewayId, login?.loginId ?? null);
  const expired = status.error instanceof GatewayHttpError && status.error.status === 404;
  const canRestart = expired || status.data?.status === 'failed';

  useEffect(() => {
    if (login && status.data?.status === 'connected') onConnected();
  }, [login, onConnected, status.data?.status]);

  useEffect(() => {
    if (!copied) return;
    const reset = window.setTimeout(() => setCopied(false), 2_000);
    return () => window.clearTimeout(reset);
  }, [copied]);

  async function copyCode(code: string, manual = false) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      if (manual) setNotice('Could not copy the code. Select it and copy it manually.');
    }
  }

  async function openUrl(url: string) {
    try {
      // A remote gateway supplies the URL, so only hand off to the known verification page.
      const verification = URL.parse(url);
      if (
        verification?.origin !== 'https://auth.openai.com' ||
        verification.pathname !== '/codex/device' ||
        verification.username ||
        verification.password ||
        verification.search ||
        verification.hash
      ) {
        throw new Error('Unexpected ChatGPT verification URL.');
      }
      await window.jian.openLink(verification.href);
    } catch {
      setNotice('ChatGPT verification could not be opened.');
    }
  }

  function clear() {
    setLogin(null);
    setCopied(false);
    setNotice('');
  }

  async function start() {
    clear();
    const session = await providersApi.startCodexLogin(gatewayId, accountId ? { accountId } : {});
    setLogin(session);
    await Promise.all([copyCode(session.userCode), openUrl(session.verificationUrl)]);
  }

  const waiting = status.data?.status === 'pending';
  const failure =
    status.data?.status === 'failed'
      ? (status.data.error ?? 'ChatGPT sign-in was not completed.')
      : expired
        ? 'This code expired. Start over to get a new code.'
        : status.error?.message;

  return {
    login,
    copied,
    notice,
    waiting,
    failure,
    canRestart,
    canCheckAgain: status.isError && !expired,
    checkAgain: () => void status.refetch(),
    open: () => {
      if (login) {
        setNotice('');
        void openUrl(login.verificationUrl);
      }
    },
    copy: () => {
      if (login) {
        setNotice('');
        void copyCode(login.userCode, true);
      }
    },
    start,
    clear,
  };
}
