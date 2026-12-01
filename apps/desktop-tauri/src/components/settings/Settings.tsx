import { contentPlace } from '../../lib/places';
import { Pages } from '../shell/Pages';
import { Sidebar, ToolbarItem } from '../shell/slots';
import { GeneralPage } from './GeneralPage';
import { MachinesPage } from './MachinesPage';
import { ProvidersPage } from './ProvidersPage';
import { SettingsNav } from './SettingsNav';

/** One of the pages of the app's own settings. */
export const SettingsContent = ({ gatewayUrl, page }: { gatewayUrl: string; page: string }) =>
  page === 'providers' ? (
    <ProvidersPage gatewayUrl={gatewayUrl} />
  ) : page === 'machines' ? (
    <MachinesPage gatewayUrl={gatewayUrl} />
  ) : (
    <GeneralPage gatewayUrl={gatewayUrl} />
  );

/** The app's own settings, in the place of the agents and of what is said with them. */
export function Settings({
  gatewayUrl,
  page,
  onGo,
  onBack,
}: {
  gatewayUrl: string;
  page: string;
  onGo: (page: string) => void;
  onBack: () => void;
}) {
  return (
    <>
      <Sidebar>
        <SettingsNav page={page} onGo={onGo} onBack={onBack} />
      </Sidebar>
      <ToolbarItem placement="principal">
        <span className="pointer-events-none truncate text-[13px] text-muted">Settings</span>
      </ToolbarItem>
      <Pages place={contentPlace(`settings/${page}`, [])}>
        <SettingsContent gatewayUrl={gatewayUrl} page={page} />
      </Pages>
    </>
  );
}
