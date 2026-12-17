import { Menu } from '@base-ui/react/menu';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Cookie,
  Database,
  Ellipsis,
  ExternalLink,
  History,
  RotateCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import { type RefObject, useEffect, useState } from 'react';
import type { BrowserCommand, BrowserData } from '../../../../shared/browser';
import { INSPECTOR_EDGE, toolbarGapStyle } from '../../shell/useShellLayout';
import { Button } from '../../ui/Button';
import { fieldClassName } from '../../ui/fieldStyle';
import { Overlay, OverlayActions } from '../../ui/Overlay';
import { popupSurface } from '../../ui/popup';
import { rowMenuItem } from '../../ui/RowContextMenu';
import { ToolbarButton } from '../../ui/ToolbarButton';

const clearing = {
  history: {
    title: 'Clear browsing history',
    description: "This removes the recent sites and navigation history in this agent's browser.",
    icon: History,
  },
  cookies: {
    title: 'Clear cookies',
    description: "This signs this agent's browser out of sites across its conversations.",
    icon: Cookie,
  },
  cache: {
    title: 'Clear browser cache',
    description: "This removes the files this agent's browser cached to load sites faster.",
    icon: Database,
  },
};

export function BrowserToolbar({
  input,
  url,
  loading,
  canBack,
  canForward,
  favorite,
  runCommand,
  onNavigate,
  onFavorite,
  onExternal,
  onScreenshot,
  onClear,
  onImportCookies,
}: {
  input: RefObject<HTMLInputElement | null>;
  url: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  favorite: boolean;
  runCommand: (command: BrowserCommand) => void;
  onNavigate: (url: string) => void;
  onFavorite: () => void;
  onExternal: () => void;
  onScreenshot: () => void;
  onClear: (data: BrowserData) => Promise<boolean>;
  onImportCookies: () => void;
}) {
  const [address, setAddress] = useState(url);
  const [choice, setChoice] = useState<BrowserData>();
  const [busy, setBusy] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);
  const detail = choice ? clearing[choice] : undefined;

  useEffect(() => setAddress(url), [url]);

  return (
    <div
      className="flex h-(--toolbar) min-w-0 shrink-0 items-center border-b border-glass-edge"
      style={{ ...toolbarGapStyle, paddingInline: INSPECTOR_EDGE }}
    >
      <ToolbarButton
        variant="field"
        icon={ArrowLeft}
        label="Back"
        disabled={!canBack}
        onClick={() => runCommand('back')}
      />
      <ToolbarButton
        variant="field"
        icon={ArrowRight}
        label="Forward"
        disabled={!canForward}
        onClick={() => runCommand('forward')}
      />
      <ToolbarButton
        variant="field"
        icon={loading ? X : RotateCw}
        label={loading ? 'Stop loading' : 'Reload page'}
        disabled={!url}
        onClick={() => runCommand(loading ? 'stop' : 'reload')}
      />
      <form
        className="relative min-w-0 flex-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (address.trim()) onNavigate(address);
        }}
      >
        <Search
          size={13}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted"
        />
        <input
          ref={input}
          aria-label="Address or search"
          placeholder="Address or search"
          className={`${fieldClassName} h-7 pl-7`}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && address !== url) {
              event.stopPropagation();
              setAddress(url);
            }
          }}
        />
      </form>
      <ToolbarButton
        variant="field"
        icon={Star}
        filled={favorite}
        label={favorite ? 'Remove from favorites' : 'Add to favorites'}
        disabled={!url}
        onClick={onFavorite}
      />
      <Menu.Root>
        <Menu.Trigger
          render={<ToolbarButton variant="field" icon={Ellipsis} label="Browser options" />}
        />
        <Menu.Portal>
          <Menu.Positioner align="end" sideOffset={6} className="z-50">
            <Menu.Popup className={`${popupSurface} min-w-52 p-1`}>
              <Menu.Item className={rowMenuItem} disabled={!url} onClick={onExternal}>
                <ExternalLink size={15} /> Open in default browser
              </Menu.Item>
              <Menu.Item className={rowMenuItem} disabled={!url} onClick={onScreenshot}>
                <Camera size={15} /> Copy page screenshot
              </Menu.Item>
              <Menu.Item className={rowMenuItem} onClick={onImportCookies}>
                <Cookie size={15} /> Import cookies…
              </Menu.Item>
              <Menu.Separator className="my-1 h-px bg-glass-edge" />
              {(Object.keys(clearing) as BrowserData[]).map((data) => {
                const { icon: Icon, title } = clearing[data];
                return (
                  <Menu.Item
                    key={data}
                    className={rowMenuItem}
                    onClick={() => {
                      setClearFailed(false);
                      setChoice(data);
                    }}
                  >
                    <Icon size={15} /> {title}
                  </Menu.Item>
                );
              })}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <Overlay
        size="form"
        open={Boolean(choice)}
        title={detail?.title ?? 'Clear browser data'}
        onOpenChange={(open) => {
          if (!open && !busy) setChoice(undefined);
        }}
      >
        {choice && detail ? (
          <div className="grid gap-2 p-7">
            <h2 className="text-lg font-semibold text-ink">{detail.title}</h2>
            <p className="text-sm text-muted">{detail.description}</p>
            {clearFailed ? (
              <p role="alert" className="text-sm text-bad">
                The data could not be cleared.
              </p>
            ) : null}
            <OverlayActions>
              <Button variant="ghost" disabled={busy} onClick={() => setChoice(undefined)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  const cleared = await onClear(choice);
                  setBusy(false);
                  if (cleared) setChoice(undefined);
                  else setClearFailed(true);
                }}
              >
                Clear
              </Button>
            </OverlayActions>
          </div>
        ) : null}
      </Overlay>
    </div>
  );
}
