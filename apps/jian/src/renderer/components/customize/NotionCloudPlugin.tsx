import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import notion from '../../assets/plugin-logos/notion.svg?no-inline';
import { ToolbarItem } from '../shell/slots';
import { Button } from '../ui/Button';
import { Overlay } from '../ui/Overlay';
import { Page } from '../ui/Page';
import { CloudPluginAccounts } from './CloudPluginAccounts';
import { CloudPluginConnect } from './CloudPluginConnect';
import { PluginInformationSection } from './PluginInformation';

export function NotionCloudPlugin({
  gatewayId,
  onBack,
}: {
  gatewayId: string;
  onBack: () => void;
}) {
  const [connecting, setConnecting] = useState(false);
  return (
    <>
      <ToolbarItem placement="start">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
          <button type="button" onClick={onBack} className="truncate text-muted hover:text-ink">
            Plugins
          </button>
          <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
          <span aria-current="page" className="truncate text-ink">
            Notion
          </span>
        </nav>
      </ToolbarItem>
      <Page
        title="Notion"
        leading={<img src={notion} alt="" className="size-9 shrink-0 dark:invert" />}
        byline="By Jian · Search pages shared with your Notion integration."
        titleActions={
          <Button type="button" size="field" variant="primary" onClick={() => setConnecting(true)}>
            Connect
          </Button>
        }
      >
        <CloudPluginAccounts gatewayId={gatewayId} plugin="notion" />
        <PluginInformationSection
          rows={[
            { label: 'Category', value: 'Productivity' },
            { label: 'Developer', value: 'Jian' },
            { label: 'Website', value: 'notion.com', href: 'https://www.notion.com/' },
          ]}
          notice="Choose the pages to share when authorizing the Notion workspace."
        />
      </Page>
      {connecting ? (
        <Overlay open onOpenChange={setConnecting} title="Connect Notion" size="form">
          <div className="p-7">
            <CloudPluginConnect
              gatewayId={gatewayId}
              plugin="notion"
              onConnected={() => setConnecting(false)}
            />
          </div>
        </Overlay>
      ) : null}
    </>
  );
}
