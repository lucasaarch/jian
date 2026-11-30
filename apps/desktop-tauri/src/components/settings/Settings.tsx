import { Slide } from '../shell/Slide';
import { Sidebar, ToolbarItem } from '../shell/slots';
import { GeneralPage } from './GeneralPage';
import { ProvidersPage } from './ProvidersPage';
import { SettingsNav } from './SettingsNav';

/** The app's own settings, in the place of the agents and of what is said with them. */
export function Settings({
  gatewayUrl,
  page,
  moves = false,
  onGo,
  onBack,
}: {
  gatewayUrl: string;
  page: string;
  /** It comes in over something, and is not what the app opened with. */
  moves?: boolean;
  onGo: (page: string) => void;
  onBack: () => void;
}) {
  const own = page === 'providers' ? page : 'general';

  return (
    <>
      <Sidebar>
        <Slide from={moves ? 'right' : null}>
          <SettingsNav page={own} onGo={onGo} onBack={onBack} />
        </Slide>
      </Sidebar>
      <ToolbarItem placement="principal">
        <span className="pointer-events-none truncate text-[13px] text-muted">Settings</span>
      </ToolbarItem>
      <Slide from={moves ? 'right' : null}>
        {own === 'providers' ? (
          <ProvidersPage gatewayUrl={gatewayUrl} />
        ) : (
          <GeneralPage gatewayUrl={gatewayUrl} />
        )}
      </Slide>
    </>
  );
}
