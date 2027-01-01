# Corral design system

Corral puts the request, current answer and controls for stopping work within reach throughout a conversation.
Use the [session panel](docs/specs/features/session-panel.md) for inspection. Preserve the user's drafts, focus,
scroll position and way back when changing the layout. Keep errors and recovery actions understandable at narrow widths.

## Kit-first composition

1. Start with the [public components](packages/react/src/components/index.ts) exported by `@corral/react/components`.
2. Compose them. When a control needs a label, event, ref or controlled state, extend that control.
3. Add a component only for a capability the kit cannot express. Keep a single public implementation of each control.
   The [kit provenance record](packages/react/src/components/README.md) identifies the original imports.

Studio owns navigation, preferences and shortcuts. Do not give a second owner to these when adopting the kit's sidebar.
Keep native field grouping, names, values and descriptions for schema-driven questions.
Use shared focus and popup behavior. Restore focus when closing a surface and keep covered regions out of keyboard navigation.

## Colors

Every token has one name and one definition. Do not add an alias or override a value in a later file.

| File | Holds |
| --- | --- |
| [tokens.css](packages/react/src/tokens.css) | Colors, surfaces, shadows, type scale, motion |
| [theme.css](packages/react/src/theme.css) | Corral's own roles: code syntax, charts, control heights, layout widths, focus, scrollbars |
| [typeset.css](packages/react/src/typeset.css) | Markdown styles |
| [effects.css](packages/react/src/effects.css) | Shared keyframes and effect classes |

| Role | Use |
| --- | --- |
| `background`, `card`, `surface-1` to `surface-8` | The floor, raised content and the elevation ladder |
| `muted` | Quiet fills such as a tab track or a code block |
| `foreground`, `muted-foreground` | Text and secondary text |
| `hover`, `active`, `selected`, `tint` | Pointer, press, choice and a see-through control fill |
| `border`, `border-subtle` | An outer edge, and a hairline inside a bordered group |
| `emphasis` | Live, in progress or switched on |
| `success`, `warning`, `destructive`, `info` | Outcomes, errors and destructive actions |
| `focus-ring` | Keyboard focus and nothing else |
| `hue-red`, `-amber`, `-green`, `-blue`, `-purple` | A badge or tag's tint or dot, never its text |

Keep raw palette values in the token files and the theme module. A status needs a text or icon cue alongside color.
[One map](packages/react/src/components/tone.ts) turns a state's tone into its dot, text and badge colors.
Only the neutral dot is lighter than its text, because the text needs contrast.
Menus rise two surface levels and dialogs four, capped at eight. Nested surfaces must remain distinct in dark mode.

## Themes

A theme changes color only. Preserve motion, type, spacing and control geometry.
[Appearance](apps/studio/src/workbench/themes/appearance.ts) is one choice. Selecting system, light or dark clears the named palette.
Selecting a named palette sets its base as the fallback. If the palette disappears, use that base.
Monaco and xterm parse their own colors, so pass resolved values. Keep imported syntax and terminal colors faithful to
[their sources](THIRD-PARTY-NOTICES/themes.md). Adjust built-in UI colors for contrast. For personal themes,
[show a warning below 4.5 to 1](apps/studio/src/pages/settings/ThemeEditor.tsx) and let the person decide.

[Theme files](apps/studio/src/workbench/themes/json.ts) are JSON objects up to 64 KiB. Reject unknown or missing fields.
Accept exactly `corralTheme` (1), `name` (1–40 code points after trimming), `base` (`light` or `dark`),
`ui` and `syntax` (the nine and eight [named colors](apps/studio/src/workbench/themes/palette.ts)),
and `terminal` (16 ANSI colors in order). Accept six-digit hex colors and store lower-case `#rrggbb`.
Treat names as text. Never inject CSS or markup from a file.

[Personal palettes](apps/studio/src/workbench/themes/storage.ts) stay on this device, up to 20.
Import creates a fresh local ID, disambiguates duplicate names and leaves the current choice alone.
Previewing must leave a way to restore the previous appearance. A failed save preserves the editable draft.

## Typography

Use the [six shared type roles](packages/react/src/lib/type-scale.ts): `text-display`, `title`, `subtitle`, `body`, `caption`
and `micro`. Each sets its line height and has a `-compact` step. `text-chat` and `text-reader` are for long reading.
Never write a size as a value or a variable in a class. Use the [kit weights](packages/react/src/lib/font-weight.ts).
Keep editable fields at least 16 CSS pixels on coarse pointers with `text-field-touch` to prevent focus zoom. A multiline draft must remain
readable, editable and sendable at twice the default text size. Reflow the composer when its line height changes.

[Bundle fonts locally](packages/react/src/fonts.css). Use Inter for Latin and Pretendard Variable for Hangul.
JetBrains Mono and the Geist Mono box-drawing subset share an advance width so terminal tables and trees stay aligned.
Keep ligatures off where exact code characters matter.

