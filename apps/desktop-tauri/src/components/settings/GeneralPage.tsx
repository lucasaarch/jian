import { useNotifies } from '../../hooks/useNotifies';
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
  const notices = useNotifies();

  return (
    <Group title="In the background" note="Closing the window leaves your agents working.">
      <Row
        title="Notifications"
        note="When an agent answers, asks you something or fails while Jian is not in front."
      >
        <Switch
          label="Notifications"
          checked={notices.on ?? false}
          disabled={notices.on === undefined}
          onChange={notices.set}
        />
      </Row>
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
