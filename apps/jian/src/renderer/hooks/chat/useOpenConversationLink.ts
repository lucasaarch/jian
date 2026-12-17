import { useCallback, useMemo } from 'react';
import { type BrowserScope, browserScopeKey } from '../../../shared/browser';
import { useShell } from '../../components/shell/shellContext';

/** Open chat links in a new tab of the current conversation's Inspector browser. */
export function useOpenConversationLink(scope: BrowserScope) {
  const { gatewayId, agentId, conversationId } = scope;
  const currentScope = useMemo(
    () => ({ gatewayId, agentId, conversationId }),
    [agentId, conversationId, gatewayId],
  );
  const { inspector } = useShell();
  const key = browserScopeKey(currentScope);

  return useCallback(
    async (url: string) => {
      const browser = window.jian?.browser;
      if (!browser) {
        await window.jian?.openLink(url);
        return;
      }

      try {
        // Select the conversation before creating a tab so its browser history stays scoped.
        const state = await browser.show(currentScope, false);
        const existingTab = state.tabs.find((tab) => sameAddress(tab.url, url));
        if (existingTab) {
          await browser.action(key, { type: 'select', tabId: existingTab.id });
          inspector.showDefault();
          return;
        }

        await browser.action(key, { type: 'new-tab' });
        await browser.action(key, { type: 'navigate', address: url });
        inspector.showDefault();
      } catch {
        await window.jian?.openLink(url);
      }
    },
    [currentScope, inspector, key],
  );
}

function sameAddress(left: string, right: string) {
  return URL.parse(left)?.href === URL.parse(right)?.href;
}
