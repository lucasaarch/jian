import { Menu } from '@base-ui/react/menu';
import type { LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { Card } from '../ui/Card';
import { RowContextMenu, rowMenuItem } from '../ui/RowContextMenu';

export function ProviderSettingsCard({
  name,
  icon,
  heading: Heading = 'h3',
  action,
  children,
}: {
  name: string;
  icon: ReactNode;
  heading?: 'h2' | 'h3';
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
          <Heading className="truncate text-sm font-medium">{name}</Heading>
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
  onOpen,
  tooltip = 'Account actions',
  actions,
  disabled,
}: {
  name: string;
  detail: string;
  actionsFor?: string;
  onOpen?: () => void;
  tooltip?: string;
  actions: AccountAction[];
  disabled?: boolean;
}) {
  const summary = (
    <>
      <span className="text-sm wrap-anywhere">{name}</span>
      <span className="text-[11px] text-muted wrap-anywhere">{detail}</span>
    </>
  );
  return (
    <RowContextMenu
      label={`Actions for ${actionsFor}`}
      tooltip={tooltip}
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
          {onOpen ? (
            <button
              type="button"
              onClick={onOpen}
              disabled={disabled}
              className="grid min-w-0 flex-1 gap-0.5 rounded-control text-left focus-visible:outline-2 focus-visible:outline-accent"
            >
              {summary}
            </button>
          ) : (
            <div className="grid min-w-0 gap-0.5">{summary}</div>
          )}
          <span className="pointer-events-none shrink-0 opacity-0 transition-opacity group-hover/account:pointer-events-auto group-hover/account:opacity-100 group-has-[:focus-visible]/account:pointer-events-auto group-has-[:focus-visible]/account:opacity-100 group-data-menu-open/account:pointer-events-auto group-data-menu-open/account:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 motion-reduce:transition-none">
            {trigger}
          </span>
        </div>
      )}
    </RowContextMenu>
  );
}
