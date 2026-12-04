import { useState } from 'react';
import { useNotifies } from '../../hooks/useNotifies';
import { useOpenAtLogin } from '../../hooks/useOpenAtLogin';
import { useTauri } from '../../hooks/useTauri';
import { machineSignOut, sessionSignOut } from '../../platform/desktop';
import { revokeMachine } from '../../platform/machinesApi';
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
  const { tauri } = useTauri();

  return (
    <Page title="General">
      <Group title="Appearance">
        <Row title="Theme">
          <Segmented label="Theme" value={choice} options={themes} onChange={choose} />
        </Row>
      </Group>
      {tauri ? <Background /> : null}
      {tauri ? <Account gatewayUrl={gatewayUrl} /> : null}
    </Page>
  );
}

/**
 * Signing out: this computer stops being a machine of the gateway, revoked while the credential
 * still works, and the session is forgotten, which brings Welcome back.
 */
async function signOut(gatewayUrl: string) {
  const machineId = await machineSignOut();
  if (machineId) {
    // A gateway that does not answer keeps the machine listed; its token is already gone here.
    await revokeMachine(gatewayUrl, machineId).catch((error: unknown) =>
      console.error('This computer was not revoked on the gateway.', error),
    );
  }
  await sessionSignOut();
}

function Account({ gatewayUrl }: { gatewayUrl: string }) {
  const [leaving, setLeaving] = useState(false);
  return (
    <Group title="Account">
      <Row title="Sign out" note="This computer stops being one of the gateway's machines.">
        <Button
          type="button"
          size="sm"
          disabled={leaving}
          onClick={() => {
            setLeaving(true);
            signOut(gatewayUrl).catch((error: unknown) => {
              console.error('Could not sign out.', error);
              setLeaving(false);
            });
          }}
        >
          Sign out
        </Button>
      </Row>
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
