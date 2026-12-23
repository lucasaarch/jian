import type { GithubIntegration } from '../../components/integrations/github-actions';
import type { XIntegration } from '../../components/integrations/x-actions';
import type { McpServer } from '../../lib/api';
import { matchesQuery } from '../../lib/search';
import { CATEGORIES, type Category, MCP_APPS, type McpApp, serversOf } from '../settings/mcp-apps';

/** What each of Jian's own gives, on its row in Plugins and its page, and for the search. */
const GITHUB_DESCRIPTION = 'Repositories, issues and pull requests for every agent.';
const X_DESCRIPTION = 'Post, read and search on X with your own developer app.';

/**
 * Whether this gateway offers GitHub at all: GitHub registers the App only for a gateway it can
 * send the owner back to, and what a gateway cannot do, or did not say it can, is not offered.
 */
const githubOffered = (integration: GithubIntegration | undefined) =>
  Boolean((integration?.configured && integration.app) || integration?.callbackUrl);

/**
 * Whether this gateway offers X: it needs an address X accepts to send the owner back to, so a
 * gateway without one, whatever the reason, offers nothing it could not finish.
 */
const xOffered = (integration: XIntegration | undefined) => Boolean(integration?.callbackUrl);

/** What a connector is underneath, which decides its mark and what opens for it. */
type ConnectorSource = { kind: 'github' } | { kind: 'x' } | { kind: 'app'; app: McpApp };

/** A connector shared by every agent. */
export type Connector = {
  id: string;
  name: string;
  description: string;
  /** Who makes the service. */
  by: string;
  category?: Category;
  /** With an account in, or saved by the owner: listed ahead of the rest. */
  connected: boolean;
  source: ConnectorSource;
};

/** What kind of thing a row is and where it comes from, under its description. */
export const connectorMeta = (connector: Connector) => `Connector · By ${connector.by}`;

/**
 * Every connector this gateway can offer, the connected ones first, each group in the catalog's
 * order. GitHub and X are there only on a gateway that can finish connecting them.
 */
export function connectorsOf({
  github,
  x,
  servers,
}: {
  github: GithubIntegration | undefined;
  x: XIntegration | undefined;
  servers: McpServer[];
}): Connector[] {
  const provided: Connector[] = [
    ...(githubOffered(github)
      ? [
          {
            id: 'github',
            name: 'GitHub',
            by: 'GitHub',
            description: GITHUB_DESCRIPTION,
            category: 'development' as const,
            connected: (github?.accounts.length ?? 0) > 0,
            source: { kind: 'github' as const },
          },
        ]
      : []),
    ...(xOffered(x)
      ? [
          {
            id: 'x',
            name: 'X',
            by: 'X',
            description: X_DESCRIPTION,
            category: 'social' as const,
            connected: (x?.accounts.length ?? 0) > 0,
            source: { kind: 'x' as const },
          },
        ]
      : []),
    ...MCP_APPS.map((app) => ({
      id: app.id,
      name: app.name,
      by: app.by,
      description: app.description,
      category: app.category,
      connected: serversOf(app, servers).length > 0,
      source: { kind: 'app' as const, app },
    })),
  ];
  return provided.sort((a, b) => Number(b.connected) - Number(a.connected));
}

/** The connectors a search leaves: found by name, category, maker and what they give. */
export function narrowConnectors(connectors: Connector[], query: string) {
  return connectors.filter((connector) => {
    const text = `${connector.name} ${connector.category ? CATEGORIES[connector.category] : ''} ${connector.description} ${connector.by}`;
    return matchesQuery(text, query);
  });
}
