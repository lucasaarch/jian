# Jian design kit

Use this manual when creating or refactoring UI. ChatHistory establishes the visual direction.
Overlay and CodeBlock show how it extends to forms and dense content. Use the same decisions in
Settings. Existing screens can contain older styles. Check each choice against the rules below.

## Decide before drawing

1. **Name the task.** Is the person scanning repeated items, filtering a list, editing a value
   or committing a change? This determines the control and density.
2. **Choose one surface owner.** A group owns its edge. Rows share it. A floating element can
   own a separate surface. Draw a second frame only for a distinct control or readable region.
3. **Rank actions.** Identify the main commitment in the active area. Give repeated actions
   equal, low emphasis. Choose size from the surrounding row independently of importance.
4. **Choose an approved reference below.** Reuse the component when the behavior matches.
   For a different domain, reuse the kit primitives and transfer the visual properties.
   Keep chat data, state and feature-specific CSS in their original feature.
5. **Check the result in context.** Compare with the adjacent controls and the reference.
   A component that looks fine alone can still be the wrong size in its row.

## The shared visual language

The target is compact, quiet and slightly squared. Use spacing and text weight to establish
hierarchy before adding a border, background, badge or icon. Measurements are CSS pixels at
the default root size. Choose a kit variant rather than patching its dimensions locally.

Prefer Tailwind utility classes in the component that owns the markup. Keep CSS for behavior or
selectors Tailwind cannot express cleanly, such as container queries, state relationships across
descendants, and shared styling that genuinely belongs to multiple components. When refactoring a
surface, move ordinary layout, spacing, color and radius declarations into the owning component.

| Decision | Default for new work | When to change it |
| --- | --- | --- |
| Surface | Group related settings in one [SettingsGroup](../packages/ui/src/kit/settings-layout.tsx). For a standalone group use `surfaceCard` with `p-4`. | Floating composer-like panels use `glass-surface`. Use `glass-popup` for transient choices. Overlay supplies its own stronger surface. Keep blur and shadow on the outer layer. |
| Corners | 8 px (`rounded-lg`) is the base radius for surfaces, groups, popups and fields. | Use a smaller radius only when 8 px makes a compact element look too round or blunt; preserve specialized shapes such as avatars and the kit's round bar icon buttons. Avoid pill-shaped fields and actions. |
| Edges | One `border-glass-edge` on a group, subtle dividers between rows. Match the outer clip at the first and last row. | Inset hover targets may have their own 6 px radius. Full-bleed middle rows have square edges. Avoid a rounded highlight cutting into a straight divider. |
| Spacing | 4–6 px within a label or compact control, 8 px between peer controls, 12 px between related fields, 16 px between groups inside a stack. | Keep the parent component's existing page and dialog spacing. Remove empty wrappers when conditional content disappears. |
| Type | IBM Plex Sans. Use 13 px medium for compact titles, 12 px muted for status and hints, 14 px for form values and 15 px for conversation text. | Use IBM Plex Mono for code, tabular figures for changing counts. A section heading earns its place only when it distinguishes groups. |
| Color | `ink` for content, `muted` for support, `glass-hover` for hover, `glass-press` for active states. Use the [theme tokens](../packages/ui/src/styles/themes.css) in both themes. | Reserve `accent` for focus and commitment. Pair `good`, `warn` or `bad` with a meaningful label or icon. Keep provider marks recognizable. |

A repeated row has a stable leading icon, a flexible text column and a stable trailing action.
Use `min-w-0` on the shrinking column, truncate the summary and expose the full value. Let
instructions and errors wrap. Keep a selected row distinguishable from hover without changing
its width or shifting neighboring items. Use a visible keyboard focus indicator.

## Actions

Choose the verb first. Then choose [Action](../packages/ui/src/kit/action.tsx) tone and size.
Specify the tone explicitly. The component default is `glass`.

| User intent | Tone | Examples and limits |
| --- | --- | --- |
| Commit the active task | `primary` | Save, Create, OK in an informational dialog. At most one visible primary per active task. A list of providers can have zero. |
| Find a repeated or secondary action without hovering | `outline` | Configure, Override, Add or Import opening a form. Use equal emphasis across peer rows. |
| Leave, dismiss or take an optional action | `quiet` (ghost) | Cancel beside Save, Back or a low-priority helper. No resting border. Use the actual prop `tone="quiet"`. |
| Confirm a destructive operation | `danger` | Delete or Reset in a confirmation. Explain the effect and keep Cancel available. Avoid a competing primary in that dialog. |
| Stand alone over exposed content | `glass` | A floating action that needs its own background for legibility. Avoid stacking glass buttons inside a framed settings row. |

