'use client';

import { Globe, Shapes } from 'lucide-react';
import { HoverTip, iconButton } from '../../kit';
import { useCrew } from '../../lib/stores/crew';
import { showBrowser } from './inspector-host';

export function InspectorPageTools({ sessionId }: { sessionId?: string }) {
  const openBrowser = useCrew((state) => state.openBrowser);

  const artifacts = useCrew((state) => Boolean(sessionId && sessionId === state.sessionId));

  return (
    <>
      {artifacts && (
        <HoverTip tip="Artifacts" side="bottom" align="end">
          <button
            type="button"
            aria-label="Artifacts"
            onClick={() => useCrew.getState().showArtifacts()}
            className={iconButton}
          >
            <Shapes size={15} aria-hidden="true" />
          </button>
        </HoverTip>
      )}
      {openBrowser && (
        <HoverTip tip="Browser" side="bottom" align="end">
          <button type="button" aria-label="Browser" onClick={showBrowser} className={iconButton}>
            <Globe size={15} aria-hidden="true" />
          </button>
        </HoverTip>
      )}
    </>
  );
}
