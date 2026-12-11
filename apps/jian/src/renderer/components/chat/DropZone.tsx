import { Paperclip } from 'lucide-react';
import { type DragEvent, type ReactNode, useRef, useState } from 'react';

const hasFiles = ({ dataTransfer }: DragEvent) => dataTransfer.types.includes('Files');

/** What files may be let go of over, anywhere in it. */
export function DropZone({
  label,
  onDrop,
  className = '',
  disabled = false,
  children,
}: {
  /** What letting them go does. */
  label: string;
  onDrop: (files: File[]) => void;
  className?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  // Going over what is inside it leaves it and comes into it, one for each.
  const depth = useRef(0);
  const leave = () => {
    depth.current = 0;
    setOver(false);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the button does the same for the keyboard.
    <div
      className={`relative ${className}`}
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setOver(!disabled);
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
      }}
      onDragLeave={(event) => {
        if (!hasFiles(event)) return;
        depth.current -= 1;
        if (depth.current <= 0) leave();
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        leave();
        if (!disabled) onDrop([...event.dataTransfer.files]);
      }}
    >
      {children}
      {over && !disabled ? (
        <div className="pointer-events-none absolute inset-3 z-40 grid animate-[preview-in_160ms_ease-out] place-items-center rounded-composer border border-dashed border-ink/30 bg-canvas/85 motion-reduce:animate-none">
          <p className="flex items-center gap-2 text-sm text-muted">
            <Paperclip size={16} strokeWidth={1.6} aria-hidden="true" /> {label}
          </p>
        </div>
      ) : null}
    </div>
  );
}
