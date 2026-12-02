import { useComputerAllowed } from '../../hooks/useComputer';
import { useNotifies } from '../../hooks/useNotifies';
import { useOpenAtLogin } from '../../hooks/useOpenAtLogin';
import { useTauri } from '../../hooks/useTauri';
import { askComputer } from '../../platform/desktop';
import { type ThemeChoice, useThemeStore } from '../../stores/themeStore';
import { Button } from '../Button';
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
  const { tauri, platform } = useTauri();

  return (
    <Page title="General">
      <Group title="Appearance">
        <Row title="Theme">
          <Segmented label="Theme" value={choice} options={themes} onChange={choose} />
        </Row>
      </Group>
      {tauri ? <Background /> : null}
      {platform === 'macos' ? <Screen /> : null}
      <Group title="Gateway">
        <Row title="Address" note={gatewayUrl} />
      </Group>
    </Page>
  );
}

/** What agents may do on this computer's screen, as the system allows them. */
function Screen() {
  const allowed = useComputerAllowed();
  const rows = [
    {
      permission: 'screen',
      title: 'Screen Recording',
      note: 'To see the screen.',
      on: allowed?.screen,
    },
    {
      permission: 'input',
      title: 'Accessibility',
      note: 'To move the pointer, click and type.',
      on: allowed?.input,
    },
  ] as const;

  return (
    <Group
      title="Using this computer"
      note="When you ask, agents use the screen with a pointer of their own, and yours stays yours. Press Esc to stop them."
    >
      {rows.map(({ permission, title, note, on }) => (
        <Row key={permission} title={title} note={note}>
          {on ? (
            <span className="text-[13px] text-muted">Allowed</span>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={on === undefined}
              onClick={() => void askComputer(permission)}
            >
              Allow…
            </Button>
          )}
        </Row>
      ))}
    </Group>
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
