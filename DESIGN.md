---
name: Corral Neutral
colors:
  primary: "#171717"
  secondary: "rgb(0 0 0 / 8%)"
  muted-foreground: "#666666"
  surface: "#FAFAFA"
  on-surface: "#171717"
  error: "#B91C1C"
  focus: "#2563EB"
themes:
  dark:
    primary: "#F5F5F5"
    secondary: "rgb(255 255 255 / 25%)"
    muted-foreground: "#B8B8B8"
    surface: "#171717"
    on-surface: "#F5F5F5"
    error: "#FCA5A5"
    focus: "#6B97FF"
typography:
  body-md:
    fontFamily: "Inter, Pretendard Variable, system-ui, sans-serif"
    fontSize: 13px
    lineHeight: 20px
    fontWeight: 400
  body-compact:
    fontFamily: "Inter, Pretendard Variable, system-ui, sans-serif"
    fontSize: 12px
    lineHeight: 18px
    fontWeight: 400
rounded:
  sm: 4px
  lg: 8px
  xl: 12px
---

# Design System

## Overview

Corral is a dense workspace for conversations, agent teams and development tasks. Use the supplied design kit's neutral surfaces, restrained controls and composable components to make the work prominent. Navigation follows the kit's screen shell (a persistent workspace navigation rail and a collapsible project sidebar with a workspace header, search, New conversation and labeled project groups) and its page frame (a one-line path bar, then title, toolbar and content). Preserve the D&D canvas, Reins controls, settings, editor and recovery paths.

The purpose of adopting the kit is to improve the design. Preserve functionality, user data and accessibility, not the old appearance. Let the kit's composition, spacing, typography and surfaces replace inconsistent local styling.

## Kit-first Composition

Use this order for every interface change:

1. Use an existing component from `@corral/react/components` directly.
2. Compose existing components.
3. Add implementation only when neither can express the actual product requirement. Record the missing capability and keep the addition within that boundary.

`packages/react/src/components` owns reusable UI: the kit's primitives under `ui/`, `agent/`, `blocks/` and `sidebar-app/`, and Corral's components that compose them with Corral data and commands. Do not copy old appearance classes onto kit controls to recreate the former design. One name is one component: when Corral needs more than a kit component offers (an event, a ref, a label, controlled state, a tone), that component takes it as a prop, and no second component of the same name or wrapper with its own look is added.

This document is the current design contract. The front matter describes the default light palette and its dark counterpart; runtime CSS is authoritative for rendering.

## Source and Ownership

- [Copied kit tokens](packages/react/src/tokens.css): the original palette, eight surface/shadow levels and six type roles.
- [Corral theme](packages/react/src/theme.css): semantic aliases, control geometry, contrast adjustments, focus, reduced motion and platform integration.
- [Shared components](packages/react/src/components/index.ts): the canonical public API, exported as `@corral/react/components`. Compose these before adding local markup or styles.
- [Source provenance](packages/react/src/components/README.md): where each copied file came from, Corral's additions and source fingerprints.

The design kit is copied into this repository. Building Corral does not read another project's folder. UI uses the canonical roles below. The color aliases the workbench once kept for older consumers (`surface`, `raised`, `line`, `text`, `on-accent`) are gone, and the Corral theme declares no token that nothing reads.

## Colors

| Role | Light | Dark | Use |
|---|---|---|---|
| `background` / `surface-1` | #FAFAFA | #171717 | Workspace floor |
| `surface-2` | #FCFCFC | #1E1E1E | The workspace content beside the sidebar (kit inset), and grouped settings |
| `card` / `surface-3` | #FFFFFF | #252525 | Focused field surface; popup level above a page-level context |
| `surface-4` | #FFFFFF | #2C2C2C | Explicit raised work surfaces |
| `surface-5` | #FFFFFF | #333333 | Dialog level above a page-level context |
| `foreground` / `primary` | #171717 | #F5F5F5 | Main text and primary button fill |
| `tint` | Black at 8% | White at 25% | Secondary button fill over the current surface |
| `muted-foreground` | #666666 | #B8B8B8 | Secondary text and metadata |
| `muted` | #F4F4F5 | #121212 | Quiet backgrounds, never text. A little darker than the floor in both bases, so a tab track or a code block shows on every surface step (the kit's dark value is its surface 2, where Corral's content rests) |
| `accent` | #E5E5E5 | #525252 | Neutral interactive emphasis, never a brand color |
| `selected` | #D4D4D4 | #525252 | Selected item background |
| `destructive` | #B91C1C | #FCA5A5 | Error text, icons and destructive actions |
| `success` | #166534 | #86EFAC | Successful state with a text or icon cue |
| `warning` | #92400E | #FCD34D | Warning state with an explanation |
| `info` | #1D4ED8 | #93C5FD | Informational state |
| `focus-ring` | #2563EB | #6B97FF | Keyboard focus |
| `emphasis` | #2F5FC4 | #6B97FF | The kit's one accent: live, selected, in-progress and switch-on states |

