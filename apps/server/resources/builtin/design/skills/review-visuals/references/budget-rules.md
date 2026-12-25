# Budget rules and exceptions

## Contents

- [Why count variants](#why-count-variants)
- [What counts as a layout grammar](#what-counts-as-a-layout-grammar)
- [Spacing roles and responsive relationships](#spacing-roles-and-responsive-relationships)
- [Responsive container ownership](#responsive-container-ownership)
- [Type roles and typography context](#type-roles-and-typography-context)
  - [Optical typography and text-box trimming](#optical-typography-and-text-box-trimming)
  - [CJK and mixed-script text](#cjk-and-mixed-script-text)
- [Color](#color)
  - [Ramp and context relationships](#ramp-and-context-relationships)
- [Iconography and icon-text pairing](#iconography-and-icon-text-pairing)
- [Surfaces, radii, and shadows](#surfaces-radii-and-shadows)
- [Nested radius coherence](#nested-radius-coherence)
- [CTA styles and action priority](#cta-styles-and-action-priority)
- [Grouping cues](#grouping-cues)
  - [Proximity ordering and alignment axes](#proximity-ordering-and-alignment-axes)
  - [Boundaries and focus under forced colors](#boundaries-and-focus-under-forced-colors)
- [Motion patterns](#motion-patterns)
- [Decorative image families](#decorative-image-families)
- [Legitimate exceptions](#legitimate-exceptions)

## Why count variants

A small rule set makes relationships easier to perceive and makes the system
easier to maintain. The count is useful because gratuitous variants often hide
weak hierarchy or template-driven design.

## What counts as a layout grammar

Count a layout grammar when content organization changes, not merely when the
number of columns changes responsively.

Examples:

- chronological rows;
- card grid;
- editorial list;
- masonry gallery;
- bento mosaic;
- full-screen slides.

A responsive one-column version of the same project index is not a new grammar.

## Spacing roles and responsive relationships

Inventory the project's primitive spacing scale before judging raw values.
Classify each use by its communication role:

- `content-gap`: internal relationships within a component or content group;
- `section-gap`: separation between major page or flow regions;
- `container-padding`: the page edge and primary content boundary;
- documented exception: a measured interaction, data, brand, or accessibility
  need that does not fit the shared scale.

Prefer project semantic tokens over repeated raw values. Merge aliases that
perform the same role, and require a reason for one-off values. A 4/8 scale is
a common implementation choice, not a universal requirement.

Compare the roles at representative project breakpoints. Larger section gaps
and container padding may contract on narrow screens, while small control and
content gaps may remain stable. Judge whether grouping, scanning, targets, and
task flow survive; do not require every token to shrink.

## Responsive container ownership

Prefer a clear owner for page padding and width constraints. An outer container
often owns responsive padding and min/max width while inner content uses the
available space. Treat this as a maintainable default, not an absolute: forms,
readable text measures, data tables, media, and specialized controls may need
their own bounds.

Use the project's breakpoints and container tokens. Flag overflow, clipped
content, unreachable two-dimensional regions, or fixed desktop whitespace on
narrow screens. Do not import another system's breakpoint, minimum height, or
container dimensions as a pass/fail threshold.

## Type roles and typography context

Count semantic roles, not every font-size token. Typical roles:

- display or page title;
- section heading;
- body;
- metadata or caption;
- code or data;
- control label.

More roles may be justified in a complex application, but near-identical roles
should be merged.

For each pair of adjacent roles, record what distinguishes them: size ratio,
weight, case, color, and the space around them. Two roles that differ only by a
small size step at the same weight, and that cannot be told apart in a rendered
side-by-side specimen at the project's narrow and wide widths, are one role. Do
not adopt a modular ratio from another system. Record the ratios the project
uses, read from its tokens or computed styles, and label a proposal's ratios as
design hypotheses.

For each role in scope, record the actual typeface and fallback stack, script
and language, size, weight, letter spacing, line height, line length, and
rendered use. Letter spacing and line height interact with the font's metrics,
weight, size, script, and content; no single numeric range is universally
correct.

Also record, per role:

- figure style: tabular or proportional, and lining or oldstyle. Numbers that
  line up in columns or change in place, such as table values, prices, and
  counters, need tabular figures; elsewhere, record the face's default and any
  override;
- the variable axes in use and their ranges, such as weight or optical size,
  and whether `font-optical-sizing` is left at its default or turned off. When
  the family has an optical-size axis, do not also hand-tune letter spacing per
  size without rendered evidence; the axis already adapts the letterforms and
  spacing to the size;
- how a fluid size resolves. A font size that uses viewport units keeps a `rem`
  or `em` term, as in `clamp(<rem>, <rem> + <vw>, <rem>)`, so text still grows
  with browser zoom and with the user's default text size; a size set in
  viewport units alone does neither. The term is necessary but not sufficient:
  a large viewport term, or a minimum or maximum that does not scale with the
  user's text size, can still keep text from reaching 200%. Record the
  resolved size at each representative project width. The 200% resize check
  belongs to `check-accessibility`.

Count typeface families as they are used, including the partner a product needs
for another script. Treat two families as one complementary script stack, not as
a competing style, only when all of these hold:

- they sit in one font stack and serve the same type roles;
- one covers characters of a supported language that the other lacks, such as
  Hangul, kana, or kanji, confirmed in the font files or a rendering;
- mixed-script text renders at matching apparent size and weight.

When the project documents such a stack, set the `typeface_families` limit to
its size and cite the document in `limit_source`. Otherwise keep the default
limit and record an exception that names the languages and the coverage
evidence; its `review-required` result asks for a person's confirmation and is
not a defect. A family that covers no missing characters, or a partner given a
style of its own, still needs its own reason.

Compare typography with the project's declared tokens and representative
multi-line rendering. Flag:

- the same semantic role drifting across unrelated settings;
- a declared token not matching the implementation;
- clipping, overlap, broken wrapping, or truncated glyphs;
- directly observed reading density or openness that impairs the task;
- a responsive or fallback-font substitution that breaks the intended role.

Do not flag a setting merely because it differs from a third-party typography
table. Test user-applied text spacing for loss of content or functionality as a
separate accessibility requirement; those tolerance checks do not prescribe
ideal default typography.

### Optical typography and text-box trimming

A line box adds half-leading above and below the text, and the font's ascent
and descent add space beyond the cap height and the baseline. At a card edge,
around a heading, inside a button or badge, or beside an icon, that space can
make values that are equal in CSS look unequal. Judge spacing and alignment by
the design intent and the rendered result, not by line-box dimensions alone.

Inspect:

- the space above a card's first line and below its last line against the
  card's declared padding;
- the vertical centering of labels in buttons, badges, chips, and segmented
  controls;
- an icon's alignment with the cap height or x-height of its label.

Trim that space by default on short display text: text read as a label, a mark,
or a title rather than as running prose. Use
`text-box: trim-both cap alphabetic;`, or the longhands `text-box-trim` and
`text-box-edge`. Prefer it to negative margins, magic-number offsets, or
asymmetric padding. The purpose is visual consistency: equal spacing values then
look equal without per-element corrections.

| Text | Default |
| --- | --- |
| Headings, titles, and eyebrows | Trim |
| Labels in buttons, badges, chips, tabs, and segmented controls | Trim the label element |
| Text beside an icon | Trim |
| Decorative and display text: metric values, step numbers, avatar initials, oversized numerals, and generated text such as a `::before` counter | Trim |
| Long-form body copy and other running text | Leave untrimmed |
| Text that clips or truncates | Leave untrimmed, or trim only with clearance |
| Editable fields | Leave untrimmed |

The rule covers text only. Lines, shapes, images, and SVG icons have no text box
to trim. It also does not justify adding decoration: decide first whether the
element should stay, then trim it if it does.

Declare the trim once in the shared type role or component, not on each
instance. A base rule limited to these roles, such as
`:where(h1, h2, h3, h4, h5, h6)`, is a scoped default, not a global reset.

Keep the project's spacing tokens; trimming changes where the token is
measured from, not the token. In a new system, choose spacing with the trim in
place. In an existing one, trimming makes gaps look tighter, so propose it
together with a remap to existing spacing steps. Do not add it silently during
an unrelated task.

Apply these guardrails:

1. **Target the text block itself.** `text-box-trim` applies to block
   containers and inline boxes, is not inherited, and does not apply to or
   propagate through flex, grid, or table formatting contexts; setting it on a
   flex or grid wrapper does not trim the text of its items. Set it on the
   specific heading, label, badge, or boundary text block. Give an inline label
   or pseudo-element `display: block` or `inline-block`, or make it a flex or
   grid item; trimming an inline box does not shorten the line that contains
   it. Never set it in a global reset such as `*` or `body`, and do not set it
   on long-form body copy, where line height sets the reading rhythm between
   lines.
2. **Leave clearance where content is clipped.** Trimming moves the box edges
   inside the glyphs, and ink beyond them overflows like any other content.
   Descenders (`g`, `j`, `p`, `q`, `y`) fall below the alphabetic baseline and
   accented capitals (`Á`, `Ö`) rise above the cap height. On a tightly trimmed
   element, `overflow: hidden`, `overflow: clip`, or single-line ellipsis
   truncation cuts them off. Do not combine them without clearance, and test
   with those characters.
3. **Fit the edges to the script, font, and glyph.** `cap alphabetic` follows
   Latin metrics. Hangul, kana, and kanji glyphs often extend above the cap
   height and below the alphabetic baseline, so their ink can leave the trimmed
   box even when the label looks centered. In one measurement (Chrome 159 on
   Linux, `저장하기` at 100px with a line height of 1.5, ink bounds from canvas
   `measureText`), trimming moved Noto Sans CJK KR Regular from 6% of the font
   size below center to within 1%, with about 10% of ink past each edge.
   Liberation Sans falling back to that font did not improve. Other fonts and
   browsers can differ. Compare rendered specimens in each
   supported language and fallback font. Keep the untrimmed box, or consider
   `text` edges, where `cap alphabetic` looks worse. Glyphs that do not fill the
   cap height, such as quotation marks, stay off-center either way, and
   lowercase-only labels may sit better with `ex alphabetic`. The draft also
   defines `ideographic` and `ideographic-ink` edges; do not rely on them
   without rendered evidence in the supported browsers.
4. **Keep the fallback intact.** Current versions of Chrome, Edge, Safari, and
   Firefox support trimming. An older browser renders the standard line box.
   The layout, spacing tokens, and target sizes must still work there. That
   untrimmed rendering is the normal fallback, not a broken layout or a defect
   by itself, as long as the layout structure, spacing tokens, and interactive
   target sizes stay intact. When a value must differ between the two
   renderings, scope it with
   `@supports (text-box: trim-both cap alphabetic)` rather than compensating
   in the base styles.

Trimming a control's label reduces the control's intrinsic height; keep its
target size through the component contract, which `review-components` owns.

#### Checking text-box use

When typography or component spacing is in scope, check whether the artifact
uses trimming. Search the styles for `text-box`, `text-box-trim`, and utility
classes that set them. When the page is rendered, read the computed
`text-box-trim` of the element that holds the text, because a declaration on a
flex or grid wrapper has no effect. Record one status for each text role that is
trimmed by default:

- `trimmed`: the text element itself is trimmed;
- `exception`: it stays untrimmed for a stated reason, such as truncation or a
  rendered specimen that looks worse trimmed;
- `missing`: it is untrimmed with no reason;
- `unknown`: neither the styles nor a rendering could be inspected.

Report `missing` as a low-priority suggestion, never as an accessibility failure
or a budget overage. Report clipped glyphs, a reduced target size, or lost space
between lines or paragraphs of running text as defects of the trim. Do not
report untrimmed body copy, truncated text, or editable fields.

Record the roles in the optional `text_box_roles` array of the budget JSON.

### CJK and mixed-script text

Korean and Japanese text fails in ways a Latin specimen does not show. Inspect
rendered multi-line text in each supported language, including headings,
buttons, labels, and table cells at the narrowest supported width, and check:

1. **Korean breaks between words.** Korean wraps at the spaces between words,
   not between syllables. Without `word-break: keep-all`, a heading or button
   can split a word, as in 디자인 시스 / 템. Pair `keep-all` with
   `overflow-wrap: break-word` on Korean labels and headings. `break-word`
   does not lower the box's min-content width, so it wraps a long URL or
   number only where the box's width does not come from its content; in a flex
   or grid item, a table cell, or a button the string still overflows. Setting
   `overflow-wrap: anywhere` on the whole label, or
   `min-width: 0` on the item, lets the box shrink and split the very word
   `keep-all` protects. Put `anywhere` on the element that holds the long
   string, such as the URL, and check the rendered result.
2. **Japanese follows one line-breaking strictness.** Record the project's
   `line-break` setting and check rendered lines against it. Under `strict`,
   no line starts with small kana or the long-vowel mark ー, and under
   `loose`, `normal`, and `strict`, no line starts with closing punctuation
   such as 。、」.
3. **Headings keep words whole and avoid a lone last character.** Japanese
   running text may break inside a word, but a heading or short label does not
   split one, as in フォン / ト or 提 / 案, and does not leave one character
   alone on its last line. `word-break: auto-phrase` for Japanese,
   `text-wrap: balance` for headings, and `text-wrap: pretty` for paragraphs
   are progressive enhancements; verify each in the supported browsers.
   `balance` without phrase-aware breaking can still split a Japanese word and
   make a heading worse, so judge the rendered result, not the declaration.
4. **Each language part carries its own `lang`.** Without it, the browser uses
   the surrounding language's font, glyph forms, and line-breaking rules, so
   kanji in a Japanese quote on a Korean page take Korean forms. The
   accessibility requirement, 3.1.2 Language of Parts, belongs to
   `check-accessibility`.
5. **Latin styling stays off Hangul and kana.** Record letter spacing per
   script. Tracking tuned for a Latin display face or an uppercase eyebrow,
   applied to Hangul or kana, is a token mismatch unless rendered evidence
   supports it. `text-transform: uppercase` has no effect on these scripts, so
   a cue that relied on capitals disappears. A monospace stack set on Korean or
   Japanese labels usually has no glyphs for them, so the browser falls back to
   a face nobody chose; record the face that actually renders.
6. **Bold and italic are real.** Most CJK faces ship no italic, and many ship
   few weights. A missing weight is synthesized by thickening the outline, and
   a missing italic becomes a mechanical slant. Use weights the face delivers,
   check with `font-synthesis: none`, and give emphasis another form where the
   project allows, such as weight or, in Japanese, `text-emphasis`.
7. **Mixed lines share one size and baseline.** Where Latin words or digits
   sit inside Hangul or kana, compare the faces' cap height and x-height, and
   check whether the Latin text looks too small, too large, too high, or too
   low. Correct a mismatch through the font stack's order or the `size-adjust`,
   `ascent-override`, and `descent-override` descriptors in `@font-face`, not
   through per-element font sizes or vertical offsets.
8. **Japanese punctuation is full-width.** Running Japanese text uses 、 and 。
   and full-width forms such as （）？！：, unless the product's style guide
   chooses otherwise; ASCII commas, periods, and brackets inside Japanese
   sentences are a finding. Korean uses Western punctuation, so this check is
   Japanese only. Wording belongs to `edit-copy`. `text-spacing-trim` and
   `text-autospace` can adjust punctuation and Latin spacing as progressive
   enhancement; they are not a reason to delete spaces the project types on
   purpose.

Record each finding with the language, the width, the font that actually
rendered, and the evidence state. Do not set universal line-height or
letter-spacing values per script; another project's or template's values are
not rules.

## Color

An accent color is a non-neutral color used for emphasis or identity. Status,
data-series, and validation colors should be inventoried separately because
they carry meaning. For data-series colors and charts, see
[data-display.md](data-display.md).

Never reduce a color system by making states indistinguishable.

### Ramp and context relationships

Inventory each color family, such as a neutral, a brand color, or a status
color, as an ordered ramp. For each step, record the declared value and its
OKLCH lightness, chroma, and hue. Values computed by running a conversion on
the declared or computed colors are `measured`; a visual judgment, such as two
steps looking alike in use, is `observed`. Check relationships, not target
values:

- `order`: lightness changes in one direction along the declared step order. A
  step name that implies a position, such as `10` to `90`, but contradicts the
  lightness order is a naming finding.
- `spacing`: adjacent steps that cannot be told apart where they are used are
  merge candidates, and a gap that forces one-off values between two steps is a
  gap finding. Unequal lightness steps are not a defect by themselves.
- `temperature`: a neutral family keeps one hue direction and similar chroma
  across its steps, or the mix is recorded as an exception with its reason.
- `state derivation`: hover, pressed, selected, and disabled colors come from
  the same family by a declared step or token. A state drawn as a translucent
  overlay is resolved against each surface it appears on; where that surface
  is unknown, its contrast stays `unknown`.
- `context`: a dark or high-contrast context remaps semantic roles to
  primitives; it is not the light ramp read backwards. In a dark context, a
  raised surface usually steps lighter than the surface beneath it, because
  shadows carry little contrast there, and an accent that passes on light
  surfaces often needs a lighter step to pass on dark ones. An inverted
  mapping is a finding where it breaks elevation, emphasis, or contrast. Check
  every remapped pair again, and keep rendered evidence for thin or small text
  in a dark context even when its ratio passes.

In an audit or normalize pass, report these as findings with their evidence
state and leave the project's values unchanged. A recommended remap or new
step is a proposal for the owner, not a correction. Do not import another
system's step count, lightness targets, or palette. WCAG 2.2 contrast ratios
stay the gate for text and non-text contrast; a perceptual contrast estimate
may be recorded as advisory context, never as a pass or a failure.

## Iconography and icon-text pairing

Inventory icon roles, source families, stroke and fill styles, raw bounds,
and interactive targets when icons create material variant. Similar semantic
roles should use a coherent icon language, but optical correction may change
the raw size or offset of a specific glyph.

When an icon and text form one label or control, inspect the pair rather than
the numbers in isolation:

- does the icon's visual mass match the text role without dominating or
  disappearing;
- do their baseline and gap preserve one readable unit;
- do hover, focus, selected, disabled, and error states remain coherent across
  both parts;
- is the icon decorative, supporting, or the sole label, and is that accessibility
  role explicit?

Do not require arithmetic equality between font size and icon bounds. Use the
actual typeface, weight, icon family, optical size, script, language, and
rendered result.

When the label's line box, not the icon, makes the pair look misaligned, trim
the label as described in
[Optical typography and text-box trimming](#optical-typography-and-text-box-trimming)
instead of nudging the icon by a fixed pixel offset.

## Surfaces, radii, and shadows

A surface style is a recurring combination of background, border, elevation,
and treatment. Count functionally equivalent cards as one even when their
content differs.

Merge tiny token differences that have no observable purpose.

## Nested radius coherence

Radius-token count and radius relationships answer different questions. A
system can use one token everywhere and still create awkward nested contours.

Classify each nested rounded pair before judging it:

- `shared-contour`: the child surface visually follows the parent's corner;
- `independent`: the child is a separate control or component whose shape does
  not continue the parent contour;
- `pill-or-circle`: the shape communicates a pill, avatar, dot, or other
  intentionally circular form.

For a shared contour, prefer the next smaller semantic radius token on the
inner surface. Do not import another design system's pixel values as universal
defaults; use the project's declared token order.

When the two curves are intended to be parallel and computed pixel values are
available, check:

```text
expected inner radius = max(0, outer radius - inset)
```

Here `inset` is the measured distance between the compared outer and inner
contours, including relevant padding, gap, and border effects. Use a documented
tolerance for subpixel or rendering differences; the bundled checker defaults
to 1 CSS pixel. Use this concentric-offset rule only for contours intended to
track each other, not for every nested component.

Flag directly observed or measured shared contours when:

- the inner and outer surfaces repeat the same rounded token;
- the inner radius is greater than or equal to a rounded outer radius;
- the declared semantic step is not one level inward;
- a concentric pair exceeds its declared tolerance.

Treat screenshot-only uncertainty as observed or inferred rather than measured.
An unknown nesting scope, inferred mismatch, or documented exception requires
review. Radius awkwardness is not proof of AI authorship and is not a release
hard failure unless it also clips focus, content, targets, or another required
accessibility signal.

## CTA styles and action priority

Count visual treatments, not labels. A primary CTA can have many text labels
throughout a product while remaining one shared style.

Do not confuse style count with action hierarchy. A system may correctly use
one primary-button style and still present Follow, Message, Save, and Publish
as equally prominent inside one decision context. Conversely, different contexts
can each have a clear primary action without creating additional primary-button
styles.

Declare action priority per decision context. Prefer one primary action when
a default next step exists; record the evidence-backed reason for multiple or
no primary actions. Do not make every link a button. Use native link
affordances for navigation.

## Grouping cues

For each material relationship, inventory the available cues:

- `proximity`;
- `alignment`;
- `similarity`;
- `container`.

Use the lightest sufficient cue or combination. A container is stronger and
more expensive than spacing or alignment, but it is appropriate when it
means state, interaction, ownership, error scope, repeated record, or another
task-relevant boundary.

Remove a container reversibly and repeat the scan, growth, reflow, source-order,
focus, and primary-task tests. Do not assume a borderless result is simpler if
the relationship becomes ambiguous.

### Proximity ordering and alignment axes

Proximity works only when gaps are ordered by relationship level. For each
group in scope, compare the largest gap between its members with the smallest
gap that separates it from the neighboring group or heading. Flag:

- a group whose inner gap is equal to or larger than its outer gap;
- a heading whose space above is not larger than its space below, so it floats
  between the content before it and the content it introduces;
- a label nearer to another field than to its own;
- one spacing value applied across several relationship levels, such as items,
  groups, and sections sharing one gap.

Compare the visible edges of the content where you can. Line height adds
half-leading above and below text, so gaps that are equal in CSS can look
unequal; see
[Optical typography and text-box trimming](#optical-typography-and-text-box-trimming).
Gaps read from rendered boxes, for example with `getBoundingClientRect()`, are
`measured`; gaps read from CSS declarations are `inferred`, because margins,
line height, and layout change the rendered distance. A measured gap between
text boxes still includes their half-leading, so it is not the gap people see;
measure that between trimmed text boxes or between the ink edges in the
rendering. Dense tables, toolbars, and grids repeat one rhythm on purpose; flag
them only where relationship levels differ but the gaps do not. Do not attach a
ratio between levels.

Inventory the alignment axes of the main column at each representative width:
the distinct start edges of text, media, and controls. Every distinct edge
needs a reason, such as hierarchy indentation, numeric alignment, or an optical
correction like hanging punctuation. Text that starts a few pixels apart in two
sections, because each component sets its own padding, is a finding.

### Boundaries and focus under forced colors

A lighter grouping cue must keep the boundaries people rely on. In
`forced-colors: active` mode, such as a Windows contrast theme, the browser
replaces author colors with the user's system colors and removes box shadows
and gradient backgrounds. A control separated from its surroundings only by
fill or shadow loses its edge. A boundary that identifies a control, an input,
or a selected state must survive it:

- give filled controls and inputs a border, transparent in normal rendering if
  the design needs none, so forced colors can draw it;
- draw focus with `outline`, which forced colors keeps, not `box-shadow`,
  which it removes;
- give selected and current states a cue other than fill color, such as a
  border, a mark, or weight.

Check in a forced-colors emulation, such as the one in the browser's developer
tools; what you see there is `observed`.

A focus indicator also needs at least 3:1 against each color it touches. A
ring drawn inside the control touches the control's own fill; one drawn
directly against its edge touches the fill and the surface behind it; one drawn
outside, with an offset that shows the surface in between, touches only the
surface. An accent ring with no offset on an accent-filled control therefore
fails against the fill, while the same ring with an offset needs 3:1 against
the surface alone. Ratios computed from the rendered colors are `measured`.
Both checks are a project guardrail, not a WCAG conformance claim;
`check-accessibility` owns the WCAG verdicts, including 2.4.7 Focus Visible and
1.4.11 Non-text Contrast.

## Motion patterns

Count distinct motion behaviors such as:

- state fade;
- directional panel transition;
- scale feedback;
- shared-element movement;
- parallax;
- scroll reveal.

Count a repeated behavior once. A shared transition may serve several roles.
Different distances can justify different durations for the same pattern.
Compare like uses with `review-motion` for unexplained timing drift. Keep
the budget finding and any justified exception separate from timing advice.

## Decorative image families

A family is a repeated visual motif that does not itself provide product,
project, process, person, place, or data evidence.

Examples:

- glowing spheres;
- abstract 3D ribbons;
- generic futuristic dashboards;
- unrelated gradient landscapes.

Authentic project images are not decorative families merely because they are
visually expressive.

## Legitimate exceptions

Possible exceptions include:

- a publication with distinct editorial sections;
- multilingual type requirements;
- a data visualization with categorical color, checked as in
  [Series color and contrast](data-display.md#series-color-and-contrast);
- a complex application with many necessary states;
- an established brand system;
- an expressive portfolio where the visual work is the content.

The exception must explain what information or identity would be lost.
