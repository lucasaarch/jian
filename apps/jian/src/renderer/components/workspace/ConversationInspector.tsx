import { Globe, X } from 'lucide-react';
import { useIsPresent } from 'motion/react';
import type { BrowserScope } from '../../../shared/browser';
import { mac } from '../../lib/window/platform';
import { useShell } from '../shell/shellContext';
import { Inspector, ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ui/ToolbarButton';
import { BrowserPanel } from './browser/BrowserPanel';
import { useInspectorBrowser } from './browser/useInspectorBrowser';

interface ConversationInspectorProps extends BrowserScope {
  adoptDraft: boolean;
}

export function ConversationInspector(props: ConversationInspectorProps) {
  const { inspector } = useShell();
  const present = useIsPresent();
  const bridge = window.jian?.browser;
  const { state, error, run } = useInspectorBrowser(bridge, props, props.adoptDraft);
  if (!bridge) return null;

  const showingBrowser = inspector.shown && !inspector.documentOpen;
  const visible = showingBrowser && present;

  return (
    <>
      <ToolbarItem placement="end">
        <ToolbarButton
          icon={Globe}
          label={showingBrowser ? 'Hide browser' : 'Show browser'}
          shortcut={inspector.documentOpen ? undefined : mac ? '⇧⌘B' : 'Ctrl+Shift+B'}
          expanded={showingBrowser}
          pressed={showingBrowser}
          onClick={inspector.documentOpen ? inspector.showDefault : inspector.toggle}
        />
      </ToolbarItem>
      {inspector.documentOpen ? null : (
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
      )}
    </>
  );
}
