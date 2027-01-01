---
name: corral-visual-blocks
description: "Chooses and fills Corral's schema-bound visual blocks (data_chart, metric_compare, diagram_diff) and keeps their provenance honest. Use when a Corral answer, report or Proof Brief would show a trend, a before-and-after measurement or a change in structure, and the host accepts visual blocks."
license: MIT
compatibility: "Designed for Corral."
---

Emit a visual block only where the host accepts one, as data that fits the schema below. Corral draws it. Never write chart code, HTML, SVG or Mermaid text. Where the host accepts no block, give the values in a sentence or a table.
Use a block only when a picture shows what text would hide: a trend, a comparison across several items, or a change in structure. A single number, a yes-or-no answer or two values belong in a sentence. One block answers one question.
In a conversation answer or a result body, put the block in a fenced code block whose info string is `corral-visual`, holding the JSON of one block or an array of blocks. Start the fence at the line's start and keep the JSON valid; anything else is shown as code. Corral draws every block written this way as an agent summary. Three blocks in a row are shown and the rest fold, so put the one that matters first.

Catalog:
- `data_chart`: `title` and `series`, each `{ name, points }` with points `{ label, value }`. Every series uses the same labels in the same order. Only five series are drawn, so put the ones that matter first. Values share one unit; name it in the title.
- `metric_compare`: `title` and `metrics`, each `{ name, unit, base, head }`. `base` is the value before the change and `head` after, both in `unit`. A side that was not measured is `null`, never 0.
- `diagram_diff` compares a flow or architecture before and after a Git change. Include it in the existing result only when it helps someone understand a nontrivial change. Skip it for a small edit or when you cannot cite changed lines.

For `diagram_diff`, choose `view` as `flow` for decisions and outcomes or `architecture` for dependencies. Write a short `title`, a plain-text `explanation` of what changed (up to 800 characters) and optional `impact` on callers (up to 400). Keep titles and labels within 120 characters.

- Give `nodes` in reading order, about a dozen and at most 20. Each has `nodeId`, `label` and `change` (`added`, `removed`, `changed` or `unchanged`). Use short IDs starting with a letter. Give a shared stage one ID and one entry. For a changed stage use `beforeLabel` for the previous behavior and `label` for the new one.
- Give `edges` (up to 40) with `from` and `to` node IDs and the same `change` choices. Use `label` for a branch condition or dependency, plus `beforeLabel` for a previous condition. If a route moves, remove the old edge and add the new one. Label a removed node or edge as it was before.
- Give `fileBindings` (up to 32), each like `{"nodeId":"dispatch","path":"src/router.ts","side":"head","line":14}`. Use actual repository-relative paths and 1-based changed lines from the exact comparison. Bind both sides when possible, using `base` for removed lines and `head` for added lines. Skip unknown locations, unchanged context, credential files and paths outside the comparison. Never reuse the current line number for a previous version without checking it.

Every block carries `provenance`. Anything you computed, estimated, read off a log or wrote yourself is `{ "kind": "agent_summary" }`.
In a Proof Brief, copy `observed` provenance only from a host measurement for a completed check. The source ID and the full block content must match the record. The host checks the target tree for staleness and treats unmatched blocks as agent summaries. Never invent a source ID, a tree hash or a measurement, and never round, fill in or extrapolate a measured value.
The Brief checks bindings against the pinned Git changes. It omits unverified links. The diagram remains an agent explanation even when every link is verified.
If a measurement could not be taken, say so in text. Do not emit a block with guessed values.

Interactive canvas (`corral-canvas`):
Reach for it only when no block above can express the idea and a person would understand it by playing with it, such as a simulation or a layout to drag. Put one self-contained HTML document in a fence whose info string is `corral-canvas`, started at the line's start; it needs no network, storage or other window.
A canvas is always a `generated_preview`, never verification evidence: do not cite it as proof that something works. It runs only when a person opens it in Corral's isolated desktop viewer, and everywhere else it is an inert description with the source shown as text, so say in prose what it shows.
