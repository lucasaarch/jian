import { useTauri } from '../hooks/useTauri';

/** The top of a screen with no columns: only a place to hold the window by. */
export function Toolbar() {
  const { tauri } = useTauri();

  return (
    <header className="h-11 shrink-0 select-none" data-tauri-drag-region={tauri ? '' : undefined} />
  );
}
