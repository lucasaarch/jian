import type { ReactNode } from 'react';

/** Aligns leading, centered and trailing toolbar groups; peers inside each group use a 4px gap. */
export function ToolbarGroups({
  leading,
  center,
  trailing,
  trailingClassName,
  className = '',
  ariaLabel,
}: {
  leading?: ReactNode;
  center?: ReactNode;
  trailing?: ReactNode;
  trailingClassName?: string;
  className?: string;
  ariaLabel?: string;
}) {
  const group = 'flex min-w-0 items-center gap-1';
  return (
    <div
      role="toolbar"
      aria-label={ariaLabel}
      className={`${className} ${center ? 'grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]' : 'flex justify-between'} items-center`}
    >
      <div className={`${group} ${center ? '' : 'shrink-0'}`}>{leading}</div>
      {center && <div className={`${group} justify-center`}>{center}</div>}
      <div
        className={`${group} ${center ? 'justify-end' : (trailingClassName ?? 'ml-auto flex-1 justify-end')}`}
      >
        {trailing}
      </div>
    </div>
  );
}
