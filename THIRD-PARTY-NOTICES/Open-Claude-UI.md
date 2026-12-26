# Open Claude UI

Adapted interface patterns from [Caho1/open-claude-ui](https://github.com/Caho1/open-claude-ui) at commit `4045ce76afdcb7dccef1b7e6417b04c4c6046e9c`.

The upstream project is a third-party reimplementation. It is not Claude's official source, and its README is not an independent safety or quality finding. The MIT license below is the license of that repository. It is not a warranty over Corral's product, brand, or review process.

## MIT license

Copyright (c) 2026 Caho1

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## What was adapted

The upstream examples are under `code-examples/`. Studio paths below are relative to `apps/studio/src/workbench/`.

| Upstream file | Adaptation | Current implementation |
| --- | --- | --- |
| `ModelSwitcherWithTokenGauge.tsx` | Adapted the circular gauge, segmented bar and summary/detail split. | `ContextGauge`, `SegmentBar` and `ContextDetail` in `widgets/ChatWidgets.tsx`, with `OverviewPopover` in `widgets/OverviewWidgets.tsx`. |
| `ThinkingAccordion.tsx` | Used the short activity header and disclosure as a pattern. | `session/ComposerActivity.tsx` controls the disclosure for the current run. |
| `StatusIndicators.tsx` | The original adaptation used the staggered rhythm of `QuietDotsWave`. | The shared `packages/react/src/components/ActivityBar.tsx` crossfades changing text and swaps it immediately with reduced motion. |
| `ChatComposerChin.tsx` | Used a shallow companion to the input as a pattern. | `session/ComposerActivity.tsx` places `ComposerPlan` above the input. |
| `ContainerResponsiveBar.tsx` | Used container-width adaptation as a pattern. | `widgets/OverviewWidgets.tsx` gives access to the details through `.session-widget-access`. |
| `useClaudeScrollPinning.ts` | Used as a pattern only. | `ChatView.tsx` owns the row ID and offset and follows the end while opted in. |

`apps/studio/e2e/server/chat-widgets.spec.ts` covers live plans, manual collapse,
context details and focus on resize. `apps/studio/e2e/chat-surface.spec.ts` covers
narrow summary access and where the conversation displays the final answer.

## Removed or changed

- Fixed Claude model lists, a 200k window, sample token values, and summing input, output, and cache tokens are not used. The gauge is display-only and does not replace Corral's model control.
- The activity bar remembers which run the user expanded. Changing runs clears that choice. The closed bar can show the current step and counts while keeping the full list out of the keyboard and accessibility tree.
- Header controls are buttons with `aria-expanded`, not clickable divs.
- Sample retry, local queue storage, and the upstream send shortcut are not included.
- Upstream CSS variables, Claude branding, and the upstream Tailwind setup are not loaded. Motion uses Corral's existing reduced-motion rule.
- The adaptation added no font, audio, Electron code or package.
