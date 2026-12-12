import type { ReactNode } from 'react';

export function DefaultFieldLabel({
  fieldId,
  children,
  action,
}: {
  fieldId: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      <label htmlFor={fieldId} className="text-sm font-semibold">
        {children}
      </label>
      {action}
    </div>
  );
}
