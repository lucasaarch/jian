import { Copy, Minus, Square, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTauri } from '../hooks/useTauri';
import { ToolbarButton } from './ToolbarButton';

/** What the three buttons take at the window's top right, with their margins, in pixels. */
export const WINDOW_CONTROLS_WIDTH = 108;

export function TauriWindowControls() {
  const { tauri, platform } = useTauri();
  const macOS = platform === 'macos';
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!tauri || platform === 'unknown' || macOS) {
      return;
    }

    let disposed = false;
    let unlisten: (() => void) | undefined;

    const updateMaximized = async () => {
      try {
        const value = await tauri.isMaximized();
        if (!disposed) {
          setMaximized(value);
        }
      } catch (error) {
        console.error('Could not read the window maximized state.', error);
      }
    };

    void updateMaximized();
    void tauri
      .onResized(() => {
        void updateMaximized();
      })
      .then((stopListening) => {
        if (disposed) {
          stopListening();
        } else {
          unlisten = stopListening;
        }
      })
      .catch((error: unknown) => {
        console.error('Could not observe window resizing.', error);
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [tauri, macOS, platform]);

  if (!tauri || platform === 'unknown' || macOS) {
    return null;
  }

  const runWindowAction = (action: () => Promise<unknown>) => {
    void action().catch((error: unknown) => {
      console.error('Could not control the Jian window.', error);
    });
  };

  const maximizeLabel = maximized ? 'Restore window' : 'Maximize window';

  return (
    <div className="flex items-center gap-1">
      <ToolbarButton
        icon={Minus}
        label="Minimize window"
        onClick={() => runWindowAction(() => tauri.minimize())}
      />
      <ToolbarButton
        icon={maximized ? Copy : Square}
        label={maximizeLabel}
        onClick={() => runWindowAction(() => tauri.toggleMaximize())}
      />
      <ToolbarButton
        icon={X}
        label="Close window"
        onClick={() => runWindowAction(() => tauri.close())}
      />
    </div>
  );
}
