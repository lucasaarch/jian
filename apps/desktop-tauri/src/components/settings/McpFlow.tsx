import type { AgentSummary, ConnectorAccountView } from '@jian/protocol';
import { LogIn, Pencil, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { useMcpActions, useMcpServers } from '../../hooks/useMcp';
import { createRequest, updateRequest } from '../../lib/mcpForm';
import { openLink, webAddress } from '../../platform/openExternalUrl';
import type { MenuAction } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { McpDialog } from './McpDialog';
import { McpLoginDialog } from './McpLoginDialog';

/** What a screen of MCP servers may start. */
export interface Flow {
  /** Asks what a new server takes. For one agent alone when `only` is given. */
  add: (only?: AgentSummary) => void;
  /**
   * What the person may do to a server, which is nothing to one they may not manage. `extra` goes
   * after Edit.
   */
  actionsOf: (server: ConnectorAccountView, extra?: MenuAction[]) => MenuAction[];
}

/**
 * The dialogs that adding, changing, signing in to and deleting an MCP server go through, and what
 * opens them. The screen that lists the servers says where.
 */
export function McpFlow({
  gatewayUrl,
  stdio,
  children,
}: {
  gatewayUrl: string;
  /** Whether a program may be run here: not in every gateway. */
  stdio: boolean;
  children: (flow: Flow) => ReactNode;
}) {
  const { add, change, remove, startLogin, finishLogin } = useMcpActions(gatewayUrl);
  // The server stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<ConnectorAccountView | null>(null);
  const [only, setOnly] = useState<AgentSummary | undefined>();
  const [asking, setAsking] = useState<'add' | 'edit' | 'remove' | 'login' | null>(null);
  const onOpenChange = (open: boolean) => {
    if (!open) setAsking(null);
  };
  // What a change starts from is how the gateway describes the server: its address, the names of
  // its headers. Shared with the page that lists, and what says which servers sign in.
  const { data: described } = useMcpServers(gatewayUrl);
  const edited = described?.find(({ id }) => id === chosen?.id);

  const signIn = (server: ConnectorAccountView) =>
    startLogin.mutate(server.id, {
      onSuccess: ({ authorizationUrl }) => {
        const address = webAddress(authorizationUrl);
        if (address) void openLink(address);
        setChosen(server);
        setAsking('login');
      },
    });
  const ask = (server: ConnectorAccountView, what: 'edit' | 'remove') => {
    setChosen(server);
    if (what === 'edit') change.reset();
    setAsking(what);
  };

  const flow: Flow = {
    add: (agent) => {
      setOnly(agent);
      add.reset();
      setAsking('add');
    },
    actionsOf: (server, extra = []) =>
      server.canManage
        ? [
            { label: 'Edit', icon: Pencil, onSelect: () => ask(server, 'edit') },
            ...extra,
            ...(described?.find(({ id }) => id === server.id)?.auth === 'oauth'
              ? [{ label: 'Sign in', icon: LogIn, onSelect: () => signIn(server) }]
              : []),
            {
              label: 'Delete',
              icon: Trash2,
              danger: true,
              onSelect: () => ask(server, 'remove'),
            },
          ]
        : [],
  };

  return (
    <>
      {children(flow)}
      <McpDialog
        open={asking === 'add'}
        only={only}
        stdio={stdio}
        busy={add.isPending}
        error={add.error ? messageOf(add.error) : undefined}
        onDirty={add.reset}
        onSubmit={(form) => {
          const made = createRequest(
            form,
            only ? { type: 'agents', agents: [only.id] } : { type: 'shared' },
          );
          add.mutate(made, {
            onSuccess: (server) => {
              setAsking(null);
              if (made.oauth) signIn(server);
              else toast.success(`${server.name} was added.`);
            },
          });
        }}
        onOpenChange={onOpenChange}
      />
      <McpDialog
        open={asking === 'edit'}
        server={edited ?? null}
        stdio={stdio}
        busy={change.isPending}
        error={change.error ? messageOf(change.error) : undefined}
        onDirty={change.reset}
        onSubmit={(form) => {
          if (!chosen) return;
          const what = updateRequest(form);
          change.mutate(
            { id: chosen.id, ...what },
            {
              onSuccess: (server) => {
                setAsking(null);
                if (server.status === 'needsSignIn') signIn(server);
                else toast.success(`${server.name} was saved.`);
              },
            },
          );
        }}
        onOpenChange={onOpenChange}
      />
      <McpLoginDialog
        open={asking === 'login'}
        name={chosen?.name ?? ''}
        busy={finishLogin.isPending}
        onFinish={(answer) =>
          chosen &&
          finishLogin.mutate(
            { id: chosen.id, ...answer },
            {
              onSuccess: () => {
                setAsking(null);
                toast.success(`Signed in to ${chosen.name}.`);
              },
            },
          )
        }
        onOpenChange={onOpenChange}
      />
      <ConfirmDialog
        open={asking === 'remove'}
        title={`Delete ${chosen?.name ?? ''}?`}
        text="No agent has its tools any more, and what it was signed in with is forgotten."
        action="Delete"
        busy={remove.isPending}
        onOpenChange={onOpenChange}
        onConfirm={() => {
          if (chosen) remove.mutate(chosen.id, { onSuccess: () => setAsking(null) });
        }}
      />
    </>
  );
}
