import { Collapsible } from '@base-ui/react/collapsible';
import type { AgentSummary, UpdateAgentRequest } from '@jian/protocol';
import { useId, useState } from 'react';
import { useGatewayMutations } from '../../hooks/useGatewayApi';
import { useChannels } from '../../hooks/useInspector';
import { useAgentSettings, useProactivity } from '../../hooks/useSettings';
import { listChannelAccounts, readChannelState } from '../../platform/gatewayApi';
import { AgentFace } from '../AgentFace';
import { Button } from '../Button';
import { ConfirmDialog } from '../ConfirmDialog';
import { unfolds } from '../chat/ToolCall';
import { ChannelStep } from '../creation/ChannelStep';
import { FaceActions } from '../FaceActions';
import { GrowingTextarea } from '../GrowingTextarea';
import { InputField } from '../InputField';
import { RoleBadge } from '../RoleBadge';
import { Switch } from '../Switch';
import { Group, Row, SettingsPage } from './parts';

/** Everything about one agent that the person may change. */
export function AgentPage({
  gatewayUrl,
  agent,
  onArchived,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  onArchived: () => void;
}) {
  return agent.canManage ? (
    <SettingsPage title={agent.name} badge={<RoleBadge role={agent.role} />}>
      <Identity gatewayUrl={gatewayUrl} agent={agent} />
      <OnItsOwn gatewayUrl={gatewayUrl} agentId={agent.id} />

      <Channels gatewayUrl={gatewayUrl} agentId={agent.id} />
      <Away gatewayUrl={gatewayUrl} agent={agent} onArchived={onArchived} />
    </SettingsPage>
  ) : (
    <SettingsPage
      title={agent.name}
      badge={<RoleBadge role={agent.role} />}
      intro="Only who made it, or an admin, can change it."
    >
      {null}
    </SettingsPage>
  );
}

function Identity({ gatewayUrl, agent }: { gatewayUrl: string; agent: AgentSummary }) {
  const { update } = useAgentSettings(gatewayUrl, agent.id);
  const instructions = useId();
  const now = {
    name: agent.name,
    description: agent.description,
    instructions: agent.instructions ?? '',
    avatar: agent.avatar,
  };
  // Only what the person changed, so what changes elsewhere meanwhile is neither hidden nor undone.
  const [edited, setEdited] = useState<Partial<typeof now>>({});
  const draft = { ...now, ...edited };
  const changes = Object.fromEntries(
    Object.entries(edited).filter(([key, value]) => value !== now[key as keyof typeof now]),
  ) as Partial<UpdateAgentRequest>;
  const changed = Object.keys(changes).length > 0;

  return (
    <form
      className="grid min-w-0 grid-cols-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && draft.name.trim())
          update.mutate(changes.name ? { ...changes, name: changes.name.trim() } : changes, {
            onSuccess: () => setEdited({}),
          });
      }}
    >
      <Group title="Identity">
        <div className="grid justify-items-center gap-3 px-5 pt-8 pb-4">
          <AgentFace agent={draft} pettable className="size-24 text-4xl font-semibold" />
          <FaceActions
            agent={draft}
            disabled={update.isPending}
            onChange={(avatar) => setEdited({ ...edited, avatar })}
          />
        </div>
        <div className="grid grid-cols-1 gap-4 p-5">
          <InputField
            label="Name"
            value={draft.name}
            maxLength={80}
            required
            onChange={(event) => setEdited({ ...edited, name: event.target.value })}
          />
          <InputField
            label="Description"
            value={draft.description}
            hint="What it is for, in a line."
            onChange={(event) => setEdited({ ...edited, description: event.target.value })}
          />
          <div className="grid grid-cols-1 gap-1.5">
            <label htmlFor={instructions} className="text-[13px] font-medium">
              Instructions
            </label>
            <GrowingTextarea
              id={instructions}
              value={draft.instructions}
              placeholder="How it should work, over what its role already says."
              onChange={(event) => setEdited({ ...edited, instructions: event.target.value })}
              className="max-h-96 min-h-28 w-full resize-none rounded-xl border border-glass-edge bg-glass-hover px-3.5 py-2.5 text-sm leading-relaxed font-normal outline-none transition-colors placeholder:text-muted/70 hover:bg-glass-press focus:border-ink/25 focus:bg-glass-press"
            />
          </div>
        </div>
        {changed ? (
          <div className="flex justify-end gap-1 px-5 py-3">
            <Button type="button" size="sm" variant="ghost" onClick={() => setEdited({})}>
              Discard
            </Button>
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={update.isPending || !draft.name.trim()}
            >
              Save
            </Button>
          </div>
        ) : null}
      </Group>
    </form>
  );
}

function OnItsOwn({ gatewayUrl, agentId }: { gatewayUrl: string; agentId: string }) {
  const { mode, save } = useProactivity(gatewayUrl, agentId);
  if (!mode) return null;

  return (
    <Group title="On its own">
      {/* One of the group to it: the line between the two goes with the second. */}
      <div>
        <Row title="Proactive" note="Looks around and speaks up without being asked.">
          {/* Switched on it suggests: that it acts is said apart. */}
          <Switch
            label="Proactive"
            checked={mode !== 'off'}
            onChange={(on) => save(on ? 'suggest' : 'off')}
          />
        </Row>
        <Collapsible.Root open={mode !== 'off'}>
          <Collapsible.Panel className={unfolds}>
            <div className="border-t border-glass-edge">
              <Row title="Can act on its own" note="Otherwise it only suggests.">
                <Switch
                  label="Can act on its own"
                  checked={mode === 'act'}
                  onChange={(acts) => save(acts ? 'act' : 'suggest')}
                />
              </Row>
            </div>
          </Collapsible.Panel>
        </Collapsible.Root>
      </div>
    </Group>
  );
}

function Channels({ gatewayUrl, agentId }: { gatewayUrl: string; agentId: string }) {
  const mutations = useGatewayMutations(gatewayUrl);
  // A build without channels has no route for them.
  const { isSuccess } = useChannels(gatewayUrl, agentId);
  return isSuccess ? (
    <section aria-label="Channels" className="px-1">
      <ChannelStep
        gatewayUrl={gatewayUrl}
        agentId={agentId}
        listChannels={(signal) => listChannelAccounts(gatewayUrl, agentId, signal)}
        createChannel={(request) => mutations.createChannel(agentId, request)}
        pairChannel={mutations.pairChannel}
        readChannel={(id, signal) => readChannelState(gatewayUrl, id, signal)}
      />
    </section>
  ) : null;
}

function Away({
  gatewayUrl,
  agent,
  onArchived,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  onArchived: () => void;
}) {
  const { archive } = useAgentSettings(gatewayUrl, agent.id);
  const [asking, setAsking] = useState(false);

  return (
    <Group title="Archive">
      <Row
        title={`Put ${agent.name} away`}
        note="It stops working and leaves the app. What it said and knows is kept."
      >
        <Button type="button" size="sm" className="text-bad" onClick={() => setAsking(true)}>
          Archive
        </Button>
      </Row>
      <ConfirmDialog
        open={asking}
        title={`Archive ${agent.name}?`}
        text="It stops working at once and leaves the app. There is no way here to bring it back yet."
        action="Archive"
        busy={archive.isPending}
        onOpenChange={setAsking}
        onConfirm={() =>
          archive.mutate(undefined, {
            onSuccess: () => {
              setAsking(false);
              onArchived();
            },
          })
        }
      />
    </Group>
  );
}
