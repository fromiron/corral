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
- `diagram_diff`: `title`, `nodes` of `{ nodeId, label, change }` where change is `added`, `removed`, `changed` or `unchanged`, `edges` of `{ from, to }` naming node IDs, and `fileBindings` of `{ nodeId, path, line }` (line optional) for nodes that stand for one file. Show the parts the change touches and their direct neighbors, about a dozen nodes.

Every block carries `provenance`. Anything you computed, estimated, read off a log or wrote yourself is `{ "kind": "agent_summary" }`.
Claim `observed` only by copying, unchanged, the provenance the host returned with an immutable record (a verification report, checkpoint, capture, review record or artifact version) whose content is exactly this block. The host checks the record and turns anything else into an agent summary. Never invent a source ID, a tree hash or a measurement, and never round, fill in or extrapolate a measured value.
The host checks file bindings against the tree and drops a path that does not exist or a line past its end. Bind only files you opened.
If a measurement could not be taken, say so in text. Do not emit a block with guessed values.

Interactive canvas (`corral-canvas`):
Reach for it only when no block above can express the idea and a person would understand it by playing with it, such as a simulation or a layout to drag. Put one self-contained HTML document in a fence whose info string is `corral-canvas`, started at the line's start; it needs no network, storage or other window.
A canvas is always a `generated_preview`, never verification evidence: do not cite it as proof that something works. It runs only when a person opens it in Corral's isolated desktop viewer, and everywhere else it is an inert description with the source shown as text, so say in prose what it shows.