`border` mixes 12% foreground into transparency. `hover`, `active`, `tint` and `tint-hover` are surface-relative overlays from the kit. Dialogs and drawers dim what is behind them with the kit's black scrim (`bg-black/40 dark:bg-black/80`): 40% in light mode and 80% in dark mode. Never use the dark theme's white interactive overlay as a page mask. Do not substitute the muted background token for secondary text. Primary actions use foreground on background; focus blue is not a second CTA style, and `emphasis` marks state rather than actions. Status hues stay for outcomes and notices.

Light secondary text is #666666 to retain at least 4.5:1 contrast on the observed quiet and hovered surfaces (#F4F4F5 and #E8E8E8). The light status and focus values are deliberate Corral adjustments: the source kit's lighter status colors are unsuitable for small text on light surfaces. Dark secondary text is #B8B8B8 so it remains readable on the kit's elevated popup surfaces, including surface 8 (4.61:1 on #484848). Keep `destructive-contrast` for text on a filled error surface and `warning-contrast` for text on a filled warning surface. Ordinary text targets at least 4.5:1 contrast; large text and essential control indicators target at least 3:1. Validate actual foreground/background pairs, including selected and highlighted states; the base palette ratio is not a full-screen contrast result.

The light emphasis value is also a Corral contrast adjustment, so small live-status text remains readable on the workspace floor. The copied kit palette stays intact.

Appearance is one choice: system, light and dark use the palette above; a built-in or personal theme replaces the color token values at the document root and nothing else (no layout, geometry, type or motion). A theme carries a base (`light` or `dark`), nine UI colors, eight syntax colors and sixteen terminal colors; every other color token is computed from them by one function, so components keep using tokens and never read a theme. That function also lays the kit's overlays for a pointed-at and a chosen row (`hover`, `active`): at the kit's strength, and thinner in a dark theme whose text would fall under 4.5:1 on such a row (text on any surface step, secondary text on the floor, a panel and a card), never past where a pointed-at row stops standing apart. A light theme keeps the kit's strength, which is already that limit. Theme values live in the theme module only; the no-hex rule for components is unchanged. `light-dark()` resolves the default palette; explicit `.light` and `.dark` scopes also select the matching overlay/shadow recipes, and a named theme sets the scope of its base. Monaco and xterm receive resolved sRGB colors through the shared theme-color helper because they parse their own colors; under a named theme they also receive its syntax rules and terminal colors. Built-in themes keep their source palette for syntax and terminal colors and may adjust UI colors to the contrast rules above; the list, sources, licenses and adjustments are in [THIRD-PARTY-NOTICES/themes.md](THIRD-PARTY-NOTICES/themes.md). A personal theme's contrast is the person's choice: the editor shows the ratio and marks values under 4.5:1 without blocking. Behavior is specified in [features/themes.md](docs/specs/features/themes.md).

## Typography

Use the kit's six semantic roles. Font family is `Inter, "Pretendard Variable", system-ui, sans-serif`. The kit ships no font files, so the studio bundles the Inter variable font for Latin and the Pretendard Variable font for Hangul only (by `unicode-range`), and serves both from its own origin; the system font is the fallback while they load. Do not add a remote font request.

Code, paths, diffs, the code editor and the terminal use `"JetBrains Mono", "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace` (`font-mono`). The kit names no monospace font, and the system one differs from machine to machine, so the studio bundles the JetBrains Mono variable font the same way as Inter: by `unicode-range`, from its own origin. Its bundled subsets hold no box-drawing or block characters, so those come from the Geist Mono subset that holds them, bundled the same way: both faces advance 0.6em, so a directory tree or a box-drawn table keeps its columns on every machine. Geist Mono draws nothing else. Characters neither face holds, such as arrows, check marks and Hangul, fall through to the system families after them. The coding ligatures are off everywhere: `!=` and `->` stay the characters that were written. The code editor, the terminal and the diff viewer read the family and the ligature setting from the same token. The code editor and the terminal open after every face of the two bundled families has loaded, so they measure their columns with those faces and not with a fallback.

