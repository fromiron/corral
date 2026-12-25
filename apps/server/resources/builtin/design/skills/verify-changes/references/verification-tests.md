# Verification tests

Use these tests as structured questions rather than aesthetic absolutes. Mark
untested conditions as `unknown`.

Read only the tests that apply to the declared scope. In targeted
verification, run the tests the change affects and record the others as
`out-of-scope`; in release verification, classify every baseline test and
execute at least one baseline check to a pass or a fail on observed or
measured evidence.

Tests 5, 7, 8, 9, 11, 22 and 24 check behavior that has to be run. A pass on any
of them needs `observed` or `measured` evidence; a prediction from source or
CSS is `inferred` and leaves the test `unknown`. Test 23 needs `measured`
evidence for a pass.

## 1. Deletion test

For every removable section, component, sentence, image, animation, and token:

1. remove or hide it in a reversible branch;
2. repeat the primary task;
3. identify any lost evidence, context, state, identity, or access cue;
4. retain it only when the loss is material.

A vague preference such as “it feels premium” is not sufficient evidence by
itself. Record the specific communication or business requirement.
For motion, consider a recognizable product motif and the feedback it
provides. Compare first and repeated use before removing it. Timing advice
alone does not call for a deletion test.

## 2. Substitution test

Temporarily replace the subject's name with an unrelated product or
organization. Flag copy, imagery, or structure that remains equally plausible.

This is a specificity heuristic, not proof of AI generation. Some conventional
language is necessary; judge whether it still conveys decision-relevant facts.

## 3. Semantic or unstyled-structure test

Inspect the document order and accessible structure without relying on visual
position, color, shape, or animation. Confirm:

- headings form a meaningful hierarchy;
- lists and tables represent actual relationships;
- controls have persistent names;
- links describe their destination or purpose in context;
- status and errors are programmatically available;
- source order remains understandable.

Disabling all CSS is a useful diagnostic, but it is not itself a standards
requirement or a complete semantic test.

## 4. Glance-hierarchy test

At a brief glance or with the page visually blurred, verify that the primary
identity, task, and next action remain distinguishable. Do not use this test to
judge text readability, semantics, or accessibility.

## 5. Primary-task test

Execute the declared primary task from entry to success. Record:

- starting state;
- required actions;
- decision points;
- errors and recovery;
- completion evidence;
- unnecessary detours.

A five-second impression test may assess initial orientation, but it cannot
prove task success.

When the project keeps a flow map for this task, record the walk as a run with
`map-flows` and cite the run id as the evidence. A route that exists in the
map without a recorded run leaves this test `unknown`.

## 6. Growth test

Model a realistic larger state, such as ten times more posts, projects,
products, filters, error cases, or navigation items. Confirm the existing
schema and dominant layout grammar still work, or document a deliberate
boundary.

## 7. Reflow test

At the project's target accessibility baseline, verify that content and
functionality reflow without loss or unintended two-dimensional scrolling,
except where two-dimensional presentation is essential. Record viewport, zoom,
text-size, browser, and exceptions.

## 8. Keyboard and focus test

Use the keyboard to operate every interactive path in scope. Confirm:

- all required controls are reachable and operable;
- focus order follows the task;
- focus remains visible and is not obscured;
- no keyboard trap exists;
- overlays return focus appropriately;
- hover-only content has an equivalent path.

## 9. Reduced-motion test

Enable the platform's reduced-motion preference and exercise every retained
motion pattern. Check that travel, zoom or parallax is reduced or disabled
where needed. An instant state or a gentle opacity change can preserve
feedback. Confirm content, focus and the next input still work without a
completion event. Evidence of normal playback cannot pass this test.

## 10. Provenance test

Trace every material customer name, quote, metric, award, result, price,
capability, case study, screenshot, and image to an approved source. Mark
expiry-sensitive facts and confidential or prohibited material.

A generated or mock image may be used when clearly disclosed for illustration;
it must not be presented as proof that a real product capability exists.

## 11. Assistive-technology sampling

Where required by the project, sample supported screen-reader and other
assistive-technology paths. Record software, version, browser, input, task, and
result. Do not generalize a single successful path into complete conformance.

