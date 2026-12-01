import { useEffect, useState } from 'react';
import { useTauri } from '../hooks/useTauri';
import { onFirstClose } from '../platform/desktop';
import { ConfirmDialog } from './ConfirmDialog';

/** Says what closing the window does, the first time it is closed. */
export function KeepsRunning() {
  const { tauri, platform } = useTauri();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!tauri) return;
    const listening = onFirstClose(() => setOpen(true));
    listening.catch((error: unknown) => {
      console.error('Could not hear of the window being closed.', error);
    });
    return () => void listening.then((stop) => stop()).catch(() => {});
  }, [tauri]);

  return (
    <ConfirmDialog
      open={open}
      title="Jian keeps running"
      text={`Your agents and their schedules go on while the window is closed. ${
        platform === 'macos'
          ? 'To stop them, choose Quit Jian in the menu bar or press ⌘Q.'
          : 'To stop them, choose Quit Jian in the tray, or in Settings.'
      }`}
      action="Close window"
      danger={false}
      onOpenChange={setOpen}
      onConfirm={() => {
        setOpen(false);
        tauri?.close().catch((error: unknown) => {
          console.error('Could not close the Jian window.', error);
        });
      }}
    />
  );
}