| Role | Size / line height | Typical use |
|---|---|---|
| `display` | 28 / 34px | Occasional page introductions |
| `title` | 16 / 22px | Page and section titles |
| `subtitle` | 14 / 20px | Card headings and prominent labels |
| `body` | 13 / 20px | Controls and ordinary UI text |
| `caption` | 12 / 16px | Secondary labels and metadata |
| `micro` | 11 / 14px | Sparse status annotations |

A run's result document, opened to read, sets its body at 15 / 28px (`text-reader`) for reading at length. Compact controls use the kit's 12 / 18px body scale. Headings use medium or semibold weight; body text uses regular weight. Do not uppercase every section label. Conversation answers use 14 / 22px (`text-chat`) in the foreground color, so the answer is the most prominent thing in a turn. These two reading roles are Corral's own beside the kit's six; running text takes one of them, never a heading step's size or leading. Preserve Korean and English labels without clipping or forced single-line paragraphs. Because Inter and Pretendard Variable are bundled, the kit's `font-variation-settings` weights render on every machine, in Korean as well as Latin. Korean interface text uses one register: statements end in the 합니다 form ("저장했습니다", "세션이 없습니다"), and instructions use the 하세요 form ("모델을 연결하세요"). The 해요 form ("없어요", "열려요") is not used. Numbers are written in full with grouping (2,400, not 2.4천).

Editable fields use the 16px `--fs-field-touch` size on coarse pointers to prevent iOS focus zoom, preserving their existing line height.

## Layout, Spacing and Shape