| Location | Size | Pairing |
| --- | --- | --- |
| Repeated row | `small`, 28 px | Configure and Override, next to compact text or a `SelectButton` |
| Heading or toolbar | `field`, 32 px | Add beside search and filters, Save defaults in a page heading |
| Dialog footer | `regular`, 36 px | Cancel then Save, same size and baseline |
| Standalone icon action | `icon`, 36 px | Supply an accessible name. In a bar use [iconButton](../packages/ui/src/kit/icon-button.ts) with a tooltip and accessible name. |

Use `busy` on the action performing the request and disable conflicting actions. Preserve the
verb while saving. Keep a failed draft open and place the error near the failed control.
A dropdown of commands uses the [menu](../packages/ui/src/kit/menu.tsx). Selecting a value
uses a choice control. Group destructive commands separately.

## Choosing a select

Density follows the job. A long option list needs search. It does not determine trigger height.

| Question | Use | Why |
| --- | --- | --- |
| Does a short choice sit beside an existing label in a repeated row? | `SelectButton`, 28 px | A compact outline trigger. Pass the displayed value as children. Use when options are recognizable without a separate explanation. |
| Does this narrow the current list? | `FilterSelect`, 32 px | Matches `SearchField` and `Action size="field"`. Include an explicit way to clear the filter. |
| Is the value itself the subject of the form? | `SelectField`, 40 px | Give it a visible label and space to read the selected model, account or voice. Use `description` for consequences and `hint` for brief guidance. |
| Can several values be selected together? | `MultiSelectField` | Use `values` and `onValuesChange`. Keep the field height stable as selections accumulate. |
| Would seeing all choices help comparison? | `Segmented` | Use for a few short, mutually exclusive modes that fit. Use `flat` for panel tabs. Switch to a select if labels collide. |
| Does a binary setting apply immediately? | `SwitchControl` or `Toggle` | State the enabled behavior. Give the switch a label. Use a select when there is a third state such as inheritance. |

Keep fields of the same role at the same height. A narrow pane should stack paired fields
before shortening labels or shrinking controls. The [choice controls](../packages/ui/src/kit/select-field.tsx)
enable search at eight options by default for single choices. Pass `searchable` to
`SelectField` when even a shorter list is hard to scan. Use `FieldOption.detail` to distinguish
similar names. Use `onValueChange` for a single choice and `onChange` for `Segmented`.

### Every select and popover opens inward

Measure the anchor center against the viewport midpoint when opening, including after a sidebar
or window resize. If centered, choose the side with available space. Preserve vertical placement
when possible. Above the composer, open upward. Allow collision handling at viewport edges.

| Trigger position | Popup direction | Above or below in LTR | Sideways |
| --- | --- | --- | --- |
| Right half | Grow left | Align right edges with `align="end"` | `side="left"` |
| Left half | Grow right | Align left edges with `align="start"` | `side="right"` |

These are positioner settings. Inspect the shared implementation before using them. Some
`Choice` positioners currently fix alignment to `end`. The exported field props have no
`align` option. Resolve positioning in the shared primitive when implementing this behavior.
Never simulate it with negative margins or a second popup.

Keep the search visible above a vertically scrollable list. Match left and right optical insets
with the scrollbar present. Constrain width, shrink the label and keep the icon and check visible.
Horizontal scrolling belongs inside code, never in a list of choices. Verify selection, Escape,
focus return, no results and disabled options.

## Recipes for new and existing screens

The following TSX fragments share these imports, shown relative to `packages/ui/src`.
Use relative paths from the consuming file. The examples use local state for illustration.
Connect the callbacks to the existing data flow and preserve its save semantics.

```tsx
import { useState } from 'react';
import {
  Action, FilterSelect, Overlay, OverlayActions, PageToolbar, SearchField,
  SelectButton, SelectField, SettingsGroup, SettingsRow, TextField, surfaceCard,
} from './kit';
import { ProviderTitle } from './app/settings/provider-title';
import { CodeBlock } from './components/ui/code-block';
```

### Providers — repeated rows

