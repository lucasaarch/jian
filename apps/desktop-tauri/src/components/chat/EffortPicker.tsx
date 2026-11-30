import { Menu } from '@base-ui/react/menu';
import type { AgentModelView, ModelSummary } from '@jian/protocol';
import { Check, ChevronDown } from 'lucide-react';
import { effortInUse, effortsOf } from '../../lib/efforts';
import { popupOption, popupSurface, popupTrigger } from '../popup';

/**
 * How hard the model thinks. Nothing for a model with no say in it, or for one no account offers
 * any more.
 */
export function EffortPicker({
  model,
  chosen,
  onChange,
}: {
  model: ModelSummary | undefined;
  chosen: AgentModelView | undefined;
  onChange: (effort: string) => void;
}) {
  const efforts = effortsOf(model);
  if (!model || !chosen || efforts.length === 0) return null;
  const current = effortInUse(model, chosen);

  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={`Effort: ${current?.label ?? 'none'}`}
        className={`${popupTrigger} shrink-0`}
      >
        <span className="truncate">{current?.label ?? 'Effort'}</span>
        <ChevronDown size={14} className="shrink-0 text-muted" aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="end" sideOffset={8} className="z-50">
          <Menu.Popup aria-label="Effort" className={`${popupSurface} w-52 p-1.5`}>
            <Menu.RadioGroup value={current?.value} onValueChange={onChange}>
              {efforts.map(({ value, label }) => (
                <Menu.RadioItem key={value} value={value} closeOnClick className={popupOption}>
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <Menu.RadioItemIndicator>
                    <Check size={14} aria-hidden="true" />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
