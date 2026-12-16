import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plug, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { mcpApi } from '../../api/mcp';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { EmptyState, NoMatches } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';
import { CatalogGrid } from './CatalogGrid';
import { ConnectMcpDialog } from './ConnectMcpDialog';
import { type PluginToolbar, pluginIntro } from './PluginCatalogToolbar';

export function PluginsPage({
  gatewayId,
  gatewaySelector,
  toolbar,
  adding,
  onAddingChange,
  query,
  onQueryChange,
}: {
  gatewayId?: string;
  gatewaySelector?: ReactNode;
  toolbar?: PluginToolbar;
  adding?: boolean;
  onAddingChange?: (open: boolean) => void;
  query?: string;
  onQueryChange?: (query: string) => void;
}) {
  const client = useQueryClient();
  const key = ['custom-mcp-servers', gatewayId] as const;
  const capabilities = useQuery({
    queryKey: ['mcp-capabilities', gatewayId],
    queryFn: gatewayId ? ({ signal }) => mcpApi.capabilities(gatewayId, signal) : undefined,
    enabled: !!gatewayId,
  });
  const servers = useQuery({
    queryKey: key,
    queryFn: gatewayId ? ({ signal }) => mcpApi.list(gatewayId, signal) : undefined,
    enabled: !!gatewayId,
  });
  const [standaloneSearch, setStandaloneSearch] = useState('');
  const search = query ?? standaloneSearch;
  const setSearch = onQueryChange ?? setStandaloneSearch;
  const [standaloneAdding, setStandaloneAdding] = useState(false);
  const open = adding ?? standaloneAdding;
  const setAdding = onAddingChange ?? setStandaloneAdding;
  const [dialogMounted, setDialogMounted] = useState(open);
  if (open && !dialogMounted) setDialogMounted(true);
  const [disconnect, setDisconnect] = useState<string>();
  const remove = useMutation({
    mutationFn: (name: string) => {
      if (!gatewayId) throw new Error('Choose a gateway.');
      return mcpApi.disconnect(gatewayId, name);
    },
    onSuccess: async () => {
      setDisconnect(undefined);
      await client.invalidateQueries({ queryKey: key });
    },
  });

  const visible =
    servers.data?.filter(
      ({ name, officialPlugin }) => !officialPlugin && name.includes(search.trim().toLowerCase()),
    ) ?? [];

  return (
    <>
      <Page
        title="Plugins"
        intro={pluginIntro}
        actions={
          <>
            {gatewaySelector}
            {!toolbar && gatewayId ? (
              <Button type="button" size="field" variant="primary" onClick={() => setAdding(true)}>
                <Plus size={14} aria-hidden="true" /> Connect MCP
              </Button>
            ) : null}
          </>
        }
        toolbar={
          toolbar ? (
            toolbar({ query: search, onQueryChange: setSearch })
          ) : gatewayId ? (
            <SearchField label="Search plugins" value={search} onChange={setSearch} />
          ) : undefined
        }
      >
        {!gatewayId ? (
          <EmptyState
            placement="page"
            icon={Plug}
            title="Gateway unavailable"
            description="Connect a Jian gateway to manage MCP servers."
          />
        ) : (
          <section className="grid gap-2">
            <h2 className="text-sm font-medium">MCP servers</h2>
            {(servers.isPending || (open && capabilities.isPending)) && (
              <p role="status" className="text-sm text-muted">
                Loading MCP servers…
              </p>
            )}
            {(servers.error || (open && capabilities.error)) && (
              <Card role="alert">
                <p>{(servers.error ?? capabilities.error)?.message}</p>
                <Button
                  type="button"
                  onClick={() => void Promise.all([servers.refetch(), capabilities.refetch()])}
                >
                  Retry
                </Button>
              </Card>
            )}
            {servers.isSuccess &&
              !open &&
              !visible.length &&
              (search.trim() ? (
                <NoMatches searchOnly title="No matching servers" onClear={() => setSearch('')} />
              ) : (
                <EmptyState
                  placement="page"
                  icon={Plug}
                  title="No MCP servers yet"
                  description="Connect an MCP server to make its tools available to your agents."
                />
              ))}
            <CatalogGrid>
              {visible.map(({ name, transport }) => (
                <Card key={name} className="flex items-center gap-3">
                  <Plug size={18} className="shrink-0 text-muted" aria-hidden="true" />
                  <div className="min-w-0 grow">
                    <p className="truncate font-medium">{name}</p>
                    <p className="text-sm text-muted">
                      {transport === 'http' ? 'Streamable HTTP' : 'STDIO'}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="field"
                    aria-label={`Disconnect ${name}`}
                    onClick={() => {
                      remove.reset();
                      setDisconnect(name);
                    }}
                  >
                    Disconnect
                  </Button>
                </Card>
              ))}
            </CatalogGrid>
          </section>
        )}
      </Page>
      {gatewayId && capabilities.data && dialogMounted && (
        <ConnectMcpDialog
          key={gatewayId}
          gatewayId={gatewayId}
          capabilities={capabilities.data}
          open={open}
          onClose={() => setAdding(false)}
          onExitComplete={() => setDialogMounted(false)}
          onConnected={async () => {
            setAdding(false);
            await client.invalidateQueries({ queryKey: key });
          }}
        />
      )}
      <DeleteConfirmationDialog
        open={!!disconnect}
        onOpenChange={(next) => {
          if (!next) setDisconnect(undefined);
        }}
        name={disconnect ?? ''}
        title="Disconnect MCP server"
        action="Disconnect"
        busy={remove.isPending}
        error={remove.error?.message}
        onConfirm={() => {
          if (disconnect) remove.mutate(disconnect);
        }}
      >
        This removes the connection and its saved credentials from this gateway.
      </DeleteConfirmationDialog>
    </>
  );
}