Use one workspace grammar: sidebar, path bar, task content and contextual panels. On every desktop, the compact icon-only rail starts with the Corral symbol linking to All projects. Leave a gap before Chats, Needs you, Issues, Pull requests and Library, with Usage and Settings at the foot. Give each destination an accessible name and show it in a kit Tooltip on keyboard focus and pointer hover. Keep the rail when hiding the project list. In the mobile drawer, show each icon with its label above the project list. Use a single selected fill and a count only for things that need a decision. Pages do not add a competing side navigation. List pages (Needs you, Library, a project's workspace) compose the kit page frame: the path bar, which is the only place the page is named, a toolbar row of kit Tabs or filters, then content at the wide or narrow measure. Outside the sidebar a name, a state or a count shows once per screen: a tab is not repeated as a heading inside it, a chosen row is not repeated as the first line of its detail, and no sentence restates the control beside it. Intro lines under headings, helper text that rewords a label and headings over a single control are not used; text a person needs before an irreversible or permission-granting action, errors with a cause and a next step, and the simulated and sample-data marks stay. An empty conversation follows the kit home composition: a centered title above the composer and its start suggestions. Settings remain an overlay on the current work, including over Library. A chosen row in a list or table (Needs you, Library, settings lists) uses one treatment: the fill of the sidebar's active row with the row's own radius, distinct from hover and from keyboard focus in both themes. Button fills (`secondary`) are not used for rows. The contract lives in [workbench.md](docs/specs/workbench.md#전역-셸과-화면-틀).

On desktop (`>= 1024px`), recent and pinned conversations live inside the single top path bar rather than a second strip below it. They navigate between addresses using kit ghost Buttons rendered as links with one current page. On every screen, show pinned conversations and the single last visit, once each, with a visible pin toggle next to the link and a close button only on the unpinned last visit. On a conversation screen, tabs always sit inside subtle neutral pill tracks (`rounded-full` with an elevated active pill) grouped by project and led by the project switcher on the active group (with matching collapsible project headers on inactive groups). The active tab carries the current title, every tab keeps identical icon, width-cap and weight-reserved geometry, and the project's conversation switcher sits in a fixed trailing pill inside the tab strip so switching active tabs or projects never shifts layout. On non-conversation screens, show the page path before a vertical hairline and the inline tab strip, grouping by project only when several projects are open. Narrow screens (`< 1024px`) place the path and tab strip on separate rows. Scroll the strip inside the available width and keep the open-conversations menu button visible whenever tabs overflow or a project group is collapsed.

A session keeps the conversation on screen and opens one panel beside it: the kit's `SidePanelFrame` with a `TabsClosable` strip. Tabs open and close one by one (Files, a document per file, a team graph per team, a terminal, Changes, a run, Results, Tasks, a browser tab per page); "+" after the last tab lists what can be opened, and a panel with no tab shows that list as its body under one title line. Under the conversation and the panel, inside the same frame, the bottom dock carries terminal tabs and the debugger in a second strip; a drawer covers it and maximizing does not. A terminal tab is the terminal alone, with no head row: its state is the tab's mark and its actions sit in a ⋯ menu in the screen's corner. A terminal tab moves between the two strips by drag or by that menu. The conversation holds messages and the composer; the Files tab is the folder tree, each file opens as its own document tab in the one strip, the Changes tab owns Git and review, and a run tab reuses the Run screen. A browser tab's page is a native view that the app's own DOM cannot cover, so while app UI would overlap it or the layout moves, the view gives way to a still image of itself ([browser tab](docs/specs/features/browser-tab.md)). Never place file editing under the conversation, and never repeat a tab's name as a heading inside it. Closing the panel or the dock, or choosing another tab, preserves drafts, documents and processes; closing a terminal's tab ends that terminal, asking first while a command may be running, and closing an unsaved document's tab asks first. Page-level display preferences, such as conversation density, belong in the page menu rather than above the content. The contract lives in [session panel](docs/specs/features/session-panel.md).

Execution history follows the AgentRun separation of roles: the central workspace owns the work flow (default), graph, timeline, events and readable results; the detail area owns one selected execution/node, a pending decision or explicitly opened run information. Do not stack results, a global plan and execution details in the detail area. Keep view switches beside the run header, preserve hidden views' state, and open Reins explicitly in the central workspace without retargeting a draft on inspection. The interaction contract lives in [execution monitoring](docs/specs/features/execution-monitor.md).

Use Tailwind's existing 4px spacing unit: 4–8px for related controls, 12–16px within components, and 24px between sections. Let the page own outer padding; avoid stacking page padding with another full-size wrapper. Preserve the established 640px settings and 1024px sidebar boundaries, task-specific workbench container queries, and the chat measure: a 744px conversation column including its gutters (its text 696px) over a composer as wide as the chat content (46rem, 736px), so the composer's tool row holds on one line. An empty conversation is the kit home, whose composer is 672px. Narrow layouts must keep primary actions and recovery controls reachable.

Radii are Tailwind's default scale, one value per name, and the theme does not redefine it. Corral draws three of its steps, which the front matter lists: `rounded-sm` 4px, `rounded-lg` 8px and `rounded-xl` 12px; `rounded-md` (6px), `rounded-2xl` (16px) and the deprecated bare `rounded` are not used, and `rounded-3xl` (24px) belongs to the kit's `pill` shape, which Corral does not use. Controls use an 8px radius (`rounded-lg`); panels and popup containers use 12px (`rounded-xl`). A group fill (`fill-group`) is a panel and brings its own 12px; a code block or a row drawn on one takes the 8px item radius (`rounded-lg`), and a group fill takes no other radius class. The work beside the sidebar is the kit's `SidebarInset` surface and takes that recipe's corner for the `rounded` shape: 12px (`rounded-xl`), with the sidebar open or collapsed. In a narrow window, where the sidebar is a drawer, the work fills the window with square corners. A menu item inset 4px inside a 12px popup uses 8px corners. Independent inputs inside a card keep their own 8px radius; do not treat them as concentric surfaces. Compact badges and keycaps may use 4px. Avatars, status dots and explicitly pill-shaped chips remain circular exceptions.

The source kit keeps all eight elevation levels. Menus rise two levels and dialogs four levels above their context, capped at level 8; nested menus can therefore use levels 6–8. Use the source component's surface and shadow recipes rather than assigning another fixed background at the call site. Do not add decorative gradients, glows or independent shadow recipes. Media overlays may retain their dark scrim so controls remain readable over arbitrary images.

## Components

| Component | Contract |
|---|---|
| `Button` | Compose the kit's press surface and label. Use `primary`, `secondary`, `tertiary` or `ghost`. Default controls are 36px; compact controls are 28px. A control with no size of its own takes the step of the surrounding size scope, which is the person's interface density; pass a fixed compact size only where the kit puts a small control inside a larger layout for that role (path bar and run header actions, a side panel's head, the approval card, composer slots and chips, canvas zoom controls, a badge in a row, an icon button in a field). `apps/studio/src/density.test.ts` lists each such place; an `icon` button in a compact scope draws at `icon-compact`. A destructive or warning action keeps its variant and adds `tone="destructive"` or `tone="warning"`; a `primary` button fills with that tone's color, and other variants take it as their text color. Icon buttons keep accessible names. |
| `Input`, `Textarea`, `Select` | Use the shared field wrappers with persistent labels, error association and visible focus. Keep native editing and existing controlled-selection behavior. |
| `InputMessage` | Own the conversation composer's surface, spacing and action row. Corral supplies its controlled input, attachments and command actions through slots; the input and queue contracts remain in [workbench.md](docs/specs/workbench.md). Keep one composer and group added context separately from the visible next-request settings. |
| `ModelPicker` | Keep the source model chip, model rows, short settings row, conditional horizontal effort tabs and footer text. Bind actual policies through the typed reasoning choices; do not replace the settings layout with arbitrary content. The host owns persistence and unavailable selections. Display simulation truthfully and omit unsupported controls or ratings; see [models-and-resources.md](docs/specs/models-and-resources.md). |
| `ModelPicker` search and groups, `ModelSelect` | Every place that chooses a model uses the same list: a search field that takes focus on open, named profiles first, then one group per connected provider. Only rows near the view are drawn, and the current choice is in view on open. `ModelSelect` is the field form of it for forms (team roles, meeting participants, run overrides). The value is always a profile id; an unavailable current value stays shown as unavailable and is never replaced. [Model connections](docs/specs/features/model-connections.md). |
| `Connections` | The kit's server-connection rows for model providers: a row is a mark, a name and one line (how it is connected and how many models, or the one thing wrong) with at most one inline action. Opening a row shows what the connection gives (its models with capability marks) and its own actions. Adding is one dialog whose faces follow each other: find, connect, what was found. A face names its provider once, in its title. No captions under fields; a failure stays on the face it happened on and says the category and the next step. |
| `AgentSteering`, `ToolCallGroup` | Compose observed work, tool activity and execution-targeted instructions around the same input. Corral owns the instruction lifecycle and whole-Run actions; the kit's optional immediate-interrupt actions are not exposed. [Reins](docs/specs/features/reins.md) owns the delivery contract. |
| `AgentGraphNode` | Use the supplied AgentGraph node appearance for the execution relationship graph. Compose its trigger with the kit `Popover` for quick information, and open the right inspector explicitly for details. Corral owns observed roles and relationships, stable positioning and pan/zoom. Its graph must not reuse editor nodes, definition edges or saved authoring coordinates. The [execution monitor](docs/specs/features/execution-monitor.md) owns evidence and selection. |
| `AgentHandoff`, `DecisionTree` | Show observed artifact relationships and recorded workflow decisions. A relationship selects its details; it never dispatches a decision. Keep recommendation, recorded choice and inspected item distinct. [Execution monitor](docs/specs/features/execution-monitor.md) owns the data and navigation contracts. |
| `Banner` | Status messages in the flow of the page: attention needed, blocked requests, models not ready, a decision waiting on a narrow run, and cautions. Compose `BannerTitle` and `BannerActions` with kit Buttons; a router link renders through Button's `render`. A banner whose message another live region already announces uses `role="note"`. Banners mount with their condition, without the kit's appear animation, so their text never empties while collapsing. |
| Overview widgets | Open from the composer’s Overview button at every width. Do not keep a second summary column beside the conversation or repeat its full plan. The content and scope contract lives in [chat widgets](docs/specs/chat-widgets-contract.md). |
| `ThinkingSteps` | Compose the source header, steps, details and source slots around observed model requests, tools and agent activity. Use the existing `ExecutionToolGroup` inside tool details. Animate only actual active work, and keep the answer stream separate from request status. The [process contract](docs/specs/chat-widgets-contract.md) owns event mapping and lazy details. |
| `Switch`, `Checkbox` | `Switch` for a setting or option that applies directly. `Checkbox` composes one `CheckboxItem` in its own `CheckboxGroup` for a selection or confirmation; a flat list of choices composes `CheckboxGroup` directly. Both take a plain-text label, so put descriptions beside them. A checkbox row alone owns focus and semantics; its visible inner primitive and generated input stay inert. Native checkboxes are not used; schema question choices remain the documented exception. |
| `RadioGroup`, `RadioItem` | Each option has one visible focus owner and one announced radio state. Value-mode native plumbing stays fully hidden, including any generated inputs; it cannot create nested focus targets. Arrow keys select the next row, and Tab leaves the group. |
| `Card` | Compose Header, Title, Description, Content, Action and Footer slots only when the content needs them. Cards are transparent by default; a surface or boundary must express grouping or selection. |
| `Sidebar` | Keep the source Provider/shell, Header, Content, Footer, labeled Groups, Menu/MenuSub hierarchy and resize Rail. Corral controls its persisted width and open state through a small provider bridge; source persistence and shortcuts remain disabled. Preserve routes, virtualized sessions, search, context actions and the existing mobile dialog; see [workbench.md](docs/specs/workbench.md). |
| `CorralSymbol`, `CorralWordmark` | The logo is the horse-head symbol and the wordmark "corral", drawn as vectors in the text color so they follow the appearance. On desktop, place the symbol at the top of the rail and the 14px-high wordmark at the start of the project sidebar header. In the mobile drawer, keep the 20px symbol and the wordmark together in the header. Keep the name as text for screen readers. Do not set the wordmark in a font, recolor either mark, or put the symbol under 20px inside the app. The favicon (`apps/studio/public/favicon.svg`), the desktop icon (`apps/desktop/build/icon.svg`, exported to `icon.png`) and the desktop startup page use the same symbol paths. |
| `PreviewCardGroup`, `PreviewCard` | One choice among pictures: a radio group whose cards are a picture with its name under it. The chosen card alone carries the ring and the check, and the ring travels between cards with the kit spring (at once under reduced motion). One tab stop; arrow keys, Home and End move and choose. Use it where a choice is visual and a name alone would not show it. [Themes](docs/specs/features/themes.md) owns the appearance gallery. |
| `TeamShape` | A template card's picture of its team, drawn from the definition by `teamShape`, never by hand. Roles are 24px outlined boxes with the control radius, joined left to right by a small arrow. Roles that run at once stack between two rails. A stretch that repeats sits on a muted surface with a hairline ring and the container radius, its round limit beside the repeat mark. A called role hangs under its caller on a dashed stem, in a dashed outline. The boxes are not controls: no hover and no pointer, and they are neither Badges nor Buttons. Steps wrap as whole units, and each list keeps a name for a screen reader. |
| `ColorPicker`, `ColorPickerPopover` | Edit one opaque `#rrggbb` color with the kit's area, hue slider, hex field, eyedropper where the browser has one, and the host's named swatches. Open it from a color tile through `trigger`, name the popup, and pass localized labels. Hex is the only format; there is no alpha. A typed whole `#rrggbb` applies at once; anything else is marked in the field and never applied. Host content under the swatches (a contrast line) must read on the draft. Do not use a native color input. [Themes](docs/specs/features/themes.md) owns the editor's use. |
| Workspace header, page frame | `WorkspaceHeader` heads the sidebar with Corral, the connection state and a menu for all projects and a new project. `PathBar`, `Page`, `SectionLabel` and `EmptyState` come from the kit's screen chrome without its sample data. A path item that switches project or session stays a menu. An empty view's first action goes in `EmptyState`'s `action` slot, inside the box; its other actions stand where they do when the view has items. |
| `AgentStatusPill` | Kept from the kit; Corral does not place run controls in the path bar. A session's pause, resume and stop stand in the composer's activity bar, or in the selected run tab's head while the conversation cannot be operated ([session panel](docs/specs/features/session-panel.md#실행-조작이-서는-곳)). |
| `QueuedStack` | Saved queued requests above the composer with start now, edit and remove. Drag reordering is off because the stored order cannot be changed. |
| `Keycap` | One key of a shortcut, in the command palette's rows and the shortcut list. A chord is one cap per key with its plus signs left between them as text, so the row reads and is named as the chord written out. A tooltip keeps `Kbd`'s plain text on its inverted surface. |
| `AgentCheckpoints` | Displays existing checkpoints. Rewind opens the restore preview and confirmation. |
| Preview-only kit parts | `DiffReview` and `AgentFindings` are available in the design kit. `PermissionRequest` and `AskUserQuestions` are not used: their optimistic answers, Escape/Enter decisions and number-key commits conflict with the receipt-bound response contract. A command's secret value request does not use them either. |
| `DecisionInbox` | Continue-or-stop decisions only (a run limit: no progress, a count reached), in the conversation's needed-now tray and the inbox. Corral turns the optimistic answer off: a click sends the response command, the buttons wait, and the confirmation pill comes from the receipt. Approvals and questions stay in `ApprovalPanel` and `UserQuestionPrompt`; a command's secret value request is `SecretRequestCard`, never an `ApprovalPanel` card. |
| `SecretRequestCard` | One card per command that asks for secret environment values, on the `RequestCard` frame (`RequestCardHead`, body, `RequestCardFoot`), in the needed-now tray and the inbox detail. The head is the role and the request; the body is the model's reason as plain text, a monospace host block (variable names, the resolved command, shell and working path), the one-time notice, and one password `Input` per variable with a show toggle (`aria-pressed`). Values stay in the card's local state and are cleared on send, decline and unmount. Pass is primary and Decline secondary; neither Enter nor Escape decides. After the receipt the card folds to one line that tells no length. [Secret requests](docs/specs/features/secret-requests.md) owns the contract. |
| `ChatMessage` | A sent message's meta row is one line that reserves its height. Corral adds a `status` slot at the row's end, always shown, beside the kit's time and icon actions, which are revealed on hover or focus, stay revealed while a menu opened from them is open, and, with a status, give it their width until then; `metaProps` reach the row itself. The conversation's sent messages turn off the kit's position animation (the timeline holds rows in place) and keep its entrance. Status text truncates with its whole words in the title and its buttons never wrap. [Composer flow](docs/specs/features/composer-flow.md) owns what the line says. |
| Settings navigation | Use the kit's settings-dialog composition: 13rem grouped icon sidebar with its own title, scrolling section content, close action, and a narrow-screen section selector. |
| `Dialog` | Rise four surface levels above the current context, capped at level 8, with the source shadow and scrim. Preserve close controls, focus trapping/return, unsaved-change handling and narrow-screen scrolling. |
| `Menu`, `Popover`, select popup | Rise two surface levels above the current context, capped at level 8; use a 12px container and 8px inset items. Preserve keyboard navigation, selection, Escape and focus return. A disabled `MenuItem` stays reachable by the arrow keys and says why through its `description`, or through `aria-describedby` when several rows share one reason written once in the popup. |
| `ContextMenu` | The `Menu` popup opened at the pointer by a right-click, the menu key or a long press: `ContextMenuTrigger` is the target, `ContextMenuPopup` holds the same `MenuItem` rows as the target's ⋯ menu, from one definition. Rows are direct children or a fragment, never a component of their own: the popup numbers them. A text field inside the target and any place that is not a target keep the system menu. The contract lives in [context menu](docs/specs/features/context-menu.md). |
| Disclosure | Native `<details>` keeps its toggle state, find-in-page and nested folds. The shared theme gives its summary the kit Accordion trigger's look: a trailing chevron that turns when open, muted until hovered or open, control radius. A summary that draws its own marker uses `list-none`. A row that folds and also holds a control of its own beside its name (a package row in Settings) cannot be a `<summary>`: one button covers the row's head with `aria-expanded`, the control sits above it, and the kit `Collapse` holds the folded part with `hideWhenClosed`, as the kit's server list is built. Find-in-page does not reach that folded part. |
| Chip select | `Select variant="chip"` is compact and hugs its value, for choices that sit among compact buttons such as the composer row or the top bar. |
| `Badge`, status and tooltip | Use semantic status roles and concise content. Color supplements text or an accessible name. Tooltips never replace a required label. |
| `ScrollArea` | Keep existing virtualized scrolling, keyboard access, edge fades and stored positions; use the kit's scrollbar treatment. |
| Rings in a clipping container | A field's ring and the keyboard focus outline are drawn outside the control, up to 4px. A container that scrolls or clips keeps that room: it bleeds 4px and pads 4px (`-m-1 p-1`, as the dialog body does), or a row that fills the container edge to edge draws the kit's inset ring (`focusRingInset`). Scrolling containers also set a block scroll padding so a control scrolled into view keeps its outline. |

Use one primary action per decision context when there is a clear next step. Related actions use secondary or tertiary treatment; low-emphasis actions use ghost. Navigation stays a link. Destructive and media controls are explicit semantic exceptions to the four ordinary treatments.

Button takes only the kit names: the variants `primary`, `secondary`, `tertiary` and `ghost`, and the sizes `default`, `compact`, `icon` and `icon-compact`. `surface`, `raised`, `line`, `text` and `on-accent` are compatibility aliases for background, card, border, foreground and primary-foreground. Use `muted-foreground` for former muted text and `primary` for former green emphasis.

A Button's native root owns pointer and touch activation. Its decorative surface and label wrappers do not become separate pointer targets; the label center and the control's padding activate the same action. This applies to composed triggers and link roots as well as ordinary buttons, while preserving disabled, keyboard and focus behavior.

Corral uses Base UI 1.9.0 and Motion 14.1.0, pinned from the kit's declared ranges, with Lucide icons and the kit's shape, size, surface and hover helpers. `DesignKitProvider` applies user-preferred reduced motion at the app and Storybook roots. Next.js routing, PDF support and alternate icon libraries are not imported. Adopt an additional kit component when a real screen needs it, checking its dependencies and interactions first.

A segmented `Tabs` strip whose place may be narrower than its tabs (a run's views, a project's tabs, the library's views) takes `tabStripList` on its `TabsList` and `tabStripItem` on each `TabItem`, inside an `@container`. The strip tightens, then scrolls inside itself under a 16px fade that leaves the cut tab readable. The fade's width is set as an important utility: the kit declares its 48px default outside any cascade layer, where it beats a plain utility. Base UI brings the chosen tab into view on its own; the strip's scroll padding, as wide as the fade, brings it clear of the fade too. It is not swapped for a `Select`, and its labels are not shortened. Two displays of one thing (the run graph's map and list) are a pair of `compact` Buttons with `aria-pressed`, drawn once inside the thing they switch so the pressed one keeps focus; they are not another tab row above it. A split button is two Buttons of one variant in a `gap-px` row, their inner corners squared with `rounded-r-none` and `rounded-l-none`, each with `focus-visible:z-10` so its focus ring is not cut by its neighbour.

A list of Buttons that picks one (a file list, a settings list) keeps `ghost` Buttons with `aria-pressed` or `aria-current`, and the chosen one takes the shared chosen-row fill described above (the sidebar's active fill), not the `secondary` fill; segmented tabs keep the kit's own pair. Corral-specific exceptions are functional, not alternative designs: graph handles and drag geometry, revision-bound Reins/approval commands, virtualized timelines and file/search rows, listbox options inside the request input, sanitized Markdown and isolated artifact previews, the browser tab's annotation frame, outline, markers, note and style editor wherever they are drawn outside the app's DOM (they reproduce the kit's tokens, sizes and motion tiers there), and schema question choices whose native disabled fieldset, form name/value and option descriptions are not expressed by the supplied CheckboxItem API. Their surrounding controls and content still compose the kit. Input/Textarea bridges preserve native events, refs and external labels where the kit's string-value InputField API cannot substitute directly.

## Motion and Accessibility

The kit is the design language, including its motion. Use its `spring`, `tween` and `loop` tiers and CSS loops (`.shimmer-text`, `.sheen`, `.flow-dash`, `.pulse-soft`) for transitions and for live, observed work; do not hand-write durations or easings. The button press surface may contract without scaling its text. Respect `prefers-reduced-motion`: every loop has a resting state, and no task, error or selected state may depend on animation. Keep forced-color focus indicators and coarse-pointer target support. Preserve keyboard, IME, labels, form errors and the user's current working context.

Avoid unnecessary supplementary labels and explanatory text. Let the layout speak for itself. Remove text that merely repeats what the layout already communicates, while preserving necessary form labels and control names. For example, if a search field already has a "Search" button beside it, you may visually hide a redundant label, but you must preserve the field's accessible name in the code. A clean interface and screen reader support are compatible.

## Do's and Don'ts

- Do compose shared kit components and use semantic tokens for their intended roles.
- Do preserve meaningful status, selected, disabled and recovery states.
- Do keep the source snapshot and Corral adjustments visibly separate.
- Don't introduce a local palette, arbitrary control radius or another primary-button style.
- Don't duplicate descriptions that the layout already makes clear.
- Don't delete accessible names, keyboard behavior or failure-path tests for visual simplicity.
- Don't pin tests to incidental class strings, one exact shadow or repeated pixel measurements. Keep focused interaction, contrast, theme and reflow checks.

## Change and Verification

This is a copy-in migration, not an automatic subscription to the source project. Review source updates against the public component API and this document. Remove compatibility aliases only after their callers are migrated.
