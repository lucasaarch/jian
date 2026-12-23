'use client';

import { Popover } from '@base-ui/react/popover';
import { useQuery } from '@tanstack/react-query';
import { ProviderLogo } from '../../components/ui';
import type { SubscriptionUsage } from '../../lib/api';
import { LOCALE } from '../../lib/format';
import { queries } from '../../lib/query/profile';

type Window = NonNullable<SubscriptionUsage['fiveHour']>;

/** Past this share a window is close to running out; past the second, it as good as has. */
const NEAR = 80;
const OUT = 95;

const ink = (used: number) => (used >= OUT ? 'text-bad' : used >= NEAR ? 'text-warn' : 'text-ink');
const fill = (used: number) => (used >= OUT ? 'bg-bad' : used >= NEAR ? 'bg-warn' : 'bg-ink/70');

const nameOf = (subscription: SubscriptionUsage) =>
  subscription.provider === 'codex' ? 'Codex' : 'Claude';

/** What a subscription reports: Codex its weekly window alone, Claude a five-hour one beside it. */
function windowsOf(subscription: SubscriptionUsage): { label: string; window: Window }[] {
  if (subscription.status !== 'available') return [];
  return [
    ...(subscription.provider !== 'codex' && subscription.fiveHour
      ? [{ label: '5-hour window', window: subscription.fiveHour }]
      : []),
    ...(subscription.weekly ? [{ label: 'Weekly window', window: subscription.weekly }] : []),
  ];
}

function Bar({ used, className }: { used: number; className: string }) {
  return (
    <span className={`relative block overflow-hidden rounded-full bg-ink/12 ${className}`}>
      <span
        className={`absolute inset-y-0 left-0 rounded-full ${fill(used)}`}
        style={{ width: `${Math.min(100, used)}%` }}
      />
    </span>
  );
}

/** One subscription's remaining share, with its provider mark in the middle. */
function StatusRing({ subscription }: { subscription: SubscriptionUsage }) {
  const used = Math.max(...windowsOf(subscription).map(({ window }) => window.usedPercent));
  const provider = subscription.provider === 'codex' ? 'openai' : 'anthropic';
  const circumference = 2 * Math.PI * 11;
  return (
    <span
      className="grid justify-items-center"
      title={`${nameOf(subscription)}: ${used.toFixed(0)}% used`}
    >
      <span className="relative grid size-8 place-items-center">
        <svg
          className={`absolute inset-0 -rotate-90 ${ink(used)}`}
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <circle
            cx="12"
            cy="12"
            r="11"
            fill="none"
            stroke="currentColor"
            strokeOpacity=".14"
            strokeWidth="2"
          />
          <circle
            cx="12"
            cy="12"
            r="11"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - Math.min(100, used) / 100)}
            strokeLinecap="round"
          />
        </svg>
        <ProviderLogo kind={provider} size={13} />
      </span>
    </span>
  );
}

function Details({
  subscription,
  className,
}: {
  subscription: SubscriptionUsage;
  className?: string;
}) {
  const windows = windowsOf(subscription);
  return (
    <section className={`grid gap-2.5 ${className ?? ''}`}>
      <h3 className="m-0 flex items-center gap-2 text-[13px] font-medium">
        <ProviderLogo kind={subscription.provider === 'codex' ? 'openai' : 'anthropic'} size={14} />
        {nameOf(subscription)}
      </h3>
      {windows.map(({ label, window }) => (
        <div key={label} className="grid gap-1.5">
          <div className="flex items-baseline justify-between gap-3 text-xs text-muted">
            {label}
            <span className={`font-medium tabular-nums ${ink(window.usedPercent)}`}>
              {window.usedPercent.toFixed(0)}% used
            </span>
          </div>
          <Bar used={window.usedPercent} className="h-1.5 w-full" />
          {window.resetsAt && (
            <p className="m-0 text-xs text-muted">
              Resets{' '}
              {new Date(window.resetsAt).toLocaleString(LOCALE, {
                weekday: 'short',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </p>
          )}
        </div>
      ))}
    </section>
  );
}

/**
 * Claude and Codex subscription usage in the workspace rail: a ring per provider, amber near the
 * limit and red at it. It opens a popover with each window and when it resets. A subscription that
 * has said nothing yet is left out: Claude's limits come only with its answers.
 */
export function SubscriptionMeter() {
  // The account each provider runs on now: another account's windows are in its row, under
  // Providers, and would only crowd the bar.
  const usage = (useQuery(queries.subscriptionUsage()).data ?? []).filter(
    (subscription) => subscription.active !== false && windowsOf(subscription).length > 0,
  );
  if (!usage.length) return null;

  return (
    <Popover.Root>
      <Popover.Trigger
        className="flex flex-col items-center gap-2 rounded-xl p-0 text-ink outline-none transition-colors hover:bg-glass-hover focus-visible:ring-2 focus-visible:ring-accent"
        aria-label={`Subscription limits: ${usage.map((item) => `${nameOf(item)} ${Math.max(...windowsOf(item).map(({ window }) => window.usedPercent)).toFixed(0)}% used`).join(', ')}`}
      >
        {usage.map((subscription) => (
          <StatusRing
            key={subscription.providerId ?? subscription.provider}
            subscription={subscription}
          />
        ))}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="right" align="end" sideOffset={8} className="z-50">
          <Popover.Popup className="glass-popup grid w-72 origin-(--transform-origin) gap-3 p-4 text-[13px] text-ink outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-starting-style:scale-[0.97] data-starting-style:opacity-0">
            <header className="grid gap-0.5">
              <Popover.Title className="m-0 text-[13px] font-medium">
                Subscription limits
              </Popover.Title>
              <p className="m-0 text-xs leading-relaxed text-muted">
                Shared by every agent on this gateway. A window used up stops that subscription
                until it resets.
              </p>
            </header>
            {usage.map((subscription, index) => (
              <Details
                key={subscription.providerId ?? subscription.provider}
                subscription={subscription}
                className={index ? 'border-t border-glass-edge pt-3' : undefined}
              />
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
