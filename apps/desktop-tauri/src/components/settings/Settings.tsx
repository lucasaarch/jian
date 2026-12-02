import type { AgentSummary, GatewayMode } from '@jian/protocol';
import { contentPlace } from '../../lib/places';
import { Pages } from '../shell/Pages';
import { Sidebar, ToolbarItem } from '../shell/slots';
import { GeneralPage } from './GeneralPage';
import { MachinesPage } from './MachinesPage';
import { McpPage } from './McpPage';
import { ProvidersPage } from './ProvidersPage';
import { SettingsNav } from './SettingsNav';
import { SkillsPage } from './SkillsPage';

/** One of the pages of the app's own settings. */
export const SettingsContent = ({
  gatewayUrl,
  mode,
  agents,
  page,
}: {
  gatewayUrl: string;
  mode: GatewayMode;
  agents: AgentSummary[];
  page: string;
}) =>
  page === 'providers' ? (
    <ProvidersPage gatewayUrl={gatewayUrl} />
  ) : page === 'skills' ? (
    <SkillsPage gatewayUrl={gatewayUrl} />
  ) : page === 'mcp' ? (
    <McpPage gatewayUrl={gatewayUrl} mode={mode} agents={agents} />
  ) : page === 'machines' && mode === 'server' ? (
    <MachinesPage gatewayUrl={gatewayUrl} />
  ) : (
    <GeneralPage gatewayUrl={gatewayUrl} />
  );

/** The app's own settings, in the place of the agents and of what is said with them. */
export function Settings({
  gatewayUrl,
  mode,
  agents,
  page,
  onGo,
  onBack,
}: {
  gatewayUrl: string;
  mode: GatewayMode;
  agents: AgentSummary[];
  page: string;
  onGo: (page: string) => void;
  onBack: () => void;
}) {
  return (
    <>
      <Sidebar>
        <SettingsNav mode={mode} page={page} onGo={onGo} onBack={onBack} />
      </Sidebar>
      <ToolbarItem placement="principal">
        <span className="pointer-events-none truncate text-[13px] text-muted">Settings</span>
      </ToolbarItem>
      <Pages place={contentPlace(`settings/${page}`, [])}>
        <SettingsContent gatewayUrl={gatewayUrl} mode={mode} agents={agents} page={page} />
      </Pages>
    </>
  );
}
