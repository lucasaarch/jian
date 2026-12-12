import { Monitor, Moon, Sun } from 'lucide-react';
import { useThemeStore } from '../../stores/themeStore';
import { Card } from '../ui/Card';
import { Page } from '../ui/Page';
import { Segmented } from '../ui/Segmented';
import { WallpaperSettings } from './WallpaperSettings';

const themes = [
  { value: 'system', label: 'System', icon: <Monitor size={14} aria-hidden="true" /> },
  { value: 'light', label: 'Light', icon: <Sun size={14} aria-hidden="true" /> },
  { value: 'dark', label: 'Dark', icon: <Moon size={14} aria-hidden="true" /> },
] as const;

export function AppearanceSettings() {
  const choice = useThemeStore((state) => state.choice);
  const choose = useThemeStore((state) => state.choose);

  return (
    <Page title="Appearance">
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1">
          <h2 className="text-sm font-medium">Theme</h2>
          <p className="text-sm text-muted">System follows your device’s appearance.</p>
        </div>
        <Segmented label="Theme" value={choice} options={themes} onChange={choose} />
      </Card>
      <WallpaperSettings />
    </Page>
  );
}
