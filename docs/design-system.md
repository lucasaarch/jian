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
| Corners | Set `--radius` in `styles/themes.css`. Standard cards and popups use the base (16 px), dialogs use 1.25× (20 px), and the composer and its palette use 1.5× (24 px). | Keep inputs and selects at 8 px. Use pill-shaped actions and preserve specialized shapes such as avatars and round bar buttons. |
| Edges | One `border-glass-edge` on a group, subtle dividers between rows. Match the outer clip at the first and last row. | For menu and select highlights, subtract the border and padding from the popup radius. Use `rounded-option` with 4 px padding and `rounded-option-spaced` with 6 px. Full-bleed middle rows have square edges. Avoid a rounded highlight cutting into a straight divider. |
| Spacing | 4–6 px within a label or compact control, 8 px between peer controls, 12 px between related fields, 16 px between groups inside a stack. | Keep the parent component's existing page and dialog spacing. Remove empty wrappers when conditional content disappears. |
| Type | IBM Plex Sans. Use 13 px medium for compact titles, 12 px muted for status and hints, 14 px for form values and 15 px for conversation text. | Use IBM Plex Mono for code, tabular figures for changing counts. A section heading earns its place only when it distinguishes groups. |
| Color | `ink` for content, `muted` for support, `glass-hover` for hover, `glass-press` for active states. Use the [theme tokens](../packages/ui/src/styles/themes.css) in both themes. | Reserve `accent` for focus and commitment. Pair `good`, `warn` or `bad` with a meaningful label or icon. Keep provider marks recognizable. |

For nested navigation, show the active parent through its label or icon and reserve the persistent
surface highlight for the selected child. Do not stack two selected backgrounds when the child
already identifies the current destination. Keep hover feedback available on both rows.

A repeated row has a stable leading icon, a flexible text column and a stable trailing action.
Use `min-w-0` on the shrinking column, truncate the summary and expose the full value. Let
instructions and errors wrap. Keep a selected row distinguishable from hover without changing
its width or shifting neighboring items. Use a visible keyboard focus indicator.

## Actions

Choose the verb first. Then choose [Action](../packages/ui/src/kit/action.tsx) tone and size.
Specify the tone explicitly. The component default is `glass`.

| User intent | Tone | Examples and limits |
| --- | --- | --- |
| Commit the active task | `primary` | Save or Create. At most one visible primary per active task. A list of providers can have zero. |
| Find a repeated or secondary action without hovering | `outline` | Configure, Override, Add or Import opening a form, or OK in an informational dialog. Use equal emphasis across peer rows. |
| Leave, dismiss or take an optional action | `quiet` (ghost) | Cancel beside Save, Back or a low-priority helper. No resting border. Use the actual prop `tone="quiet"`. |
| Confirm a destructive operation | `danger` | Delete or Reset in a confirmation. Explain the effect and keep Cancel available. Avoid a competing primary in that dialog. |
| Stand alone over exposed content | `glass` | A floating action that needs its own background for legibility. Avoid stacking glass buttons inside a framed settings row. |

| Location | Size | Pairing |
| --- | --- | --- |
| Any action | `small`, `field` or `regular`, 32 px high | Keep text size and horizontal padding appropriate to its role. |
| Icon action | `icon`, 32 px round | Supply an accessible name. In a bar use [iconButton](../packages/ui/src/kit/icon-button.ts), 32 px round, with a tooltip and accessible name. |

Use `busy` on the action performing the request and disable conflicting actions. Preserve the
verb while saving. Keep a failed draft open and place the error near the failed control.
A dropdown of commands uses the [menu](../packages/ui/src/kit/menu.tsx). Selecting a value
uses a choice control. Group destructive commands separately.

## Choosing a select

Density follows the job. A long option list needs search. It does not determine trigger height.

| Question | Use | Why |
| --- | --- | --- |
| Does a short choice sit beside an existing label in a repeated row? | `SelectButton`, 32 px | A compact outline trigger. Pass the displayed value as children. Use when options are recognizable without a separate explanation. |
| Does this narrow the current list? | `FilterSelect`, 32 px | Matches `SearchField` and `Action size="field"`. Include an explicit way to clear the filter. |
| Is the value itself the subject of the form? | `SelectField`, 32 px | Give it a visible label and space to read the selected model, account or voice. Use `description` for consequences and `hint` for brief guidance. |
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