## 12. Before-and-after comparison

Compare task steps, required information, failure recovery, accessibility
signals, visual variants, content volume, and page weight when those metrics
are available. Prefer measurable differences, but preserve qualitative
observations with clear evidence labels.

## 13. Nested-radius coherence test

When rounded surfaces are nested or their radius, padding, gap, border, or
surface treatment changed:

1. classify each pair as a shared contour, independent component, or pill or
   circle;
2. for a shared contour, repeat the declared one-step semantic-token check or
   measured concentric-offset calculation;
3. compare before and after screenshots at representative viewports;
4. confirm that the change did not clip focus, content, targets, or states;
5. record exceptions and their communication evidence.

Do not pass this check from a token count alone. Mark it not applicable only
when no nested rounded relationship exists in scope.

## 14. Semantic spacing and responsive container test

When spacing tokens, page padding, width constraints, or responsive layout
changed:

1. identify the project's spacing scale, breakpoints, and container tokens;
2. classify changed values as content gap, section gap, container padding, or a
   documented exception;
3. compare representative wide and narrow viewports;
4. verify that grouping and task order remain clear while overflow and
   desktop-sized empty regions are avoided;
5. confirm that an explicit container owns each page-edge and width constraint;
6. record any raw or one-off values and the reason they remain.

Do not require a universal spacing scale, breakpoint, or pixel value. Mark
missing responsive evidence as `unknown`.

## 15. Typography context test

When typography roles, fonts, letter spacing, line height, text measures, or
optical spacing at text edges changed:

1. record the actual typeface and fallback, script and language, size, weight,
   role, letter spacing, line height, and line length;
2. compare the implementation with project-owned typography tokens;
3. render representative single- and multi-line content at target viewports;
4. inspect clipping, overlap, wrapping, fallback substitution, and reading
   density with explicit evidence;
5. run applicable text-resize and user-applied text-spacing accessibility tests
   separately.

When optical spacing or `text-box` trimming is in scope, also run the steps
below. That covers a change to the trimming, typeface, size, line height,
spacing, or container of headings, control labels, or decorative text. A
wording-only change needs only the wrapping and clipping check of the new text.

1. compare the rendered spacing and alignment at the affected text edges before
   and after the change;
2. render specimens in each supported script—`en`, `ko`, and `ja` where the
   product supports them—with descenders (`g`, `j`, `p`, `q`, `y`), accented
   capitals (`Á`, `Ö`), Hangul syllables with final consonants (`값`, `읽`,
   `뷁`), kana including small kana and the long-vowel mark (`ゃ`, `っ`, `ー`),
   ideographs (`永`, `鬱`), fallback fonts, and wrapped lines;
3. confirm that no glyph is clipped, especially on elements with
   `overflow: hidden`, `overflow: clip`, or ellipsis truncation;
4. confirm that a browser without `text-box` support still renders the layout
   without breakage or spacing-token drift;
5. confirm that trimmed controls keep their interactive target size;
6. confirm that the trim reaches the element that holds the text, not only a
   flex or grid wrapper, and that body copy keeps its spacing. Report short
   display text the change left untrimmed as a low-priority suggestion, not a
   failure.

The ideographic em box extends above cap height and below the alphabetic
baseline, so a `cap alphabetic` trim can leave Hangul, kana, and ideograph ink
above or below the trimmed box. Render the `ko` and `ja` specimens even when
the Latin specimens pass.

Report the affected component, the visual discrepancy, the applied correction,
and the evidence. Use `measured` for box dimensions or positions read at
runtime, `observed` for a rendered specimen inspected visually, and `unknown`
when nothing was rendered.

Do not use another design system's letter-spacing or line-height table as a
universal pass/fail threshold. A difference without project or rendered
evidence is not a defect.

## 16. Token proposal artifact test

When a shared token system or token documentation page was proposed:

1. verify that every semantic token maps to declared primitive tokens or an
   explicit responsive, language, or theme mapping;
2. confirm that exact proposed names and values, current-to-proposed mappings,
   retained exceptions, evidence, and adoption status are present;
