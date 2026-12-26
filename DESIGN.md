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

Use [kit tokens](packages/react/src/tokens.css) and [Corral's semantic roles](packages/react/src/theme.css).
Keep raw palette values in the theme module. Use `muted` for quiet backgrounds, `muted-foreground` for secondary text,
`emphasis` for a live or selected state and `focus-ring` for keyboard focus. A status needs a text or icon cue alongside color.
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

Use the [six shared type roles](packages/react/src/lib/type-scale.ts). Scale text and line height together.
Keep editable fields at least 16 CSS pixels on coarse pointers to prevent focus zoom. A multiline draft must remain
readable, editable and sendable at twice the default text size. Reflow the composer when its line height changes.

[Bundle fonts locally](packages/react/src/fonts.css). Use Inter for Latin and Pretendard Variable for Hangul.
JetBrains Mono and the Geist Mono box-drawing subset share an advance width so terminal tables and trees stay aligned.
Keep ligatures off where exact code characters matter.

## Layout, spacing and shape

- Use the 4px spacing scale. Leave 4–8px within a control group, 12–16px within a component and 24px between sections.
  The page owns outer padding.
- Use the default Tailwind steps. Small badges use `rounded-sm` (4px), controls and rows use `rounded-lg` (8px),
  and grouped panels and popup containers use `rounded-xl` (12px). Preserve the kit's native control shapes.
- Respect system colors. Keep input boundaries, selected states and focus visible in forced colors.
  Input hints must leave the draft and controls unobstructed.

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

Keep the kit's motion tiers. The [provider](packages/react/src/lib/ui-provider.tsx) follows system reduced motion.
Switches and sliders track the pointer during drag and settle immediately with reduced motion.
Preserve keyboard alternatives, IME composition and recovery paths. Recheck focus, contrast and reflow in the actual UI,
including dark and forced colors. Use observable interactions for regression tests.
