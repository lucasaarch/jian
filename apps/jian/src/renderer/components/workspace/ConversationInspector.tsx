import { Globe, Layers3, X } from 'lucide-react';
import { useIsPresent } from 'motion/react';
import { useEffect, useState } from 'react';
import type { BrowserScope } from '../../../shared/browser';
import { onArtifactFocus } from '../../lib/artifact-events';
import { onConversationDiff } from '../../lib/chat/diff-focus';
import { mac } from '../../lib/window/platform';
import { useShell } from '../shell/shellContext';
import { Inspector, ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ui/ToolbarButton';
import { BrowserPanel } from './browser/BrowserPanel';
import { useInspectorBrowser } from './browser/useInspectorBrowser';
import { ConversationArtifacts } from './ConversationArtifacts';
import { ConversationDiff } from './ConversationDiff';

interface ConversationInspectorProps extends BrowserScope {
  adoptDraft: boolean;
  shareBaseUrl?: string;
}

export function ConversationInspector(props: ConversationInspectorProps) {
  const { inspector } = useShell();
  const present = useIsPresent();
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const [artifactFocus, setArtifactFocus] = useState({ artifactId: '', revision: 0 });
  const scope = JSON.stringify([props.gatewayId, props.agentId, props.conversationId]);
  const [diff, setDiff] = useState<{ scope: string; patch: string }>();
  const patch = diff?.scope === scope ? diff.patch : undefined;
  const bridge = window.jian?.browser;
  const { state, error, run } = useInspectorBrowser(bridge, props, props.adoptDraft);

  useEffect(
    () =>
      onArtifactFocus((detail) => {
        if (
          detail.gatewayId === props.gatewayId &&
          detail.agentId === props.agentId &&
          detail.conversationId === props.conversationId
        ) {
          setDiff(undefined);
          setArtifactsOpen(true);
          setArtifactFocus((focus) => ({
            artifactId: detail.artifactId,
            revision: focus.revision + 1,
          }));
        }
      }),
    [props.agentId, props.conversationId, props.gatewayId],
  );

  useEffect(() => {
    if (!props.conversationId) setArtifactsOpen(false);
  }, [props.conversationId]);

  useEffect(
    () =>
      onConversationDiff((detail) => {
        if (
          detail.gatewayId === props.gatewayId &&
          detail.agentId === props.agentId &&
          detail.conversationId === props.conversationId
        ) {
          setArtifactsOpen(false);
          setDiff({ scope, patch: detail.patch });
        }
      }),
    [props.agentId, props.conversationId, props.gatewayId, scope],
  );

  const showingBrowser = inspector.shown && !inspector.documentOpen && !artifactsOpen && !patch;
  const visible = showingBrowser && present;

  return (
    <>
      {bridge ? (
        <ToolbarItem placement="end">
          <ToolbarButton
            icon={Globe}
            label={showingBrowser ? 'Hide browser' : 'Show browser'}
            shortcut={inspector.documentOpen ? undefined : mac ? '⇧⌘B' : 'Ctrl+Shift+B'}
            expanded={showingBrowser}
            pressed={showingBrowser}
            onClick={() => {
              if (patch) setDiff(undefined);
              if (inspector.documentOpen) inspector.showDefault();
              else inspector.toggle();
            }}
          />
        </ToolbarItem>
      ) : null}
      <ToolbarItem placement="end">
        <ToolbarButton
          icon={Layers3}
          label={artifactsOpen ? 'Hide artifacts' : 'Show artifacts'}
          expanded={artifactsOpen}
          pressed={artifactsOpen}
          onClick={() => {
            setDiff(undefined);
            if (artifactsOpen) inspector.toggle();
            else setArtifactsOpen(true);
          }}
        />
      </ToolbarItem>
      {patch ? (
        <Inspector veil onClose={() => setDiff(undefined)}>
          <ConversationDiff patch={patch} onClose={() => setDiff(undefined)} />
        </Inspector>
      ) : artifactsOpen ? (
        <Inspector veil onClose={() => setArtifactsOpen(false)}>
          <ConversationArtifacts
            gatewayId={props.gatewayId}
            agentId={props.agentId}
            conversationId={props.conversationId}
            shareBaseUrl={props.shareBaseUrl}
            focusArtifactId={artifactFocus.artifactId}
            focusRevision={artifactFocus.revision}
            onClose={inspector.toggle}
          />
        </Inspector>
      ) : !artifactsOpen && bridge && !inspector.documentOpen ? (
        <Inspector>
          <ToolbarItem placement="end">
            <ToolbarButton icon={X} label="Close browser" onClick={inspector.toggle} />
          </ToolbarItem>
          {visible &&
            (state ? (
              <BrowserPanel
                bridge={bridge}
                scope={props}
                state={state}
                error={error}
                run={run}
                visible={visible}
              />
            ) : (
              <p role={error ? 'alert' : 'status'} className="p-3 text-sm text-muted">
                {error ?? 'Opening browser…'}
              </p>
            ))}
        </Inspector>
      ) : null}
    </>
  );
}