3. trace every normalized numeric proposal to inspected project or rendered
   evidence and reject a convenient scale invented only to fill the page; in a
   new-system proposal, confirm that each new value is labeled a design
   hypothesis with a rationale, that a proposed dark theme is checked like
   light with its adoption left as an open decision, and that a context the
   user or brief excluded stays out;
4. reject unresolved template placeholders; use an explicit `unknown` entry
   when evidence is missing;
5. confirm that the single HTML artifact has no external runtime dependencies
   or network requests, except Google Fonts stylesheets for typefaces whose
   proposal explicitly sets `"delivery": "google-fonts"`; those links carry
   only `family` and `display=swap`, never `text=`;
6. inspect headings, table captions, keyboard focus, wide and narrow reflow,
   reduced motion, and print output;
7. confirm that the artifact labels recommendations as proposals rather than
   adopted project standards, and design hypotheses as hypotheses rather than
   existing values or measurements;
8. confirm that the proposal files were requested; an audit alone does not
   require them.

Do not approve the artifact merely because its token tables are complete.
Rendered specimens and project-owner adoption remain separate requirements.

Step 5 assumes the single-page proposal that `review-visuals` produces. When
`review-visuals` is not installed, run the steps that apply to the proposal as
supplied, state step 5 as a follow-up, and do not invent delivery criteria for
another format.

## 17. Affordance-mapping test

When visual treatment or interaction behavior changed:

1. inventory repeated visual treatments and their locations;
2. record the role a user is likely to perceive from each treatment;
3. operate or inspect the actual behavior through keyboard, pointer, and touch
   paths that are in scope;
4. flag inert content that appears operable and materially different actions
   that create the same false expectation;
5. verify state, accessible name, role, and feedback separately;
6. record evidence-backed exceptions.

Do not require every action to look different. Compatible behavior and priority
should reuse a shared treatment.

## 18. Action-hierarchy test

For each decision context that changed:

1. state the user decision and task stage;
2. identify the primary action when a default next step exists;
3. list secondary and destructive actions;
4. when no primary exists or actions are genuinely equal, record the product
   evidence and reason;
5. compare visual prominence, source order, focus order, and accessible names;
6. run the glance-hierarchy and primary-task tests on the group.

Do not treat a whole page as one decision context when it contains independent
records or tool groups.

## 19. Action-visibility and disclosure test

For every primary, frequent, recovery, destructive, or otherwise important
action that changed:

1. classify it as persistent, contextual, disclosed, or unavailable;
2. count the steps and conditions needed to reach it;
3. inspect available-space and responsive evidence;
4. record the reason for disclosure or hiding;
5. verify an adequate discoverable path where one is required;
6. test keyboard, touch, zoom, and error-recovery access;
7. label frequency or importance as inferred unless supported by research,
   analytics, or product requirements.

Existence inside an overflow menu is not by itself a pass or a failure.

## 20. Grouping-cue test

When containers, borders, cards, alignment, or spacing changed:

1. state the relationship being communicated;
2. inventory proximity, alignment, similarity, and container cues before and
   after;
3. remove the strongest cue reversibly and repeat the scan, task, growth, and
   reflow tests;
4. retain a container when it communicates a boundary, state, interaction,
   repeated record, error scope, or another task need;
5. confirm source order, focus, and hit areas remain correct.

A borderless result does not pass when the relationship becomes ambiguous.

## 21. Design-system lifecycle and adoption test

When a design-system migration or adoption plan is in scope:

1. inventory current components, tokens, exceptions, and representative live
   usages;
2. identify authoritative surfaces and owners by contract dimension;
3. inspect the contribution, review, versioning, changelog, and consumer
   communication paths;
4. trace each legacy component or token to a target, status, owner, exception,
   and migration note;
5. verify that old and new systems may coexist only under explicit bounded
   rules;
6. confirm a roadmap and measurable deprecation gate exist;
7. sample one consumer migration and verify the target component's current
   behavior and accessibility rather than assuming the migration repairs it.

Do not require a central team, ambassador program, or a single migration
strategy. Require reviewable ownership and convergence.

