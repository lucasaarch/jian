import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Monitor, Moon, Sun } from 'lucide-react';
import { useId, useState } from 'react';
import { useThemeStore } from '../../stores/themeStore';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Page } from '../ui/Page';
import { Segmented } from '../ui/Segmented';
import { DesktopBehaviorSettings } from './DesktopBehaviorSettings';
import { WallpaperSettings } from './WallpaperSettings';

const releasesUrl = 'https://github.com/lucasaarch/jian/releases';
const themes = [
  { value: 'system', label: 'System', icon: <Monitor size={14} aria-hidden="true" /> },
  { value: 'light', label: 'Light', icon: <Sun size={14} aria-hidden="true" /> },
  { value: 'dark', label: 'Dark', icon: <Moon size={14} aria-hidden="true" /> },
] as const;

export function GeneralSettings() {
  const appearanceId = useId();
  const updatesId = useId();
  const choice = useThemeStore((state) => state.choice);
  const choose = useThemeStore((state) => state.choose);

  return (
    <Page title="General">
      <section aria-labelledby={appearanceId} className="grid gap-3">
        <h2 id={appearanceId} className="text-sm font-semibold">
          Appearance
        </h2>
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid gap-1">
            <h3 className="text-sm font-medium">Theme</h3>
            <p className="text-sm text-muted">System follows your device’s appearance.</p>
          </div>
          <Segmented label="Theme" value={choice} options={themes} onChange={choose} />
        </Card>
        <WallpaperSettings />
      </section>
      {window.jian ? (
        <>
          <DesktopBehaviorSettings />
          <section aria-labelledby={updatesId} className="grid gap-3">
            <h2 id={updatesId} className="text-sm font-semibold">
              Updates
            </h2>
            <DesktopRelease />
          </section>
        </>
      ) : null}
    </Page>
  );
}

function DesktopRelease() {
  const version = useQuery({
    queryKey: ['desktop', 'app-version'],
    queryFn: () => window.jian.appVersion(),
    staleTime: Infinity,
    retry: false,
  });
  const [linkFailed, setLinkFailed] = useState(false);

  return (
    <Card className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1">
          <h3 className="text-sm font-medium">Jian Desktop</h3>
          <p className="text-sm text-muted" aria-live="polite">
            {version.data
              ? `Installed version ${version.data}`
              : version.isError
                ? 'Installed version unavailable.'
                : 'Reading installed version…'}
          </p>
        </div>
        <Button
          type="button"
          size="field"
          onClick={() => {
            setLinkFailed(false);
            void window.jian.openLink(releasesUrl).catch(() => setLinkFailed(true));
          }}
        >
          View releases
          <ArrowUpRight size={14} aria-hidden="true" />
        </Button>
      </div>
      {linkFailed ? (
        <p role="alert" className="text-sm text-bad">
          Could not open the releases page.
        </p>
      ) : null}
    </Card>
  );
}
