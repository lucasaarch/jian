import { type ThemeChoice, useThemeStore } from '../../stores/themeStore';
import { Page } from '../Page';
import { Segmented } from '../Segmented';
import { Group, Row } from './parts';

const themes: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function GeneralPage({ gatewayUrl }: { gatewayUrl: string }) {
  const choice = useThemeStore((store) => store.choice);
  const choose = useThemeStore((store) => store.choose);

  return (
    <Page title="General">
      <Group title="Appearance">
        <Row title="Theme">
          <Segmented label="Theme" value={choice} options={themes} onChange={choose} />
        </Row>
      </Group>
      <Group title="Gateway">
        <Row title="Address" note={gatewayUrl} />
      </Group>
    </Page>
  );
}