## 22. Journey-paths test

When a journey with a flow map changed, or a change touched a state or action
on a mapped route:

1. validate the map after the change, including any map update the change
   required;
2. repeat the affected runs under the earlier conditions: the same scenario,
   input method, viewport, and locale;
3. compare the earlier and later map and runs with `map-flows`;
4. fail the check when the comparison reports a regression on a required
   journey: an expected end that became unreachable, a new dead end, a failure
   that lost its recovery, or a step a run no longer reaches. A regression
   still fails the check when it names runs in
   `contradicted_by_uncomparable`, because those runs have no counterpart
   under the paired conditions;
5. record changes in route or effort as changes for an owner to judge, not as
   a pass or a failure;
6. mark the check `unknown` when no run could be recorded at the changed
   revision, or when no required run pairs with an earlier run under the same
   journey, scenario, input method, viewport, and locale. `compare_flows.py`
   lists runs without a counterpart under `uncomparable`; a required run
   listed there is not paired. `runs.paired` counts the sets of conditions
   paired across the whole map, and with `runs.paired` at 0 a
   `no-regression` result compares no recorded run. A `no-regression` result
   over unmatched runs is not a pass.

A comparison without a regression is not a release decision, and a shorter
route is not by itself an improvement. Use the test id `journey-paths`.

## 23. Control-anchor stability test

When a change touched a container that resizes during interaction—tabs,
filters, segmented controls, chips, steppers, toggles, validation errors,
loading states, or result lists—or the position, centering, or transition of
such a container, or the label, icon, spinner, border, or weight a button shows
in one of its states:

1. identify the control people operate repeatedly and the edge it sits next
   to; that is the edge that must stay still;
2. read the control's relevant coordinate before the state change—
   `getBoundingClientRect().top` for controls above changing content,
   `.bottom` for controls below it, `.left` or `.right` for a row whose labels
   change width. For a button whose state changes, read its own `width` and
   `height` as well as its neighbors' positions;
3. trigger the state change through the real interaction and read the same
   coordinate again after layout and any transition have settled;
4. pass only when the change is within `1px`, and fail when it is larger;
5. confirm that the far edge stays within the viewport and that the growing
   region scrolls inside the container, at the narrowest supported viewport
   and, where relevant, with the on-screen keyboard open;
6. when the size change is animated, read the coordinate on each animation
   frame during the transition as well, for example with
   `requestAnimationFrame` (`getBoundingClientRect()` includes transforms),
   with normal and reduced-motion preferences, and pass only if no reading
   moves more than `1px`. A before-and-after reading of settled positions
   misses a centered scale that moves the controls during the animation.

Use `measured` only when the coordinates were read at runtime with
`getBoundingClientRect()` or an equivalent DOM measurement. A shift seen in a
recording or rendered page is `observed`; a shift predicted from CSS is
`inferred`; without either, record `unknown`. A pass requires `measured`
evidence.

Report the file and line, the control that moved, the edge anchored and why,
and the before and after coordinates. Mark the test not applicable when no
container in scope changes size after it opens, such as a static confirmation
dialog, and no button in scope changes what it shows between states. Use the test id `control-anchor-stability`.

## 24. Motion playback test

When a change affects normal motion, record `motion-playback` as a required
check. Use the changed revision with the normal motion preference. Repeat
the relevant input under comparable conditions on each affected surface.

1. Check the first response, sequencing and time until the next action is
   usable. Compare like interactions and confirm intentional differences.
2. Interrupt reversible motion. For example, open a menu, close it with
   Escape and reopen before it settles. Check continuity, final state,
   focus and whether an old completion callback undoes the latest input.
3. Record conditions, method and outcome. A pass needs observed playback
   or runtime measurements. Give measurement details for numerical claims.
   Source or a still image alone leaves playback `unknown`.

Run test 9 as a separate required check for the same interaction, including
a preference switch during the transition where supported. If either mode
cannot be run, record that mode as required and unknown. For resizing controls, test
23 still requires measured coordinates. Check the report against the actual
changes. A validator cannot infer a missing conditional test from a diff.
