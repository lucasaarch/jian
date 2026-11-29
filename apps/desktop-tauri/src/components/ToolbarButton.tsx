import type { LucideIcon } from 'lucide-react';

interface ToolbarButtonProps {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
}

export function ToolbarButton({ label, icon: Icon, onClick }: ToolbarButtonProps) {
  return (
    <button
      aria-label={label}
      className="grid size-7 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      onClick={onClick}
      title={label}
      type="button"
    >
      <Icon aria-hidden="true" size={16} strokeWidth={1.5} />
    </button>
  );
}
