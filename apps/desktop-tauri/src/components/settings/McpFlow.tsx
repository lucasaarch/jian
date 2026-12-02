import type { AgentSummary, ConnectorAccountView } from '@jian/protocol';
import { LogIn, Pencil, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { useMcpActions } from '../../hooks/useMcp';
import { openLink, webAddress } from '../../platform/openExternalUrl';
import type { MenuAction } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { McpDialog } from './McpDialog';
import { McpEditDialog } from './McpEditDialog';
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
    setAsking(what);
  };

  const flow: Flow = {
    add: (agent) => {
      setOnly(agent);
      setAsking('add');
    },
    actionsOf: (server, extra = []) =>
      server.canManage
        ? [
            { label: 'Edit', icon: Pencil, onSelect: () => ask(server, 'edit') },
            ...extra,
            { label: 'Sign in', icon: LogIn, onSelect: () => signIn(server) },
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
        onAdd={(made) =>
          add.mutate(made, {
            onSuccess: (server) => {
              setAsking(null);
              if (made.oauth) signIn(server);
              else toast.success(`${server.name} was added.`);
            },
          })
        }
        onOpenChange={onOpenChange}
      />
      <McpEditDialog
        open={asking === 'edit'}
        server={chosen}
        busy={change.isPending}
        onSave={(what) =>
          chosen && change.mutate({ id: chosen.id, ...what }, { onSuccess: () => setAsking(null) })
        }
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
