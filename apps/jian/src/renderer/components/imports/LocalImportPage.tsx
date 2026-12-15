import { Download, LoaderCircle, RefreshCw } from 'lucide-react';
import type { LocalImportSource } from '../../api/local-imports';
import { useLocalImport } from '../../hooks/useLocalImport';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';
import { type Outer, Page } from '../ui/Page';
import { Segmented } from '../ui/Segmented';
import { ImportCandidates } from './ImportCandidates';

const sources: { value: LocalImportSource; label: string }[] = [
  { value: 'codex', label: 'Codex' },
  { value: 'claude', label: 'Claude' },
];

export function LocalImportPage({ outer }: { outer: Outer }) {
  const {
    source,
    changeSource,
    preview,
    refresh,
    selection,
    outcomes,
    limitReached,
    toggle,
    apply,
    importSelection,
  } = useLocalImport();
  const pending = preview.isFetching || apply.isPending;

  return (
    <Page
      title="Import from another app"
      outer={outer}
      intro="Copy MCP servers and skills from Codex or Claude on this computer into the local Jian gateway."
      toolbar={
        <div className="flex w-full flex-wrap items-center gap-2">
          <fieldset disabled={apply.isPending} className="mr-auto min-w-0">
            <Segmented
              label="Source app"
              value={source}
              options={sources}
              onChange={changeSource}
            />
          </fieldset>
          <Button type="button" size="field" disabled={pending} onClick={refresh}>
            <RefreshCw size={14} aria-hidden="true" />
            Scan again
          </Button>
          <Button
            type="button"
            size="field"
            variant="primary"
            disabled={pending || !preview.isSuccess || selection.length === 0}
            onClick={importSelection}
          >
            {apply.isPending ? (
              <LoaderCircle size={14} className="motion-safe:animate-spin" aria-hidden="true" />
            ) : (
              <Download size={14} aria-hidden="true" />
            )}
            {apply.isPending ? 'Importing…' : 'Import selected'}
            {selection.length > 0 ? ` (${selection.length})` : null}
          </Button>
        </div>
      }
    >
      <div className="grid min-w-0 gap-3">
        {preview.isFetching ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted">
            <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden="true" />
            Looking for MCP servers and skills…
          </p>
        ) : preview.isError ? (
          <Card role="alert" className="text-sm text-bad-ink">
            Could not scan the source app. {preview.error.message}
          </Card>
        ) : preview.data?.length ? (
          <ImportCandidates
            candidates={preview.data}
            selection={selection}
            outcomes={outcomes}
            disabled={apply.isPending}
            limitReached={limitReached}
            onToggle={toggle}
          />
        ) : (
          <EmptyState
            placement="page"
            icon={Download}
            title="Nothing to import"
            description="This app has no MCP servers or skills available to import."
          />
        )}
        {limitReached ? (
          <p role="status" className="text-sm text-muted">
            Import this selection before selecting more items.
          </p>
        ) : null}
        {apply.isError ? (
          <Card role="alert" className="text-sm text-bad-ink">
            Could not import the selected items. {apply.error.message}
          </Card>
        ) : null}
        {apply.data ? (
          <Card role="status" className="text-sm">
            {apply.data.imported.length} imported. {apply.data.skipped.length} skipped.
          </Card>
        ) : null}
      </div>
    </Page>
  );
}
