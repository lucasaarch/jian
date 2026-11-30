import { ChevronLeft, ChevronRight, CodeXml, Expand, Eye, FileDiff, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useArtifact, useArtifactVersions } from '../../hooks/useArtifacts';
import { diffOf } from '../../lib/diff';
import { Button } from '../Button';
import { CodeViewer, DiffViewer } from '../code/CodeViewer';
import { ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ToolbarButton';
import { ArtifactIcon } from './ArtifactIcon';
import { ArtifactMenu } from './ArtifactMenu';
import { ArtifactView } from './ArtifactView';
import { DownloadMenu } from './DownloadMenu';

const languages: Record<string, string> = {
  html: 'xml',
  react: 'typescript',
  markdown: 'markdown',
  deck: 'json',
  diagram: 'json',
};

const languageOfKind = (kind: string) => languages[kind] ?? '';

/** An artifact and its versions, in the column it is put in: beside a conversation, or alone. */
export function ArtifactStage({
  gatewayUrl,
  id,
  onOpen,
  onExpand,
  onClose,
}: {
  gatewayUrl: string;
  id: string;
  onOpen: (artifactId: string) => void;
  /** Shows it alone, where it is beside something. */
  onExpand?: () => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<number | null>(null);
  const [look, setLook] = useState<'drawn' | 'code' | 'changes'>('drawn');
  const { data, error, refetch } = useArtifact(gatewayUrl, id, chosen);
  const versions = useArtifactVersions(gatewayUrl, id);
  const artifact = data?.artifact;
  const latest = artifact?.version ?? 1;
  const at = data?.version.version ?? latest;
  const numbers = versions?.map(({ version }) => version) ?? [];
  const before = numbers.filter((number) => number < at).at(-1);
  const after = numbers.find((number) => number > at);
  const { data: older } = useArtifact(
    gatewayUrl,
    look === 'changes' && before !== undefined ? id : null,
    before ?? null,
  );
  const changes = useMemo(
    () => (older && data ? diffOf(older.version.content, data.version.content) : []),
    [older, data],
  );
  // On the latest it goes on being the latest, as another is written.
  const go = (version: number | undefined) =>
    setChosen(version === undefined || version === latest ? null : version);

  return (
    <>
      <ToolbarItem placement="start">
        {artifact ? (
          <span className="pointer-events-none flex min-w-0 items-center gap-2 text-[13px]">
            <ArtifactIcon kind={artifact.kind} size={15} />
            <span className="truncate">{artifact.title}</span>
          </span>
        ) : null}
      </ToolbarItem>
      <ToolbarItem>
        {artifact ? (
          <div className="flex items-center gap-0.5">
            <ToolbarButton
              icon={look === 'drawn' ? CodeXml : Eye}
              label={look === 'drawn' ? 'Show its code' : 'Show it'}
              onClick={() => setLook(look === 'drawn' ? 'code' : 'drawn')}
            />
            {before !== undefined && look !== 'drawn' ? (
              <ToolbarButton
                icon={look === 'changes' ? CodeXml : FileDiff}
                label={look === 'changes' ? 'Show its code' : 'Show what changed'}
                onClick={() => setLook(look === 'changes' ? 'code' : 'changes')}
              />
            ) : null}
            {data ? <DownloadMenu gatewayUrl={gatewayUrl} detail={data} /> : null}
            {onExpand ? (
              <ToolbarButton icon={Expand} label="Open alone" onClick={onExpand} />
            ) : null}
            <ArtifactMenu
              gatewayUrl={gatewayUrl}
              artifact={artifact}
              onOpen={onOpen}
              onDeleted={onClose}
            />
            <ToolbarButton icon={X} label="Close artifact" onClick={onClose} />
          </div>
        ) : null}
      </ToolbarItem>
      <section
        aria-label={artifact?.title ?? 'Artifact'}
        className="relative z-10 flex min-h-0 flex-1 flex-col border-t border-glass-edge bg-canvas"
      >
        {data && artifact ? (
          <div className="min-h-0 flex-1">
            {look === 'changes' && older ? (
              <DiffViewer
                label={`What changed in version ${at}`}
                lines={changes}
                language={languageOfKind(artifact.kind)}
                numbers
                className="size-full py-4"
              />
            ) : look !== 'drawn' ? (
              <CodeViewer
                label={`The code of ${artifact.title}`}
                text={data.version.content}
                language={languageOfKind(artifact.kind)}
                className="size-full py-4"
              />
            ) : (
              <ArtifactView
                gatewayUrl={gatewayUrl}
                kind={artifact.kind}
                source={data.version.content}
                title={artifact.title}
              />
            )}
          </div>
        ) : error ? (
          <div
            role="alert"
            className="grid flex-1 place-content-center justify-items-center gap-3 p-6"
          >
            <p className="text-center text-sm text-bad">{messageOf(error)}</p>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                Close
              </Button>
              <Button type="button" size="sm" onClick={() => void refetch()}>
                Try again
              </Button>
            </div>
          </div>
        ) : null}
        {numbers.length > 1 ? (
          <nav
            aria-label="Versions"
            className="flex h-10 shrink-0 items-center justify-center gap-2 border-t border-glass-edge bg-surface text-xs text-muted tabular-nums"
          >
            <ToolbarButton
              icon={ChevronLeft}
              label="Older version"
              disabled={before === undefined}
              onClick={() => go(before)}
            />
            <span role="status">
              Version {at} of {latest}
            </span>
            <ToolbarButton
              icon={ChevronRight}
              label="Newer version"
              disabled={after === undefined}
              onClick={() => go(after)}
            />
          </nav>
        ) : null}
      </section>
    </>
  );
}
