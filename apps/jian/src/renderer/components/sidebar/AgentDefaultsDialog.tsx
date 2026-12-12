import type {
  GetAgentDefaultsResponse,
  GetGatewayDefaultsResponse,
  SaveAgentDefaultsData,
} from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { agentDefaultsQuery, saveAgentDefaultsMutation } from '../../queries/gateway-defaults';
import { DefaultFields } from '../settings/DefaultsSettings';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Overlay, OverlayActions } from '../ui/Overlay';
import { ToolbarButton } from '../ui/ToolbarButton';
import type { AgentDialogProps } from './AgentActionDialog';

type Overrides = GetAgentDefaultsResponse['overrides'];
type Field = keyof GetGatewayDefaultsResponse;
type Change = { value: Overrides } | { inherit: true };
type Edits = Partial<Record<Field, Change>>;

export function AgentDefaultsDialog({ agent, open, onClose, onExitComplete }: AgentDialogProps) {
  const client = useQueryClient();
  const settings = useQuery({ ...agentDefaultsQuery(agent.gatewayId, agent.id), enabled: open });
  const save = useMutation(saveAgentDefaultsMutation(client, agent.gatewayId, agent.id));
  const [edits, setEdits] = useState<Edits>({});
  const inherited = settings.data?.inherited;
  const overrides = { ...settings.data?.overrides };
  const patch: SaveAgentDefaultsData['body'] = { values: {}, inherit: [] };
  for (const field of Object.keys(edits) as Field[]) {
    const edit = edits[field];
    if (!edit) continue;
    if ('inherit' in edit) {
      delete overrides[field];
      patch.inherit.push(field);
    } else {
      Object.assign(overrides, edit.value);
      Object.assign(patch.values, edit.value);
    }
  }

  return (
    <Overlay
      title="Agent defaults"
      size="page"
      veilActions
      closeButton={false}
      open={open}
      onOpenChange={(next) => {
        if (!next && !save.isPending) onClose();
      }}
      onExitComplete={onExitComplete}
    >
      <div className="grid gap-5 p-7">
        <header className="grid gap-1">
          <h2 className="text-lg font-semibold">Agent defaults</h2>
          <p className="text-sm text-muted">
            Choose which settings {agent.name} follows from the gateway and which to customize.
          </p>
        </header>
        {settings.isPending ? (
          <p role="status" className="text-sm text-muted">
            Loading defaults…
          </p>
        ) : null}
        {settings.isError ? (
          <div role="alert" className="grid justify-items-start gap-2 text-sm text-bad">
            <p>{settings.error.message}</p>
            <Button type="button" onClick={() => void settings.refetch()}>
              Retry
            </Button>
          </div>
        ) : null}
        {inherited ? (
          <DefaultFields
            gatewayId={agent.gatewayId}
            values={{ ...inherited, ...overrides }}
            disabled={save.isPending}
            onChange={(changes) => {
              for (const field of Object.keys(changes) as Field[]) {
                setEdits((current) => ({ ...current, [field]: { value: changes } }));
              }
            }}
            wrap={(field, label, render) =>
              Object.hasOwn(overrides, field) ? (
                render(
                  <ToolbarButton
                    compact
                    icon={RotateCcw}
                    label={`Use gateway default for ${label}`}
                    tooltip="Use gateway default"
                    disabled={save.isPending}
                    onClick={() =>
                      setEdits((current) => ({ ...current, [field]: { inherit: true } }))
                    }
                  />,
                )
              ) : (
                <Card className="flex items-center justify-between gap-3">
                  <div className="grid min-w-0 gap-1">
                    <p className="text-sm font-semibold">{label}</p>
                    <p className="text-xs text-muted">Uses gateway default</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    aria-label={`Override ${label}`}
                    disabled={save.isPending}
                    onClick={() =>
                      setEdits((current) => ({
                        ...current,
                        [field]: { value: { [field]: inherited[field] } },
                      }))
                    }
                  >
                    Override
                  </Button>
                </Card>
              )
            }
          />
        ) : null}
        {save.isError ? (
          <p role="alert" className="text-sm text-bad">
            {save.error.message}
          </p>
        ) : null}
      </div>
      <OverlayActions>
        <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={!settings.data || !Object.keys(edits).length || save.isPending}
          onClick={() => save.mutate(patch, { onSuccess: onClose })}
        >
          {save.isPending ? 'Saving…' : 'Save defaults'}
        </Button>
      </OverlayActions>
    </Overlay>
  );
}