Use `PopupSearch` above the scrolling options. Its 32 px row has a 6 px inset above and on both sides, no bottom inset,
10 px horizontal padding and a 16 px search icon. Match left and right optical insets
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

### Providers — independent cards

In [Providers](../packages/ui/src/app/settings/providers-page.tsx), follow the Gateway V2 provider
cards: one bordered, 8 px card per provider, with its mark at the leading edge, name and account
summary in the flexible center, and connection state plus one trailing action. Keep the card's
ground and height consistent for connected and disconnected providers. Use a check for a connected
provider and an add action when it is not connected; show unreachable as a labeled state. Keep
account management behind the same card action, and use inset divided rows only when accounts need
direct per-account actions. Place cards in a responsive grid under quiet section headings; do not
wrap the grid in another card.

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

Use one Conversation model for new chats and channel replies; do not add a separate Channels model field.
Capability cards that can be turned off put the kit's switch in the upper-right of the card. Their
selects choose only a provider, account or model; activation belongs to the switch, never an `Off`
option in the list.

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

Use [Overlay](../packages/ui/src/kit/overlay.tsx) for a focused task. Its outer frame and internal
cards use the 16 px surface radius; inset account and detail cards use the same edge and radius, with
one clear spacing step between the dialog body and each card. Use a bordered secondary action for
an informational dialog's OK when it should read as a real exit control. Use `form` for a form,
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
| [Composer](../packages/ui/src/components/sessions/composer.tsx) | One glass surface with 24 px corners, 10 px padding and 6 px gaps. Attachment, context and send buttons are 32 px round. Model and effort triggers are pills inside the composer only. Keep the frame steady on focus. | Transparent 15 px draft. |
| [Files changed](../packages/ui/src/styles/code-change.css) | One group with a muted 12 px title aligned to its rows. Use 8 px before the list, 2 px between compact rows, and 8 px hover corners. | File paths, counts and diff actions. |
| [Agent message](../packages/ui/src/components/sessions/conversation/answer-markdown.tsx) | Left-aligned neutral bubbles with the same inset as user messages. Separate paragraphs by 6 px and turns by 16 px. | Keep structured Markdown intact. Code may use the full column. Tables wrap within the normal bubble width. Group the tail after seven bubbles. |
| [User message](../packages/ui/src/styles/surfaces-content.css) | User bubbles and the Send button share the agent color and contrasting text. Rose uses the theme’s default text color. White agents use black bubbles in light mode and white bubbles in dark mode. Photo avatars use glass. Use the composer radius, 16 px horizontal and 10 px vertical padding. | Right alignment, 85% maximum width and 15 px left-aligned prose. |
| [Subagent bubble](../packages/ui/src/components/sessions/crew.tsx) · [Styles](../packages/ui/src/styles/crew.css) | Stack one agent bubble per task with the same width limit, padding, radius and spacing as replies. Wrap metadata on narrow screens. Lead with identity, keep metadata muted and action visible. | Bot icon, task name, time and arrow above status, tier and model. |
| [Questions and approvals](../packages/ui/src/components/sessions/decision-cards.tsx) | Use an agent bubble for each question. Inset choices with the attachment radius and label the recommended choice. Approvals retain their separate frame. | The agent's Markdown prompt, recommendation and answer state. |
| [Composer popovers and selects](../packages/ui/src/styles/model-menu.css) · [Controls](../packages/ui/src/styles/controls.css) | 8 px popup corners, 6 px trigger and option corners, 13 px labels, balanced insets, a check for selection. Right-side triggers open left; left-side triggers open right. | Model list uses 6 px padding and an overlaid scrollbar. Shared form choices own their padding. |

Animate new bubbles once from their lower corner. Show each completed message as a whole. Keep
partial drafts out of the chat and older bubbles still when history loads. Respect reduced motion.

Put actions next to each bubble, right of the agent and left of the user. Align the icons
with the last line of text. Copy and reply apply to that bubble. Offer reactions only where they communicate useful
feedback to the recipient.

## Refactor an inconsistent screen

| Symptom | Decision |
| --- | --- |
| Every provider looks like a separate call to action | Group equivalent rows. Use one status treatment, one trailing outline action and a shared edge. Keep provider logos, remove decorative tiles. |
| Inputs, selects and actions differ in height | Use the kit's 32 px single-line field and action primitives. Textareas keep a comfortable multiline height with the same field edge, radius and padding. |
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