In [Providers](../packages/ui/src/app/settings/providers-page.tsx), use Files changed for the scan pattern. Give each category one frame. Keep the provider
logo beside its name, connection status beneath it and Configure at the same trailing edge.
Use the same row for connected and disconnected providers. Change the state text and available
action. Avoid a different background, card grid or primary button for each integration.

```tsx
function ProviderGroup({ configure }: { configure: () => void }) {
  return (
    <SettingsGroup title="AI providers">
      <SettingsRow title={<ProviderTitle kind="atlas">Atlas</ProviderTitle>} description="Connected">
        <Action tone="outline" size="small" aria-label="Configure Atlas" onClick={configure}>
          Configure
        </Action>
      </SettingsRow>
    </SettingsGroup>
  );
}
```

### Compact row, filter and full field

The same kind of value can serve three tasks. This example contrasts independent controls.
Render only the relevant one in each location.

```tsx
const languages = [
  { value: 'en', label: 'English' },
  { value: 'pt', label: 'Portuguese' },
];

function LanguageRow() {
  const [value, setValue] = useState('en');
  return (
    <SettingsGroup>
      <SettingsRow title="Preview language">
        <SelectButton label="Preview language" options={languages}
          value={value} onValueChange={setValue}>
          {languages.find((item) => item.value === value)?.label}
        </SelectButton>
      </SettingsRow>
    </SettingsGroup>
  );
}

function VoiceFilters() {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  return (
    <PageToolbar>
      <SearchField label="Search voices" className="min-w-44 flex-1"
        value={query} onValueChange={setQuery} />
      <FilterSelect label="Filter by language" value={filter} onValueChange={setFilter}
        options={[{ value: 'all', label: 'All languages' }, ...languages]} />
    </PageToolbar>
  );
}
```

### Defaults — editing related values

In [Defaults](../packages/ui/src/app/settings/capabilities-page.tsx), use the composer's hierarchy of one frame around related controls. Keep the capability name,
description, model and dependent fields together. Give language and voice equal widths when
they fit. Use the container width so a desktop pane can stack them too. This example shows
the dependent fields for a provider with compatible choices.

```tsx
function SpeechFields() {
  const [language, setLanguage] = useState('en');
  const [voice, setVoice] = useState('default');
  return (
    <div className={`${surfaceCard} @container grid min-w-0 gap-3 p-4`}>
      <div className="grid min-w-0 grid-cols-1 gap-3 @sm:grid-cols-2">
        <SelectField label="Language" value={language} options={languages}
          onValueChange={setLanguage} />
        <SelectField label="Voice" value={voice} onValueChange={setVoice}
          options={[{ value: 'default', label: 'Provider default' },
            { value: 'clear', label: 'Clear' }]} />
      </div>
    </div>
  );
}
```

For [agent overrides](../packages/ui/src/app/settings/agent-defaults-page.tsx), keep the gateway's field order and component variants. Show inheritance
in a compact summary with an outline Override action. On override, expose the same fields and
a named reset action. Put a single primary Save defaults in the heading for a staged page.
Keep immediately applied settings free of a redundant Save. Do not turn an inherited choice
into a stored override just to display it.

### Overlay — one task with a clear exit

Use [Overlay](../packages/ui/src/kit/overlay.tsx) for a focused task. Use `form` for a form,
`page` for longer reading and `comparison` for side-by-side review. Give a full destination
its own page. Keep descriptions in the body. Align header, body and actions with
[overlay-body](../packages/ui/src/styles/kit.css). Its inset is 20 px, 16 px on phones.
Keep the title and actions fixed while the body scrolls. Reserve scrollbar space once.

```tsx
function Rename({ open, close, save, busy }: {
  open: boolean;
  close: () => void;
  save: (name: string) => void;
  busy: boolean;
}) {
  const [name, setName] = useState('');
  return (
    <Overlay title="Rename profile" size="form" open={open} dismissible={!busy}
      onOpenChange={(next) => { if (!next) close(); }}
      onOpenChangeComplete={(next) => { if (!next) setName(''); }}>
      <form className="overlay-body grid gap-3" onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && !busy) save(name.trim());
      }}>
        <TextField label="Name" value={name} disabled={busy}
          onChange={(event) => setName(event.target.value)} />
        <OverlayActions>
          <Action tone="quiet" disabled={busy} onClick={close}>Cancel</Action>
          <Action tone="primary" type="submit" busy={busy} disabled={!name.trim()}>Save</Action>
        </OverlayActions>
      </form>
    </Overlay>
  );
}
```

