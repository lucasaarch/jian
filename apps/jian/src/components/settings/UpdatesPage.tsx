import { version } from '../../../package.json';
import { useTauri } from '../../hooks/useTauri';
import { useUpdateStore } from '../../stores/updateStore';
import { Button } from '../Button';
import { Page } from '../Page';
import { Switch } from '../Switch';
import { Group, Row } from './parts';

const statusText = {
  idle: '',
  checking: 'Checking for updates…',
  current: 'Jian is up to date.',
  available: 'An update is available.',
  error: 'Could not check for updates. Try again.',
};

export function UpdatesPage() {
  const { tauri } = useTauri();
  const previews = useUpdateStore((state) => state.previews);
  const setPreviews = useUpdateStore((state) => state.setPreviews);
  const status = useUpdateStore((state) => state.status);
  const check = useUpdateStore((state) => state.checkNow);

  return (
    <Page title="Updates">
      <Group title="Jian Desktop">
        <Row title="Version" note={tauri ? version : 'Updates are managed by your gateway.'}>
          {tauri ? (
            <Button type="button" size="sm" disabled={status === 'checking'} onClick={check}>
              Check for updates
            </Button>
          ) : null}
        </Row>
        {tauri ? (
          <Row
            title="Include pre-releases"
            note="Get release candidates as well as stable versions."
          >
            <Switch label="Include pre-releases" checked={previews} onChange={setPreviews} />
          </Row>
        ) : null}
      </Group>
      {tauri ? (
        <p role="status" className="text-sm text-muted">
          {statusText[status]}
        </p>
      ) : null}
    </Page>
  );
}
