import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { type SkillAction, workspaceSkillsApi } from '../../api/workspace-skills';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { Page } from '../ui/Page';

import { SkillMarkdown } from './SkillMarkdown';

export function SkillDetail({
  gatewayId,
  name,
  builtin,
  onBack,
}: {
  gatewayId: string;
  name: string;
  builtin: boolean;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const [edit, setEdit] = useState<{ markdown: string; version: number }>();
  const [remove, setRemove] = useState(false);
  const [revision, setRevision] = useState<number>();
  const key = ['workspace-skills', gatewayId, name, builtin] as const;
  const read = useQuery({
    queryKey: [...key, 'read', revision],
    queryFn: ({ signal }) => workspaceSkillsApi.read(gatewayId, name, builtin, revision, signal),
  });
  const history = useQuery({
    queryKey: [...key, 'history'],
    queryFn: ({ signal }) => workspaceSkillsApi.history(gatewayId, name, signal),
    enabled: !builtin,
  });
  const write = useMutation({
    mutationFn: (body: SkillAction) => workspaceSkillsApi.manage(gatewayId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['workspace-skills', gatewayId] }),
  });
  const current = read.data;
  const version = current?.version;
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit) return;
    write.mutate(
      {
        action: 'edit',
        name,
        markdown: edit.markdown,
        expectedVersion: edit.version,
        workspaceCopy: true,
      },
      { onSuccess: () => setEdit(undefined) },
    );
  }

  return (
    <>
      <Page
        title={name}
        outer={{ label: 'Skills', onGo: onBack }}
        breadcrumb
        intro={current && 'description' in current ? current.description : undefined}
        byline={
          builtin
            ? 'Built-in · Read only'
            : version
              ? `Workspace skill · Version ${version}`
              : 'Workspace skill'
        }
        actions={
          !builtin && current && !revision && version && !edit ? (
            <>
              <Button
                type="button"
                size="field"
                disabled={write.isPending}
                onClick={() => setEdit({ markdown: current.markdown, version })}
              >
                Edit
              </Button>
              <Button
                type="button"
                size="field"
                disabled={write.isPending}
                onClick={() =>
                  write.mutate({
                    action: 'set_available',
                    name,
                    available: !current.available,
                    expectedVersion: version,
                    workspaceCopy: true,
                  })
                }
              >
                {current.available ? 'Disable' : 'Enable'}
              </Button>
              <Button
                type="button"
                size="field"
                variant="danger"
                disabled={write.isPending}
                onClick={() => {
                  write.reset();
                  setRemove(true);
                }}
              >
                Delete
              </Button>
            </>
          ) : undefined
        }
      >
        {read.isPending ? (
          <p role="status" className="text-sm text-muted">
            Loading skill…
          </p>
        ) : null}
        {read.error ? (
          <p role="alert" className="text-sm text-bad-ink">
            {read.error.message}
          </p>
        ) : null}
        {write.error && !remove ? (
          <p role="alert" className="text-sm text-bad-ink">
            {write.error.message}
          </p>
        ) : null}
        {edit ? (
          <Card>
            <form onSubmit={save} className="grid gap-3">
              <label className="grid gap-2 text-sm font-medium">
                SKILL.md
                <textarea
                  className="min-h-52 rounded-control bg-glass-hover p-3 font-mono text-sm"
                  required
                  maxLength={16000}
                  value={edit.markdown}
                  onChange={(event) => setEdit({ ...edit, markdown: event.target.value })}
                />
              </label>
              <div className="flex gap-2">
                <Button type="submit" variant="primary" disabled={write.isPending}>
                  Save changes
                </Button>
                <Button type="button" disabled={write.isPending} onClick={() => setEdit(undefined)}>
                  Cancel
                </Button>
              </div>
            </form>
          </Card>
        ) : current ? (
          <article aria-label="Skill instructions">
            <SkillMarkdown text={current.markdown} />
          </article>
        ) : null}
        {!builtin && !edit && history.data ? (
          <Card>
            <h2 className="mb-2 text-sm font-medium">Version history</h2>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="field"
                disabled={revision === undefined}
                onClick={() => setRevision(undefined)}
              >
                Current
              </Button>
              {history.data.revisions
                .filter((item) => item.version !== history.data.currentVersion)
                .map((item) => (
                  <Button
                    key={item.version}
                    type="button"
                    size="field"
                    disabled={revision === item.version}
                    onClick={() => setRevision(item.version)}
                  >
                    Version {item.version}
                  </Button>
                ))}
              {revision && current && revision !== history.data.currentVersion ? (
                <Button
                  type="button"
                  size="field"
                  variant="primary"
                  disabled={write.isPending}
                  onClick={() =>
                    write.mutate(
                      {
                        action: 'restore',
                        name,
                        version: revision,
                        expectedVersion: history.data.currentVersion,
                        workspaceCopy: true,
                      },
                      { onSuccess: () => setRevision(undefined) },
                    )
                  }
                >
                  Restore version {revision}
                </Button>
              ) : null}
            </div>
          </Card>
        ) : null}
      </Page>
      <DeleteConfirmationDialog
        open={remove}
        onOpenChange={setRemove}
        name={name}
        title="Delete skill"
        action="Delete skill"
        busy={write.isPending}
        error={write.error?.message}
        onConfirm={() => {
          if (version)
            write.mutate(
              { action: 'delete', name, expectedVersion: version, workspaceCopy: true },
              { onSuccess: onBack },
            );
        }}
      >
        This removes the skill from the workspace.
      </DeleteConfirmationDialog>
    </>
  );
}