## Layout, spacing and shape

- Use the 4px spacing scale. Leave 4–8px within a control group, 12–16px within a component and 24px between sections.
  The page owns outer padding.
- Name radii by step. The [shape map](packages/react/src/lib/shape.ts) gives one per kind of control.
  Use `rounded-xs` (2px) for links and slivers, `rounded-sm` (4px) for key caps, counters and check boxes,
  `rounded-lg` (8px) for controls, rows and badges, `rounded-xl` (12px) for cards, panels and popups,
  and `rounded-full` for dots, avatars and composer chips.
- Take elevation from `shadow-surface-1` to `shadow-surface-8`, paired with the surface of the same number.
- Respect system colors. Keep input boundaries, selected states and focus visible in forced colors.
  They drop shadows, so mark a selection with a border or an outline.
  Input hints must leave the draft and controls unobstructed.

## Components

| Need | Use |
| --- | --- |
| An action | [Button](packages/react/src/components/ui/button.tsx): one `primary` in a decision, then `secondary`, `tertiary` and `ghost`. `tone` marks a destructive or warning action. `loading` keeps the button's size. |
| A state | [StatusBadge](packages/react/src/components/StatusBadge.tsx) or [PresenceBadge](packages/react/src/components/PresenceBadge.tsx), never a hand-colored Badge |
| A key | [Kbd](packages/react/src/components/ui/kbd.tsx): `plain` beside an action, `cap` in a hint line, `tone="inverse"` on a tooltip |
| Waiting | [Spinner](packages/react/src/components/ui/spinner.tsx) for a short wait beside text, [Skeleton](packages/react/src/components/ui/skeleton.tsx) for content whose shape is known |
| An empty list or view | [EmptyView](packages/react/src/components/EmptyView.tsx) with at most one next step |
| Items placed by content | [CompositionGrid](packages/react/src/components/CompositionGrid.tsx) takes columns, cells and how much width each item needs. It shows the full grid only where every item stays readable, pairs small neighbors below that and stacks them in reading order in a narrow column. |
| A value before and after | [ValueChange](packages/react/src/components/ValueChange.tsx), with `claimed` when nothing recorded backs the values |
| A row that is one button or link | [`rowClass`](packages/react/src/components/interactive.ts) for pointer, press and focus; the caller adds layout and radius |
| A link in text or beside a value | [`linkClass`](packages/react/src/components/interactive.ts): underlined, in the color of its text. A record's own title underlines on hover instead. |
| Keyboard focus | The base rule draws one 2px ring just inside the control's edge, so no scroller or clipped container can cut it. Use [`focusRing`](packages/react/src/lib/focus.ts) to beat an outline utility, `has-focus-visible:focus-ring` on a box around its field and [`FluidFocusRing`](packages/react/src/components/ui/fluid-focus-ring.tsx) for a list that shares one ring. Use `focusRingOutside` only where nothing inside has room, such as bare text, a switch or a color swatch, and keep 4px clear around it. A filled surface leaves a gap to the ring. Never draw a ring by hand. |

## Terminology and hints

Use Corral in both languages. Keep the horse imagery in branding. Use familiar screen names in instructions and guides.
A Conversation (대화) holds requests (요청) and runs (실행). A Run can contain several Executions (실행 단위).
A Worktree (워크트리) is separate from the project source folder and does not isolate file access.
Use Harness (하네스), Advisor (어드바이저) and Brief (브리프) consistently. Write “worktree” in English sentences.
In Korean, use Corral이, Corral은, Corral을 and Corral로. Preserve technical identifiers, tool descriptions and user text.

Keep the same `Terms` keys in [English](packages/react/src/messages/en.json) and [Korean](packages/react/src/messages/ko.json).
Use the [shared hint](packages/react/src/components/TermHint.tsx) once per term in a pane, at its title or control.
A title hint stays on the first line. A control keeps its accessible name and adds the meaning as its description.
Keep the description available to screen readers even while closed. Escape dismisses the hint without issuing a command.

## Motion and accessibility

Keep the kit's motion tiers: `duration-(--duration-fast)`, `-moderate` and `-slow` with `ease-(--ease-out-soft)`,
and the matching [springs](packages/react/src/lib/springs.ts). Loops use the classes in
[effects.css](packages/react/src/effects.css), such as `pulse-soft`. Prefer transform or opacity for loops.
A dashed curve needs to follow its path, so `flow-dash` advances 20 steps per second.
Reduced motion leaves each loop in a complete, readable resting state.
The [provider](packages/react/src/lib/ui-provider.tsx) follows system reduced motion.
Read the setting with the kit's [hook](packages/react/src/hooks/use-reduced-motion.ts), which also follows a change on an open screen.
Switches and sliders track the pointer during drag and settle immediately with reduced motion.
Preserve keyboard alternatives, IME composition and recovery paths. Recheck focus, contrast and reflow in the actual UI,
including dark and forced colors. Use observable interactions for regression tests.
