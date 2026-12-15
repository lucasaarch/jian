import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Plug, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { localMcpApi } from '../../api/local-mcp';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { EmptyState, NoMatches } from '../ui/EmptyState';
import { InputField } from '../ui/InputField';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';

import { CatalogGrid } from './CatalogGrid';

import { type PluginToolbar, pluginIntro } from './PluginCatalogToolbar';

export function PluginsPage({
  local,
  onImport,
  toolbar,
  adding,
  onAddingChange,
  query,
  onQueryChange,
}: {
  local: boolean;
  onImport: () => void;
  toolbar?: PluginToolbar;
  adding?: boolean;
  onAddingChange?: (open: boolean) => void;
  query?: string;
  onQueryChange?: (query: string) => void;
}) {
  const qc = useQueryClient();
  const key = ['local-mcp-servers'] as const;
  const list = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => localMcpApi.list(signal),
    enabled: local,
  });
  const [standaloneSearch, setStandaloneSearch] = useState('');
  const search = query ?? standaloneSearch;
  const setSearch = onQueryChange ?? setStandaloneSearch;
  const [standaloneAdding, setStandaloneAdding] = useState(false);
  const open = adding ?? standaloneAdding;
  const setAdding = onAddingChange ?? setStandaloneAdding;
  const [disconnect, setDisconnect] = useState<string>();
  const connect = useMutation({
    mutationFn: localMcpApi.connect,
    onSuccess: async () => {
      setAdding(false);
      await qc.invalidateQueries({ queryKey: key });
    },
  });
  const remove = useMutation({
    mutationFn: localMcpApi.disconnect,
    onSuccess: async () => {
      setDisconnect(undefined);
      await qc.invalidateQueries({ queryKey: key });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    connect.mutate({
      name: String(form.get('name')).trim(),
      url: String(form.get('url')).trim(),
      bearerToken: String(form.get('token')).trim() || undefined,
    });
  }

  const visible =
    list.data?.filter(
      ({ name, officialPlugin }) => !officialPlugin && name.includes(search.trim().toLowerCase()),
    ) ?? [];
  return (
    <>
      <Page
        title="Plugins"
        intro={
          toolbar ? pluginIntro : 'Connect tools that agents can use through the local gateway.'
        }
        actions={
          local && !toolbar ? (
            <>
              <Button type="button" size="field" onClick={onImport}>
                <Download size={14} aria-hidden="true" /> Import
              </Button>
              <Button
                type="button"
                size="field"
                variant="primary"
                onClick={() => {
                  connect.reset();
                  setAdding(true);
                }}
              >
                <Plus size={14} aria-hidden="true" /> Connect MCP
              </Button>
            </>
          ) : undefined
        }
        toolbar={
          toolbar ? (
            toolbar({ query: search, onQueryChange: setSearch })
          ) : local ? (
            <SearchField label="Search plugins" value={search} onChange={setSearch} />
          ) : undefined
        }
      >
        {!local ? (
          <EmptyState
            placement="page"
            icon={Plug}
            title="Local gateway unavailable"
            description="Connect the local Jian gateway to manage MCP servers."
          />
        ) : null}
        {open && local ? (
          <Card>
            <form className="grid gap-3" onSubmit={submit}>
              <h2 className="font-medium">Connect an MCP server</h2>
              <p className="text-sm text-muted">
                Only connect servers you trust. Their tools are available to agents using this
                gateway.
              </p>
              <fieldset disabled={connect.isPending} className="grid gap-3">
                <InputField
                  label="Name"
                  name="name"
                  required
                  maxLength={32}
                  pattern="[a-z][a-z0-9_\\-]{0,31}"
                  placeholder="my-tools"
                />
                <InputField
                  label="Streamable HTTP URL"
                  name="url"
                  type="url"
                  required
                  maxLength={2048}
                  placeholder="https://tools.example.com/mcp"
                />
                <InputField
                  label="Bearer token (optional)"
                  name="token"
                  type="password"
                  autoComplete="off"
                  maxLength={4096}
                />
              </fieldset>
              {connect.error ? (
                <p role="alert" className="text-sm text-bad-ink">
                  {connect.error.message}
                </p>
              ) : null}
              <div className="flex gap-2">
                <Button type="submit" variant="primary" disabled={connect.isPending}>
                  Connect
                </Button>
                <Button type="button" disabled={connect.isPending} onClick={() => setAdding(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          </Card>
        ) : null}
        {local ? (
          <section className="grid gap-2">
            <h2 className="text-sm font-medium">MCP servers</h2>
            {list.isPending ? (
              <p role="status" className="text-sm text-muted">
                Loading MCP servers…
              </p>
            ) : null}
            {list.error ? (
              <Card role="alert">
                <p>{list.error.message}</p>
                <Button type="button" onClick={() => void list.refetch()}>
                  Retry
                </Button>
              </Card>
            ) : null}
            {list.isSuccess && !open && !visible.length ? (
              search.trim() ? (
                <NoMatches searchOnly title="No matching servers" onClear={() => setSearch('')} />
              ) : (
                <EmptyState
                  placement="page"
                  icon={Plug}
                  title="No MCP servers yet"
                  description="Connect an MCP server to make its tools available to your agents."
                />
              )
            ) : null}
            <CatalogGrid>
              {visible.map(({ name, transport }) => (
                <Card key={name} className="flex items-center gap-3">
                  <Plug size={18} className="shrink-0 text-muted" aria-hidden="true" />
                  <div className="min-w-0 grow">
                    <p className="truncate font-medium">{name}</p>
                    <p className="text-sm text-muted">
                      {transport === 'http' ? 'Streamable HTTP' : 'Local process (STDIO)'}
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
        ) : null}
      </Page>
      <DeleteConfirmationDialog
        open={!!disconnect}
        onOpenChange={(open) => {
          if (!open) setDisconnect(undefined);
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
        This removes the local connection and its saved credential. Tools in a running turn may
        remain available until that turn ends.
      </DeleteConfirmationDialog>
    </>
  );
}
