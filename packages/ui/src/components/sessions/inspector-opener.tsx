'use client';

import { Globe, SquareTerminal } from 'lucide-react';
import { HoverTip, iconButton } from '../../kit';
import { useCrew } from '../../lib/stores/crew';
import { showBrowser } from './inspector-host';
import { showTerminalTab } from './terminal/tabs';

/** Browser and Terminal, the page-level ways into the Inspector's tools. */
export function InspectorPageTools() {
  const openBrowser = useCrew((state) => state.openBrowser);

  return (
    <>
      {openBrowser && (
        <HoverTip tip="Browser" side="bottom" align="end">
          <button type="button" aria-label="Browser" onClick={showBrowser} className={iconButton}>
            <Globe size={15} aria-hidden="true" />
          </button>
        </HoverTip>
      )}
      <HoverTip tip="Terminal" side="bottom" align="end">
        <button
          type="button"
          aria-label="Terminal"
          onClick={showTerminalTab}
          className={iconButton}
        >
          <SquareTerminal size={15} aria-hidden="true" />
        </button>
      </HoverTip>
    </>
  );
}
