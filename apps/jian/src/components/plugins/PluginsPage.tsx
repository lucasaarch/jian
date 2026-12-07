import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useBrowserConnect } from '../../hooks/useBrowserConnect';
import { usePluginActions, usePlugins } from '../../hooks/usePlugins';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { SearchField } from '../SearchField';
import { Empty, Trouble } from '../settings/parts';
import { PluginDialog } from './PluginDialog';
import { PluginRow, PluginRows } from './PluginRow';

/**
 * What every agent can use once it is connected, in the conversation's place. Unlike an MCP server,
 * a plugin belongs to the workspace: it has no switch per agent, and connecting it gives all of them
 * its tools.
 */
export function PluginsPage({ gatewayUrl }: { gatewayUrl: string }) {
  const { plugins, accounts } = usePlugins(gatewayUrl);
  const { connect, disconnect } = usePluginActions(gatewayUrl);
  const browser = useBrowserConnect(gatewayUrl);
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);

  // Only what turns the plugin on for every agent counts: not an account made for some agents.
  const accountsOf = (id: string) =>
    accounts.data?.filter((one) => one.plugin === id && one.scope.type === 'shared') ?? [];
  const needle = query.trim().toLowerCase();
  // A plugin that is connected on a screen of its own (MCP servers) has nothing to ask for here.
  const shown = (plugins.data?.items ?? [])
    .filter(
      ({ connectMode, connectFields }) => connectMode === 'browser' || connectFields.length > 0,
    )
    .filter(({ name, description }) => `${name} ${description}`.toLowerCase().includes(needle));
  const connected = shown.filter(({ id }) => accountsOf(id).length > 0);
  const available = shown.filter(({ id }) => accountsOf(id).length === 0);
  const failure = plugins.error ?? accounts.error;
  const opened = plugins.data?.items.find(({ id }) => id === openId);
  const leaver = accounts.data?.find(({ id }) => id === leaving);

  const rows = (list: typeof shown) =>
    list.map((plugin) => (
      <PluginRow
        key={plugin.id}
        id={plugin.id}
        name={plugin.name}
        description={plugin.description}
        connected={accountsOf(plugin.id).length > 0}
        suspended={accountsOf(plugin.id).some(({ state }) => state === 'suspended')}
        onOpen={() => {
          connect.reset();
          browser.cancel();
          setOpenId(plugin.id);
        }}
      />
    ));

  return (
    <Page
      title="Plugins"
      intro="What your agents can use. A plugin is on for the whole workspace: every agent has its tools, and none switches it off."
      toolbar={<SearchField label="Search plugins" value={query} onChange={setQuery} />}
    >
      {failure ? (
        <Trouble
          error={messageOf(failure)}
          onRetry={() => {
            void plugins.refetch();
            void accounts.refetch();
          }}
        />
      ) : null}
      {connected.length > 0 ? <PluginRows label="Connected">{rows(connected)}</PluginRows> : null}
      {available.length > 0 ? <PluginRows label="Available">{rows(available)}</PluginRows> : null}
      {plugins.data && shown.length === 0 ? (
        <Empty>{needle ? 'No plugin matches.' : 'This gateway offers no plugin.'}</Empty>
      ) : null}

      {opened ? (
        <PluginDialog
          open
          plugin={opened}
          accounts={accountsOf(opened.id)}
          fields={{
            busy: connect.isPending,
            error: connect.error,
            onConnect: (settings) => connect.mutate({ plugin: opened, settings }),
          }}
          browser={{
            phase: browser.phase(opened.id),
            ready: browser.ready,
            starting: browser.starting,
            error: browser.error,
            onStart: () => browser.start(opened),
            onReopen: browser.reopen,
            onCancel: browser.cancel,
          }}
          onDisconnect={(account) => {
            setOpenId(null);
            setLeaving(account.id);
          }}
          onOpenChange={(open) => {
            if (open) return;
            // Closed, it waits no more; the account still shows if the browser finishes.
            browser.cancel();
            setOpenId(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={leaver !== undefined}
        title={`Disconnect ${plugins.data?.items.find(({ id }) => id === leaver?.plugin)?.name ?? 'the plugin'}?`}
        text="No agent will have its tools any more, and what it was connected with is removed from this computer. You can connect again."
        action="Disconnect"
        busy={disconnect.isPending}
        onConfirm={() => {
          if (leaver) disconnect.mutate(leaver.id, { onSuccess: () => setLeaving(null) });
        }}
        onOpenChange={(open) => {
          if (!open) setLeaving(null);
        }}
      />
    </Page>
  );
}