Keep `OverlayActions` inside the form so the submit button stays associated with it.
Close on successful save. Use OK for an informational dialog. Omit a duplicate header close
when the footer provides an exit. For deletion use [ConfirmDialog](../packages/ui/src/kit/confirm-dialog.tsx)
with `phrase` for copyable typed confirmation. Keep content mounted through the fade and scale
on exit. Respect reduced motion and restore keyboard focus.

### CodeBlock — readable technical content

Use [CodeBlock](../packages/ui/src/components/ui/code-block.tsx) for source, structured errors
or logs. Show a short, readable explanation before technical details. Use the default variant
in conversation and `inset` inside an existing frame. Pass raw text so Copy preserves the
original. Use `plain` for unfinished streaming text, `wrapped` for long prose-like logs and
`showWrap={false}` only where a wrap control would add no value.

```tsx
function ErrorDetails({ message }: { message: string }) {
  return (
    <CodeBlock variant="inset" language="json"
      text={JSON.stringify({ message }, null, 2)} />
  );
}
```

Keep language and Copy in the header. The [diff layout](../packages/ui/src/styles/code-change.css)
has 6 px vertical padding. Its line numbers stay fixed on horizontal scroll and grow with
the digit count. Avoid outer padding that separates the gutter from the frame.

## What to borrow from ChatHistory

| Reference | Transfer to other tasks | Keep specific to this component |
| --- | --- | --- |
| [Composer](../packages/ui/src/components/sessions/composer.tsx) | One glass surface with 8 px corners, 10 px padding and 6 px gaps. Every control is 32 px square with 6 px corners; select and protection triggers follow the same size and radius. Keep the frame steady on focus. | Transparent 15 px draft. |
| [Files changed](../packages/ui/src/styles/code-change.css) | One group with a muted 12 px title aligned to its rows. Use 8 px before the list, 2 px between compact rows, and the 8 px base radius for hover corners. | File paths, counts and diff actions. |
| [User message](../packages/ui/src/styles/surfaces-content.css) | Quiet `--glass` background, thin `glass-edge`, 8 px corners, 14 px horizontal and 8 px vertical padding. | Right alignment, 85% maximum width and 15 px left-aligned prose. |
| [Subagent card](../packages/ui/src/components/sessions/crew.tsx) · [Styles](../packages/ui/src/styles/crew.css) | Compact two-line summary, 8 px base radius, 12 px horizontal and 10 px vertical padding. Lead with identity, keep metadata muted and action visible. | Bot and Subagent label, name, time and arrow above status, tier and model. |
| [Composer popovers and selects](../packages/ui/src/styles/model-menu.css) · [Controls](../packages/ui/src/styles/controls.css) | 8 px popup corners, 6 px trigger and option corners, 13 px labels, balanced insets, a check for selection. Right-side triggers open left; left-side triggers open right. | Model list uses 6 px padding and an overlaid scrollbar. Shared form choices own their padding. |

## Refactor an inconsistent screen

| Symptom | Decision |
| --- | --- |
| Every provider looks like a separate call to action | Group equivalent rows. Use one status treatment, one trailing outline action and a shared edge. Keep provider logos, remove decorative tiles. |
| A 40 px selector sits beside a 32 px search | If it filters results use `FilterSelect`. If it edits a saved default move it into a labeled form group. |
| Every setting has its own prominent Save button | Identify the persistence boundary. Keep one Save for a staged form. For an immediate change, show progress and recovery at the field. |
| Nested frames compete with the content | Keep the group frame. Use spacing inside, an inset CodeBlock for diagnostics and the Overlay footer for actions. |
| A long value pushes actions off screen | Let the text column shrink. Stack dependent fields, preserve action labels and expose full values in the picker. |

## Review before delivery

- Compare the reference and candidate at the same scale. Check leading edges, baselines,
  hit areas, radius, text hierarchy and number of visible frames. Explain intentional differences.
- Compare repeated rows with short and very long names, hovered, selected and disabled.
  Check loading, empty, failure and busy states without shifting adjacent content.
- Open selectors on each half of the screen. Search until the scrollbar disappears. Restore
  results and verify equal insets, no sideways scrolling and an accessible selected item.
- Check keyboard focus, pointer use, Escape, touch, reduced motion and both animation directions.
  Inspect desktop, a narrow pane and phone in both themes. Report unverified states.
