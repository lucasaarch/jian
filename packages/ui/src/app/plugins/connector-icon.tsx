import type { ReactNode } from 'react';
import { GitHubLogo, XLogo } from '../../components/ui';
import type { McpApp } from '../settings/mcp-apps';
import type { Connector } from './connectors';

/** An app's mark in the text colour, as GitHub's and X's are. */
function AppIcon({ app, size }: { app: Pick<McpApp, 'icon'>; size: number }) {
  return (
    <svg
      viewBox={app.icon.viewBox ?? '0 0 24 24'}
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d={app.icon.path} />
    </svg>
  );
}

/** A connector’s mark in the text colour, sized for its row or page. */
export function ConnectorIcon({
  connector,
  large = false,
}: {
  connector: Connector;
  large?: boolean;
}): ReactNode {
  const { source } = connector;
  const size = large ? 20 : 16;
  // X's mark fills its box, so it is drawn a little smaller to weigh the same as the rest.
  if (source.kind === 'github') return <GitHubLogo size={size} />;
  if (source.kind === 'x') return <XLogo size={size - 2} />;
  return <AppIcon app={source.app} size={size} />;
}
