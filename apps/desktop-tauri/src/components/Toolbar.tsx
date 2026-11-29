import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTauri } from '../hooks/useTauri';
import { TauriWindowControls } from './TauriWindowControls';

export function Toolbar() {
  const { tauri, platform } = useTauri();
  const [controlsTarget, setControlsTarget] = useState<HTMLDivElement | null>(null);
  const macOS = tauri !== null && (platform === 'macos' || platform === 'unknown');

  return (
    <header
      className={`relative z-10 flex h-11 shrink-0 items-center justify-between gap-4 bg-canvas/85 pr-4 text-ink backdrop-blur-md select-none ${macOS ? 'pl-20' : 'pl-4'}`}
      data-tauri-drag-region={tauri ? '' : undefined}
    >
      <div className="min-w-0 flex-1" />
      <div className="flex items-center">
        {tauri ? <div className="flex items-center gap-1" ref={setControlsTarget} /> : null}
      </div>
      {tauri && controlsTarget ? createPortal(<TauriWindowControls />, controlsTarget) : null}
    </header>
  );
}
