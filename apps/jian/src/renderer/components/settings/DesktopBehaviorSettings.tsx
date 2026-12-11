import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import type { DesktopPreference } from '../../../shared/desktop';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Switch } from '../ui/Switch';

const preferencesKey = ['desktop', 'preferences'] as const;

export function DesktopBehaviorSettings() {
  const client = useQueryClient();
  const startupId = useId();
  const notificationsId = useId();
  const restoreConversation = useWorkspaceStore((state) => state.restoreLastConversation);
  const setRestoreConversation = useWorkspaceStore((state) => state.setRestoreLastConversation);
  const preferences = useQuery({
    queryKey: preferencesKey,
    queryFn: () => window.jian.preferences(),
    retry: false,
  });
  const update = useMutation({
    mutationFn: ({ key, checked }: { key: DesktopPreference; checked: boolean }) =>
      window.jian.setPreference(key, checked),
    onSuccess: (saved) => client.setQueryData(preferencesKey, saved),
    onError: () => client.invalidateQueries({ queryKey: preferencesKey }),
  });
  const busy = preferences.isPending || update.isPending;
  const current = preferences.data;
  const updatePreference = (key: DesktopPreference) => (checked: boolean) =>
    update.mutate({ key, checked });

  return (
    <>
      <section aria-labelledby={startupId} className="grid gap-3" aria-busy={busy}>
        <h2 id={startupId} className="text-sm font-semibold">
          Startup
        </h2>
        <Card padding="none" className="divide-y divide-glass-edge">
          <PreferenceRow
            label="Open at login"
            detail={
              current?.openAtLogin === null
                ? 'Available in installed macOS and Windows builds.'
                : 'Start Jian when you sign in to your computer.'
            }
            checked={current?.openAtLogin === true}
            disabled={busy || current?.openAtLogin == null}
            onChange={updatePreference('openAtLogin')}
          />
          <PreferenceRow
            label="Restore last conversation"
            detail="Reopen your last conversation when Jian starts."
            checked={restoreConversation}
            onChange={setRestoreConversation}
          />
        </Card>
      </section>
      <section aria-labelledby={notificationsId} className="grid gap-3" aria-busy={busy}>
        <h2 id={notificationsId} className="text-sm font-semibold">
          Notifications
        </h2>
        <p className="text-sm text-muted">
          {current?.notificationsSupported === false
            ? 'Desktop notifications are unavailable on this system.'
            : 'Shown when Jian has an open window and you’re away from the conversation.'}
        </p>
        <Card padding="none" className="divide-y divide-glass-edge">
          <PreferenceRow
            label="Completed replies"
            detail="When an agent finishes responding."
            checked={current?.notifyCompleted === true}
            disabled={busy || !current?.notificationsSupported}
            onChange={updatePreference('notifyCompleted')}
          />
          <PreferenceRow
            label="Needs attention"
            detail="When a conversation is waiting for your input or a reply fails."
            checked={current?.notifyAttention === true}
            disabled={busy || !current?.notificationsSupported}
            onChange={updatePreference('notifyAttention')}
          />
        </Card>
      </section>
      {preferences.isError || update.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
          <p>
            {preferences.isError
              ? 'Could not load desktop preferences.'
              : update.error?.message.replace(/^Error invoking remote method '[^']+': Error: /, '')}
          </p>
          {preferences.isError ? (
            <Button
              type="button"
              size="field"
              variant="ghost"
              onClick={() => void preferences.refetch()}
            >
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function PreferenceRow({
  label,
  detail,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  detail: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="grid gap-1">
        <h3 id={id} className="text-sm font-medium">
          {label}
        </h3>
        <p id={`${id}-detail`} className="text-sm text-muted">
          {detail}
        </p>
      </div>
      <Switch
        labelledBy={id}
        describedBy={`${id}-detail`}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  );
}
