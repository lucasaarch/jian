import { Menu } from '@base-ui/react/menu';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import hljs from 'highlight.js/lib/core';
import markdown from 'highlight.js/lib/languages/markdown';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import {
  ArrowLeft,
  CircleAlert,
  Clipboard,
  Code,
  Download,
  Eye,
  Layers3,
  Link2,
  LockKeyhole,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { artifactsApi } from '../../api/artifacts';
import { conversationArtifactsKey } from '../../queries/artifacts';
import { ToolbarItem } from '../shell/slots';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { popupSurface } from '../ui/popup';
import { rowMenuItem } from '../ui/RowContextMenu';
import { Select } from '../ui/Select';
import { ToolbarButton } from '../ui/ToolbarButton';

const names = {
  html: 'HTML page',
  react: 'React component',
  markdown: 'Markdown document',
  svg: 'SVG image',
  mermaid: 'Mermaid diagram',
} as const;
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('mermaid', (highlighter) => ({
  name: 'Mermaid',
  case_insensitive: true,
  keywords: {
    keyword:
      'flowchart graph subgraph end sequencediagram participant actor autonumber classdiagram erdiagram statediagram statediagram-v2 journey gantt pie mindmap timeline quadrantchart gitgraph',
    literal: 'true false',
  },
  contains: [
    highlighter.COMMENT('%%', '$'),
    highlighter.QUOTE_STRING_MODE,
    { className: 'operator', begin: /-->|--o|--x|-.->|==>|---|->|<--/ },
    { className: 'number', begin: /\b\d+(?:\.\d+)?\b/ },
  ],
}));

function downloadHtml(title: string, version: number, content: string) {
  const name =
    title
      .trim()
      .replace(/[^\p{L}\p{N}._-]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'artifact';
  const file = new Blob([content], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${name}-v${version}.html`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function sourceLanguage(type: keyof typeof names) {
  switch (type) {
    case 'html':
    case 'svg':
      return 'xml';
    case 'react':
      return 'typescript';
    case 'markdown':
      return 'markdown';
    case 'mermaid':
      return 'mermaid';
  }
}

function ArtifactSource({ content, type }: { content: string; type: keyof typeof names }) {
  const language = sourceLanguage(type);
  const highlighted = useMemo(
    () => (language ? hljs.highlight(content, { language }).value : null),
    [content, language],
  );

  return (
    <pre className="artifact-source min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 text-xs leading-5 text-ink">
      {highlighted ? (
        // highlight.js escapes source text and emits only its own span markup.
        // biome-ignore lint/security/noDangerouslySetInnerHtml: The highlighter output is escaped before rendering.
        <code dangerouslySetInnerHTML={{ __html: highlighted }} />
      ) : (
        <code>{content}</code>
      )}
    </pre>
  );
}

function ArtifactDetail({
  gatewayId,
  agentId,
  conversationId,
  artifact,
  shareBaseUrl,
  onBack,
  onClose,
}: {
  gatewayId: string;
  agentId: string;
  conversationId: string;
  artifact: NonNullable<ReturnType<typeof useArtifactList>['data']>[number];
  shareBaseUrl?: string;
  onBack: () => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [pickedVersion, setPickedVersion] = useState<number>();
  const [showSource, setShowSource] = useState(false);
  const [feedback, setFeedback] = useState('');
  const version = pickedVersion ?? artifact.version;
  const versionKey = [
    ...conversationArtifactsKey(gatewayId, agentId, conversationId),
    artifact.id,
    version,
  ];
  const sourceOptions = queryOptions({
    queryKey: [...versionKey, 'source'],
    queryFn: ({ signal }) =>
      artifactsApi.version(gatewayId, agentId, conversationId, artifact.id, version, signal),
  });
  const source = useQuery({ ...sourceOptions, enabled: showSource });
  const documentOptions = queryOptions({
    queryKey: [...versionKey, 'document'],
    queryFn: ({ signal }) =>
      artifactsApi.document(gatewayId, agentId, conversationId, artifact.id, version, signal),
  });
  const visibility = useMutation({
    mutationFn: (next: 'private' | 'public') =>
      artifactsApi.visibility(gatewayId, agentId, conversationId, artifact.id, {
        visibility: next,
      }),
    onSuccess: (next) => {
      client.setQueryData(
        conversationArtifactsKey(gatewayId, agentId, conversationId),
        (current) =>
          Array.isArray(current)
            ? current.map((item) => (item.id === next.id ? next : item))
            : current,
      );
      setFeedback(next.visibility === 'public' ? 'Share link enabled.' : 'Share link revoked.');
    },
  });
  const shareUrl =
    shareBaseUrl && artifact.publicPath
      ? new URL(artifact.publicPath, shareBaseUrl).toString()
      : null;

  async function copy(text: string, success: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback(success);
    } catch {
      setFeedback('Clipboard access is unavailable.');
    }
  }

  async function copyArtifactHtml() {
    try {
      const saved =
        client.getQueryData(documentOptions.queryKey) ?? (await client.fetchQuery(documentOptions));
      if (!saved) throw new Error('The HTML could not be read.');
      await copy(saved.document, 'HTML copied.');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The HTML could not be read.');
    }
  }

  async function downloadArtifactHtml() {
    try {
      const saved =
        client.getQueryData(documentOptions.queryKey) ?? (await client.fetchQuery(documentOptions));
      if (!saved) throw new Error('The HTML could not be read.');
      downloadHtml(artifact.title, version, saved.document);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The HTML could not be read.');
    }
  }

  const versionOptions = Array.from({ length: artifact.version }, (_, index) => {
    const number = artifact.version - index;
    return {
      value: String(number),
      label: `v${number}${number === artifact.version ? ' · latest' : ''}`,
    };
  });

  return (
    <>
      <ToolbarItem placement="start">
        <button
          type="button"
          aria-label="All artifacts"
          onClick={onBack}
          className="grid size-8 place-items-center rounded-control text-muted transition-colors hover:bg-glass-hover hover:text-ink"
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{artifact.title}</h2>
        <Select
          id="artifact-version"
          label="Artifact version"
          options={versionOptions}
          value={String(version)}
          onChange={(next) => setPickedVersion(Number(next))}
          compact
        />
      </ToolbarItem>
      <ToolbarItem placement="end">
        <ToolbarButton
          icon={showSource ? Eye : Code}
          label={showSource ? 'Show preview' : 'View source'}
          pressed={showSource}
          onClick={() => setShowSource((shown) => !shown)}
        />
        <Menu.Root>
          <Menu.Trigger render={<ToolbarButton icon={Download} label="Download or copy HTML" />} />
          <Menu.Portal>
            <Menu.Positioner align="end" sideOffset={8} className="z-[60]">
              <Menu.Popup className={`${popupSurface} min-w-40 p-1.5`}>
                <Menu.Item className={rowMenuItem} onClick={() => void downloadArtifactHtml()}>
                  <Download size={15} aria-hidden="true" /> Download HTML
                </Menu.Item>
                <Menu.Item className={rowMenuItem} onClick={() => void copyArtifactHtml()}>
                  <Clipboard size={15} aria-hidden="true" /> Copy HTML
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        {shareBaseUrl ? (
          <ToolbarButton
            icon={artifact.visibility === 'public' ? LockKeyhole : Link2}
            label={artifact.visibility === 'public' ? 'Make artifact private' : 'Share artifact'}
            disabled={visibility.isPending}
            onClick={() =>
              visibility.mutate(artifact.visibility === 'public' ? 'private' : 'public')
            }
          />
        ) : null}
        {shareUrl ? (
          <ToolbarButton
            icon={Clipboard}
            label="Copy share link"
            onClick={() => void copy(shareUrl, 'Share link copied.')}
          />
        ) : null}
        <ToolbarButton icon={X} label="Close artifacts" onClick={onClose} />
      </ToolbarItem>

      {feedback ? (
        <p role="status" className="px-4 pt-2 text-xs text-muted">
          {feedback}
        </p>
      ) : null}
      {visibility.isError ? (
        <p role="alert" className="px-4 pt-2 text-sm text-danger">
          {visibility.error.message}
        </p>
      ) : null}
      {showSource ? (
        source.isError ? (
          <p role="alert" className="p-4 text-sm text-danger">
            {source.error.message}
          </p>
        ) : source.data ? (
          <ArtifactSource content={source.data.content} type={artifact.type} />
        ) : (
          <p role="status" className="p-4 text-sm text-muted">
            Loading source…
          </p>
        )
      ) : (
        <iframe
          title={`${artifact.title} preview`}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={artifactsApi.previewUrl(gatewayId, agentId, conversationId, artifact.id, version)}
          className="min-h-0 flex-1 border-0 bg-white"
        />
      )}
    </>
  );
}

function useArtifactList(gatewayId: string, agentId: string, conversationId: string | null) {
  return useQuery({
    queryKey: conversationArtifactsKey(gatewayId, agentId, conversationId ?? ''),
    queryFn: ({ signal }) =>
      conversationId
        ? artifactsApi.list(gatewayId, agentId, conversationId, signal)
        : Promise.resolve([]),
    enabled: conversationId !== null,
  });
}

export function ConversationArtifacts({
  gatewayId,
  agentId,
  conversationId,
  shareBaseUrl,
  focusArtifactId,
  focusRevision,
  onClose,
}: {
  gatewayId: string;
  agentId: string;
  conversationId: string | null;
  shareBaseUrl?: string;
  focusArtifactId?: string;
  focusRevision?: number;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const requestedFocusRevision = focusRevision ?? 0;
  const appliedFocusRevision = useRef(0);
  const listing = useArtifactList(gatewayId, agentId, conversationId);

  useEffect(() => {
    if (requestedFocusRevision === appliedFocusRevision.current || !focusArtifactId) return;
    appliedFocusRevision.current = requestedFocusRevision;
    setSelectedId(focusArtifactId);
  }, [focusArtifactId, requestedFocusRevision]);

  const selected = conversationId ? listing.data?.find(({ id }) => id === selectedId) : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!selected ? (
        <ToolbarItem placement="end">
          <ToolbarButton icon={X} label="Close artifacts" onClick={onClose} />
        </ToolbarItem>
      ) : null}
      {!conversationId ? (
        <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto p-6">
          <EmptyState
            icon={Layers3}
            title="Start a conversation first"
            description="Artifacts created in a conversation will appear here."
          />
        </div>
      ) : selected ? (
        <ArtifactDetail
          key={selected.id}
          gatewayId={gatewayId}
          agentId={agentId}
          conversationId={conversationId}
          artifact={selected}
          shareBaseUrl={shareBaseUrl}
          onBack={() => setSelectedId(undefined)}
          onClose={onClose}
        />
      ) : listing.isError ? (
        <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto p-6">
          <EmptyState
            icon={CircleAlert}
            title="Artifacts could not be loaded"
            description={listing.error.message}
            action={
              <Button type="button" size="field" onClick={() => void listing.refetch()}>
                Try again
              </Button>
            }
          />
        </div>
      ) : listing.isPending ? (
        <p role="status" className="p-4 text-sm text-muted">
          Loading artifacts…
        </p>
      ) : listing.data.length ? (
        <ul aria-label="Artifacts" className="grid content-start gap-1 overflow-y-auto p-3">
          {listing.data.map((artifact) => (
            <li key={artifact.id}>
              <button
                type="button"
                onClick={() => setSelectedId(artifact.id)}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-glass-hover"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">
                    {artifact.title}
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {names[artifact.type]} · Version {artifact.version}
                  </span>
                </span>
                {artifact.visibility === 'public' ? (
                  <span className="shrink-0 text-xs text-muted">Shared</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto p-6">
          <EmptyState
            icon={Layers3}
            title="No artifacts yet"
            description="Artifacts created in this conversation will appear here. Ask the agent for a page, document, image, interactive component, or diagram."
          />
        </div>
      )}
    </div>
  );
}
