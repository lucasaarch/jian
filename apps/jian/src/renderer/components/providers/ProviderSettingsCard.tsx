import { Menu } from '@base-ui/react/menu';
import type { LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { Card } from '../ui/Card';
import { RowContextMenu, rowMenuItem } from '../ui/RowContextMenu';

export function ProviderSettingsCard({
  name,
  icon,
  action,
  children,
}: {
  name: string;
  icon: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Card as="article" aria-label={name} padding="none" className="overflow-hidden">
      <div className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-1.5">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center">
            {icon}
          </span>
          <h3 className="truncate text-sm font-medium">{name}</h3>
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}

interface AccountAction {
  label: string;
  icon: LucideIcon;
  run: () => void;
  danger?: boolean;
}

export function ProviderAccountRow({
  name,
  detail,
  actionsFor = name,
  actions,
  disabled,
}: {
  name: string;
  detail: string;
  actionsFor?: string;
  actions: AccountAction[];
  disabled?: boolean;
}) {
  return (
    <RowContextMenu
      label={`Actions for ${actionsFor}`}
      tooltip="Account actions"
      className="group/account relative border-t border-glass-edge px-3.5 py-1.5"
      items={actions.map(({ label, icon: Icon, run, danger }, index) => (
        <Fragment key={label}>
          {danger && index > 0 ? (
            <Menu.Separator className="my-1 border-t border-glass-edge" />
          ) : null}
          <Menu.Item
            className={danger ? `${rowMenuItem} text-bad-ink` : rowMenuItem}
            disabled={disabled}
            onClick={run}
          >
            <Icon size={15} aria-hidden="true" />
            {label}
          </Menu.Item>
        </Fragment>
      ))}
    >
      {(trigger) => (
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="grid min-w-0 gap-0.5">
            <p className="text-sm wrap-anywhere">{name}</p>
            <p className="text-[11px] text-muted wrap-anywhere">{detail}</p>
          </div>
          <span className="pointer-events-none shrink-0 opacity-0 transition-opacity group-hover/account:pointer-events-auto group-hover/account:opacity-100 group-has-[:focus-visible]/account:pointer-events-auto group-has-[:focus-visible]/account:opacity-100 group-data-menu-open/account:pointer-events-auto group-data-menu-open/account:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 motion-reduce:transition-none">
            {trigger}
          </span>
        </div>
      )}
    </RowContextMenu>
  );
}
