import { useMutation, useQuery } from '@tanstack/react-query';
import { BookOpen } from 'lucide-react';
import { useState } from 'react';
import { type MarketplaceCatalog, marketplaceApi } from '../../api/marketplace';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';
import { Page } from '../ui/Page';

import { PluginInformationSection } from './PluginInformation';
import { SkillMarkdown } from './SkillMarkdown';

export function MarketplaceInstallPanel({
  gatewayId,
  catalog,
  plugin,
  onBack,
  onInstalled,
}: {
  gatewayId: string;
  catalog: MarketplaceCatalog;
  plugin: string;
  onBack: () => void;
  onInstalled: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const { repository, commit } = catalog;
  const category = catalog.entries.find(({ name }) => name === plugin)?.category;
  const preview = useQuery({
    queryKey: ['marketplace-preview', gatewayId, repository, commit, plugin],
    queryFn: () => marketplaceApi.preview(gatewayId, repository, commit, plugin),
    staleTime: Infinity,
  });
  const install = useMutation({
    mutationFn: (paths: string[]) =>
      marketplaceApi.install(gatewayId, repository, commit, plugin, paths),
    onSuccess: async () => {
      setSelected([]);
      await onInstalled();
    },
  });
  return (
    <Page
      title={preview.data?.name ?? plugin}
      outer={{ label: 'Marketplace', onGo: onBack }}
      breadcrumb
      intro="Review the instructions before importing. New skills stay disabled until you enable them in Skills."
    >
      {preview.isPending ? (
        <p role="status" className="text-sm text-muted">
          Reading plugin contents…
        </p>
      ) : null}
      {preview.error ? (
        <Card role="alert">
          <p>{preview.error.message}</p>
          <Button type="button" onClick={() => void preview.refetch()}>
            Retry
          </Button>
        </Card>
      ) : null}
      {preview.data?.unsupported.length ? (
        <Card>
          <h2 className="font-medium">Not imported</h2>
          <ul className="list-disc pl-5 text-sm text-muted">
            {preview.data.unsupported.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </Card>
      ) : null}
      {preview.data && !preview.data.skills.length ? (
        <EmptyState
          placement="section"
          icon={BookOpen}
          title="No supported skills"
          description="This plugin has no skills that Jian can import."
        />
      ) : null}
      {preview.data?.skills.map((skill) => (
        <Card key={skill.path} className="grid gap-2">
          <h2 className="font-medium">{skill.name}</h2>
          <p className="text-sm text-muted">{skill.description}</p>
          <details>
            <summary className="cursor-pointer text-sm">Review instructions</summary>
            <div className="mt-2">
              <SkillMarkdown text={skill.instructions} headingStart={3} />
            </div>
          </details>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(skill.path)}
              disabled={install.isPending}
              onChange={(event) => {
                const checked = event.target.checked;
                setSelected((current) =>
                  checked
                    ? [...current, skill.path]
                    : current.filter((path) => path !== skill.path),
                );
              }}
            />
            Import {skill.name}
          </label>
        </Card>
      ))}
      {install.error ? (
        <p role="alert" className="text-sm text-bad-ink">
          {install.error.message}
        </p>
      ) : null}
      {install.data ? (
        <p role="status" className="text-sm">
          {install.data.installed.length} imported. {install.data.skipped.length} skipped.
        </p>
      ) : null}
      {preview.data?.skills.length ? (
        <Button
          type="button"
          variant="primary"
          disabled={!selected.length || install.isPending}
          onClick={() => install.mutate(selected)}
        >
          {install.isPending ? 'Importing…' : `Import selected (${selected.length})`}
        </Button>
      ) : null}
      <PluginInformationSection
        rows={[
          ...(category ? [{ label: 'Category', value: category }] : []),
          {
            label: 'Source repository',
            value: repository,
            href: `https://github.com/${repository}/tree/${commit}`,
          },
          { label: 'Version', value: commit.slice(0, 7) },
        ]}
        notice="Marketplace plugins are provided by their listed authors. Their skills can guide agent behavior. Review the source repository before importing; the author’s terms and privacy policy apply."
      />
    </Page>
  );
}
