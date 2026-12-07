import type { AgentSummary, ConnectorAccountView, ConnectorScopeView } from '@jian/protocol';
import { LogIn, Pencil, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { useMcpActions, useMcpServers } from '../../hooks/useMcp';
import { useConnectWait } from '../../hooks/usePlugins';
import { createRequest, updateRequest } from '../../lib/mcpForm';
import type { McpServerView } from '../../lib/mcpServer';
import { openLink, webAddress } from '../../platform/openExternalUrl';
import type { MenuAction } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { McpDialog } from './McpDialog';
import { McpLoginDialog } from './McpLoginDialog';

/** What a screen of MCP servers may start. */
export interface Flow {
  /** Asks what a new server takes. For one agent alone when `only` is given. */
  add: (only?: AgentSummary) => void;
  /** What the person may do to a server. `extra` goes after Edit. */
  actionsOf: (server: ConnectorAccountView, extra?: MenuAction[]) => MenuAction[];
  /** Starts the existing OAuth flow for an installed plugin's server account. */
  signIn: (accountId: string, name: string) => void;
}

/**
 * The dialogs that adding, changing, signing in to and deleting an MCP server go through, and what
 * opens them. The screen that lists the servers says where.
 */
export function McpFlow({
  gatewayUrl,
  children,
}: {
  gatewayUrl: string;
  children: (flow: Flow) => ReactNode;
}) {
  const { add, change, remove, startLogin } = useMcpActions(gatewayUrl);
  // The server stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<ConnectorAccountView | null>(null);
  const [only, setOnly] = useState<AgentSummary | undefined>();
  const [asking, setAsking] = useState<'add' | 'edit' | 'remove' | 'login' | null>(null);
  // A sign-in under way in the browser: the reference it is followed by.
  const [login, setLogin] = useState<{ accountRef: string; name: string } | null>(null);
  const onOpenChange = (open: boolean) => {
    if (open) return;
    setAsking(null);
    setLogin(null);
  };
  const waiting = useConnectWait(
    gatewayUrl,
    login && { plugin: 'mcp', accountRef: login.accountRef },
    () => {
      toast.success(`Signed in to ${login?.name ?? 'the server'}.`);
      onOpenChange(false);
    },
  );
  // What a change starts from is how the gateway describes the server: its address, the names of
  // its headers. Shared with the page that lists, and what says which servers sign in.
  const { data: described } = useMcpServers(gatewayUrl);
  const edited = described?.find(({ id }) => id === chosen?.id);

  const signIn = (
    name: string,
    settings: { url: string; transport: 'http'; oauthClientId?: string } | { accountId: string },
    scope: ConnectorScopeView | null,
  ) =>
    startLogin.mutate(
      { name, settings, scope },
      {
        onSuccess: ({ openUrl, accountRef }) => {
          const address = webAddress(openUrl);
          if (address) void openLink(address);
          setLogin({ accountRef, name });
          setAsking('login');
        },
      },
    );
  const signInAgain = (server: ConnectorAccountView | McpServerView) =>
    signIn(server.name, { accountId: server.id }, null);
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
    actionsOf: (server, extra = []) => [
      { label: 'Edit', icon: Pencil, onSelect: () => ask(server, 'edit') },
      ...extra,
      ...(described?.find(({ id }) => id === server.id)?.auth === 'oauth'
        ? [{ label: 'Sign in', icon: LogIn, onSelect: () => signInAgain(server) }]
        : []),
      {
        label: 'Delete',
        icon: Trash2,
        danger: true,
        onSelect: () => ask(server, 'remove'),
      },
    ],
    signIn: (accountId, name) => signIn(name, { accountId }, null),
  };

  return (
    <>
      {children(flow)}
      <McpDialog
        open={asking === 'add'}
        only={only}
        busy={add.isPending || startLogin.isPending}
        error={add.error ? messageOf(add.error) : undefined}
        onDirty={add.reset}
        onSubmit={(form) => {
          const scope: ConnectorScopeView = only
            ? { type: 'agents', agents: [only.id] }
            : { type: 'shared' };
          // A server that signs people in is made once the person has, not before.
          if (form.transport === 'http' && form.auth === 'oauth') {
            const clientId = form.clientId.trim();
            return signIn(
              form.name.trim(),
              {
                url: form.url.trim(),
                transport: 'http',
                ...(clientId ? { oauthClientId: clientId } : {}),
              },
              scope,
            );
          }
          add.mutate(createRequest(form, scope), {
            onSuccess: (server) => {
              setAsking(null);
              toast.success(`${server.name} was added.`);
            },
          });
        }}
        onOpenChange={onOpenChange}
      />
      <McpDialog
        open={asking === 'edit'}
        server={edited ?? null}
        busy={change.isPending}
        error={change.error ? messageOf(change.error) : undefined}
        onDirty={change.reset}
        onSubmit={(form) => {
          if (!chosen) return;
          change.mutate(
            { id: chosen.id, ...updateRequest(form) },
            {
              onSuccess: (server) => {
                setAsking(null);
                if (server.status === 'needsSignIn') signInAgain(server);
                else toast.success(`${server.name} was saved.`);
              },
            },
          );
        }}
        onOpenChange={onOpenChange}
      />
      <McpLoginDialog
        open={asking === 'login'}
        name={login?.name ?? ''}
        failure={waiting.failure}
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
