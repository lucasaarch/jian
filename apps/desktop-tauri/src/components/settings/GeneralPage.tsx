import { useOpenAtLogin } from '../../hooks/useOpenAtLogin';
import { useTauri } from '../../hooks/useTauri';
import { type ThemeChoice, useThemeStore } from '../../stores/themeStore';
import { Page } from '../Page';
import { Segmented } from '../Segmented';
import { Switch } from '../Switch';
import { Group, Row } from './parts';

const themes: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function GeneralPage({ gatewayUrl }: { gatewayUrl: string }) {
  const choice = useThemeStore((store) => store.choice);
  const choose = useThemeStore((store) => store.choose);
  const { tauri } = useTauri();

  return (
    <Page title="General">
      <Group title="Appearance">
        <Row title="Theme">
          <Segmented label="Theme" value={choice} options={themes} onChange={choose} />
        </Row>
      </Group>
      {tauri ? <Background /> : null}
      <Group title="Gateway">
        <Row title="Address" note={gatewayUrl} />
      </Group>
    </Page>
  );
}

/** How the app goes on without its window. */
function Background() {
  const { open, set } = useOpenAtLogin();

  return (
    <Group title="In the background" note="Closing the window leaves your agents working.">
      <Row title="Open at login" note="Jian starts without its window when you sign in.">
        <Switch
          label="Open at login"
          checked={open ?? false}
          disabled={open === undefined}
          onChange={set}
        />
      </Row>
    </Group>
  );
}
