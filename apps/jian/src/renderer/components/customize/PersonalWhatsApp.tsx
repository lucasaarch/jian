import {
  connectPersonalWhatsApp,
  disconnectPersonalWhatsApp,
  getPersonalWhatsApp,
} from '@jian/protocol';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { LOCAL_GATEWAY_ID } from '../../../shared/desktop';
import { gatewayRequest, readJson } from '../../api/client';
import whatsapp from '../../assets/plugin-logos/whatsapp.svg?no-inline';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { AgentFace } from '../avatar/AgentFace';
import { ToolbarItem } from '../shell/slots';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Overlay, OverlayActions } from '../ui/Overlay';
import { Page } from '../ui/Page';
import { Select } from '../ui/Select';
import { toast } from '../ui/Toaster';
import {
  OfficialPluginExampleDialog,
  OfficialPluginExamples,
  OfficialPluginMark,
} from './OfficialPluginDetails';
import { PluginInformationSection } from './PluginInformation';

export function PersonalWhatsApp({
  agents,
  onBack,
  onStartExample,
}: {
  agents: readonly WorkspaceAgent[];
  onBack: () => void;
  onStartExample: (agent: WorkspaceAgent, prompt: string) => void;
}) {
  const [agentId, setAgentId] = useState<string>();
  const [setup, setSetup] = useState(false);
  const [example, setExample] = useState<string>();
  const statuses = useQueries({ queries: agents.map((agent) => connectionQuery(agent.id)) });

  const accounts = agents.flatMap((agent, index) => {
    const status = statuses[index]?.data;
    return status?.status === 'connected' ? [{ agent, status }] : [];
  });
  const connectable = agents.filter(
    (agent) => !accounts.some((account) => account.agent.id === agent.id),
  );
  const agent = agents.find(({ id }) => id === agentId) ?? connectable[0];
  const pairing = statuses[agents.findIndex(({ id }) => id === agent?.id)]?.data;
  const qr = pairing?.qr;
  const stopped = pairing?.status === 'error' && !pairing.retrying;

  return (
    <>
      <ToolbarItem placement="start">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
          <button type="button" onClick={onBack} className="truncate text-muted hover:text-ink">
            Plugins
          </button>
          <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
          <span aria-current="page" className="truncate text-ink">
            WhatsApp
          </span>
        </nav>
      </ToolbarItem>
      <Page
        title="WhatsApp"
        leading={<img src={whatsapp} alt="" className="size-9 shrink-0 dark:invert" />}
        badge={
          <span className="rounded-full bg-glass-press px-2 py-0.5 text-xs text-muted">Jian</span>
        }
        byline="By Jian · Read conversations and send messages from your personal account."
        titleActions={
          <Button
            type="button"
            variant="primary"
            size="field"
            onClick={() => {
              setAgentId(connectable[0]?.id);
              setSetup(true);
            }}
            disabled={!connectable.length && agents.length > 0}
            aria-haspopup="dialog"
          >
            {accounts.length ? 'Connect another account' : 'Connect'}
          </Button>
        }
      >
        <div className="grid gap-8">
          <OfficialPluginExamples
            plugin={{ id: 'whatsapp', name: 'WhatsApp' }}
            logo={whatsapp}
            onChoose={setExample}
          />
          {accounts.length ? (
            <section aria-label="Connected Accounts" className="grid gap-2">
              <h2 className="text-sm font-medium">
                Connected Accounts <span className="text-muted">({accounts.length})</span>
              </h2>
              {accounts.map(({ agent, status }) => (
                <ConnectedAccount key={agent.id} agent={agent} accountId={status.accountId} />
              ))}
            </section>
          ) : null}
          <PluginInformationSection
            rows={[
              { label: 'Category', value: 'Communication' },
              { label: 'Developer', value: 'Jian' },
            ]}
            notice="The connected agent can read saved WhatsApp messages and send messages on request. Incoming messages do not trigger replies."
          />
        </div>
      </Page>
      {setup ? (
        <Overlay
          open
          onOpenChange={setSetup}
          title="Connect WhatsApp"
          size="form"
          bodyScrollable={false}
        >
          <div className="grid max-h-[calc(100dvh-6rem)] gap-4 overflow-y-auto p-7">
            <h2 className="pr-10 text-lg font-semibold">Connect WhatsApp</h2>
            <div className={`grid gap-5 ${agent ? 'sm:grid-cols-[minmax(0,1fr)_auto]' : ''}`}>
              <div className="grid min-w-0 content-start gap-4">
                <p className="text-sm text-muted">
                  Choose an agent to use your WhatsApp on request. Incoming messages do not trigger
                  replies.
                </p>
                {connectable.length ? (
                  <Select
                    label="Agent"
                    look="field"
                    value={agent?.id ?? null}
                    onChange={setAgentId}
                    options={connectable.map((option) => ({
                      value: option.id,
                      label: option.name,
                      icon: <AgentFace agent={option} className="size-5" />,
                    }))}
                  />
                ) : (
                  <p className="text-sm">Create a local agent to connect WhatsApp.</p>
                )}
                {agent ? (
                  <Pairing key={agent.id} agentId={agent.id} onFinished={() => setSetup(false)} />
                ) : null}
              </div>
              {agent ? (
                <div className="grid aspect-square w-48 max-w-full place-items-center justify-self-center">
                  {qr ? (
                    <img
                      src={qr}
                      alt="WhatsApp pairing code"
                      className="size-full rounded-panel bg-white"
                    />
                  ) : (
                    <div
                      className="grid size-full place-content-center justify-items-center gap-2 rounded-panel border border-glass-edge bg-panel p-3 text-center text-sm text-muted"
                      role="status"
                    >
                      {stopped ? (
                        'QR code unavailable'
                      ) : (
                        <>
                          <LoaderCircle
                            aria-hidden="true"
                            size={20}
                            className="motion-safe:animate-spin"
                          />
                          {pairing?.retrying ? 'Getting a new QR code…' : 'Waiting for QR code…'}
                        </>
                      )}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </Overlay>
      ) : null}
      <OfficialPluginExampleDialog
        agents={accounts.map(({ agent }) => agent)}
        loading={statuses.some((status) => status.isPending)}
        open={example !== undefined}
        onOpenChange={(open) => {
          if (!open) setExample(undefined);
        }}
        onChoose={(agent) => {
          if (example) onStartExample(agent, example);
          setExample(undefined);
        }}
      />
    </>
  );
}

function ConnectedAccount({
  agent,
  accountId,
}: {
  agent: WorkspaceAgent;
  accountId: string | null;
}) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const disconnect = useMutation({
    mutationFn: () =>
      readJson(
        disconnectPersonalWhatsApp({
          ...gatewayRequest(LOCAL_GATEWAY_ID),
          path: { agentId: agent.id },
        }),
      ),
    onSuccess: async (data) => {
      client.setQueryData(connectionQuery(agent.id).queryKey, data);
      await client.invalidateQueries({ queryKey: ['agent-skills', LOCAL_GATEWAY_ID, agent.id] });
    },
  });

  return (
    <Card className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <OfficialPluginMark plugin="whatsapp" logo={whatsapp} className="size-4 shrink-0" />
          <div className="min-w-0">
            <p className="truncate font-medium">{accountId?.split('@')[0] ?? 'WhatsApp account'}</p>
            <p className="truncate text-sm text-muted">Linked agent: {agent.name}</p>
          </div>
        </div>
        <Button
          type="button"
          size="field"
          onClick={() => {
            disconnect.reset();
            setConfirm(true);
          }}
        >
          Disconnect
        </Button>
      </div>
      <Overlay
        title="Disconnect WhatsApp?"
        open={confirm}
        onOpenChange={(open) => {
          if (!disconnect.isPending) setConfirm(open);
        }}
        size="form"
        closeButton={false}
      >
        <div className="grid gap-3 p-7">
          <h2 className="text-lg font-semibold">Disconnect WhatsApp?</h2>
          <p className="text-sm text-muted">
            This removes the connection for {agent.name} and deletes this agent’s saved WhatsApp
            history in Jian.
          </p>
          {disconnect.error ? (
            <p role="alert" className="text-sm text-bad">
              {disconnect.error.message}
            </p>
          ) : null}
        </div>
        <OverlayActions>
          <Button
            type="button"
            variant="ghost"
            disabled={disconnect.isPending}
            onClick={() => setConfirm(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="danger"
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            Disconnect and delete history
          </Button>
        </OverlayActions>
      </Overlay>
    </Card>
  );
}

function connectionQuery(agentId: string) {
  return {
    queryKey: ['personal-whatsapp', agentId] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      readJson(
        getPersonalWhatsApp({ ...gatewayRequest(LOCAL_GATEWAY_ID, signal), path: { agentId } }),
      ),
  };
}

function Pairing({ agentId, onFinished }: { agentId: string; onFinished: () => void }) {
  const client = useQueryClient();
  const key = ['personal-whatsapp', agentId] as const;
  const [confirm, setConfirm] = useState(false);
  const path = { agentId };
  const status = useQuery({
    ...connectionQuery(agentId),
    refetchInterval: ({ state }) =>
      state.data?.status === 'connecting' || state.data?.status === 'qr' || state.data?.retrying
        ? 1500
        : false,
  });
  const change = useMutation({
    mutationFn: (disconnect: boolean) => {
      const request = { ...gatewayRequest(LOCAL_GATEWAY_ID), path };
      return readJson(
        disconnect ? disconnectPersonalWhatsApp(request) : connectPersonalWhatsApp(request),
      );
    },
    onSuccess: async (data, disconnect) => {
      setConfirm(false);
      client.setQueryData(key, data);
      await client.invalidateQueries({ queryKey: key });
      if (disconnect || data.status === 'connected') onFinished();
    },
  });
  const connection = status.data;
  const pending =
    connection?.status === 'connecting' || connection?.status === 'qr' || connection?.retrying;
  const previousStatus = useRef<typeof connection>(undefined);
  const autoStarted = useRef(false);
  const { mutate } = change;
  const failure = change.error?.message ?? status.error?.message ?? connection?.error;
  const notified = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (failure && failure !== notified.current) {
      toast.error('WhatsApp connection', {
        description: failure,
        id: `personal-whatsapp-${agentId}`,
      });
      notified.current = failure;
    }
    if (connection?.qr || connection?.status === 'connected') {
      notified.current = undefined;
      toast.dismiss(`personal-whatsapp-${agentId}`);
    }
  }, [agentId, connection?.qr, connection?.status, failure]);
  useEffect(() => {
    const previous = previousStatus.current;
    previousStatus.current = connection;
    if (connection?.status === 'connected' && previous && previous.status !== 'connected') {
      void client.invalidateQueries({ queryKey: ['agent-skills', LOCAL_GATEWAY_ID, agentId] });
      onFinished();
    }
  }, [agentId, client, connection, onFinished]);
  useEffect(() => {
    if (autoStarted.current || !connection) return;
    autoStarted.current = true;
    if (connection.status === 'disconnected' && !connection.error) mutate(false);
  }, [connection, mutate]);
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted">
        Recent history syncs when WhatsApp makes it available. New messages are saved as they
        arrive.
      </p>
      {connection?.qr ? (
        <p className="text-sm">Scan this code from Linked Devices in WhatsApp.</p>
      ) : pending || change.isPending ? (
        <p role="status" className="text-sm">
          Connecting…
        </p>
      ) : null}
      {connection?.status === 'connected' ? (
        <p role="status" className="text-sm">
          Connected {connection.accountId?.split('@')[0]}
        </p>
      ) : null}

      {confirm ? (
        <p className="text-sm">
          Disconnecting deletes this agent’s saved WhatsApp history in Jian.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {connection &&
        !pending &&
        (connection.error || connection.status === 'error' || change.error) ? (
          <Button type="button" onClick={() => change.mutate(false)} disabled={change.isPending}>
            Retry connection
          </Button>
        ) : null}
        {connection && (pending || connection.status === 'connected' || connection.error) ? (
          <Button
            type="button"
            disabled={change.isPending}
            onClick={() => (confirm ? change.mutate(true) : setConfirm(true))}
          >
            {confirm ? 'Disconnect and delete history' : 'Disconnect'}
          </Button>
        ) : null}
        {confirm ? (
          <Button type="button" disabled={change.isPending} onClick={() => setConfirm(false)}>
            Cancel
          </Button>
        ) : null}
        {status.isError ? (
          <Button type="button" onClick={() => void status.refetch()}>
            Retry
          </Button>
        ) : null}
      </div>
    </div>
  );
}
