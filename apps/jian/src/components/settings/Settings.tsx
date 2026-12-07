import { contentPlace } from '../../lib/places';
import { Pages } from '../shell/Pages';
import { Sidebar, ToolbarItem } from '../shell/slots';
import { GeneralPage } from './GeneralPage';
import { MachinesPage } from './MachinesPage';
import { ProvidersPage } from './ProvidersPage';
import { SettingsNav } from './SettingsNav';
import { UpdatesPage } from './UpdatesPage';

/** One of the pages of the app's own settings. */
export const SettingsContent = ({
  gatewayUrl,
  page,
  thisMachineId = null,
}: {
  gatewayUrl: string;
  page: string;
  /** The machine this app is, once it is one. */
  thisMachineId?: string | null;
}) =>
  page === 'providers' ? (
    <ProvidersPage gatewayUrl={gatewayUrl} />
  ) : page === 'machines' ? (
    <MachinesPage gatewayUrl={gatewayUrl} thisMachineId={thisMachineId} />
  ) : page === 'updates' ? (
    <UpdatesPage />
  ) : (
    <GeneralPage gatewayUrl={gatewayUrl} />
  );

/** The app's own settings, in the place of the agents and of what is said with them. */
export function Settings({
  gatewayUrl,
  page,
  onGo,
}: {
  gatewayUrl: string;
  page: string;
  onGo: (page: string) => void;
}) {
  return (
    <>
      <Sidebar>
        <SettingsNav page={page} onGo={onGo} />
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
