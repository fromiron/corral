# Data display

Read this file when the scope includes charts, data tables, metric tiles, or a
dashboard, or when a data visualization claims the budget's categorical-color
exception.

## Contents

- [Ownership and evidence](#ownership-and-evidence)
- [Chart form follows the comparison](#chart-form-follows-the-comparison)
- [Axes and baselines](#axes-and-baselines)
- [Series color and contrast](#series-color-and-contrast)
- [Numbers and tables](#numbers-and-tables)
- [Deltas and metric tiles](#deltas-and-metric-tiles)
- [Text alternatives](#text-alternatives)
- [Charts without a data role](#charts-without-a-data-role)

## Ownership and evidence

This reference covers how quantities are encoded and set: chart form, axes,
series color, number setting, and text alternatives. Whether the numbers are
supported belongs to `verify-content`, the page's dominant structure to
`plan-structure`, and the WCAG verdicts to `check-accessibility`. When one of
those skills is not installed, record its check as a follow-up.

Label evidence as elsewhere in this skill. A value or ratio computed by running
a check on the data, the declared colors, or the rendering is `measured`; what
a rendered chart visibly shows is `observed`; whether a form answers the
reader's question is `inferred` unless people were tested with it. Each check
below is a review prompt. The artifact's own task and data can justify a
departure; require the justification, not the removal.

## Chart form follows the comparison

Name the question first, then the comparison it needs:

- values compared on a common baseline;
- change over time;
- part-to-whole with few parts;
- distribution;
- relationship between two measures.

A sorted bar chart or a table is the default challenger to any other form. When
it answers the same question at least as directly, a donut, radial, gauge, or
3D chart needs a reason. A part-to-whole form suits a few parts whose sum
means something; with many parts, or parts that do not add up to a whole,
compare them on a common baseline instead. Two value axes on one chart invite
comparisons the data does not support; prefer two charts that share the other
axis.

## Axes and baselines

- A bar or area encodes value by length or area, so its value axis starts at
  zero. A truncated bar axis is a finding.
- A line or dot chart may start its value axis elsewhere when the change is the
  point and the axis is labeled; record the reason.
- Missing values appear as gaps or marked points, not as zero.
- Axis labels, units, and ticks stay readable at the narrowest supported width,
  and ticks fall on values people can read, such as round numbers or dates.
- Charts compared side by side share a scale, or state that they do not, and
  time runs in the same direction across related charts.

## Series color and contrast

- Categorical series use a color family kept separate from the accent and
  status colors, as in [Color](budget-rules.md#color). A series that shares the
  error color reads as a problem.
- Series stay distinguishable without hue. Label lines and bars directly where
  space allows, and add marker shape, dash pattern, or position. A legend
  matched by color alone fails people who cannot tell the hues apart.
- Marks that people need to read the chart reach 3:1 against the plot
  background and against the adjacent marks they must be told apart from, or
  are separated from them by a gap or border that does. `check-accessibility`
  owns the 1.4.1 Use of Color and 1.4.11 Non-text Contrast verdicts.
- A sequential palette changes lightness in one direction. A diverging palette
  puts its neutral midpoint at a meaningful value, such as zero, a target, or
  an average, and the legend names it.
- When there are more categories than people can tell apart, group the small
  ones or split the chart into small multiples instead of adding hues.
- Color follows meaning, not sign: a rising error count is not green because
  it rose.
- A dark context remaps series colors and checks every pair again, as in
  [Ramp and context relationships](budget-rules.md#ramp-and-context-relationships).

## Numbers and tables

- Numbers in columns use tabular figures, as with
  `font-variant-numeric: tabular-nums`, right or decimal alignment, and one
  precision per column.
- Units and currency sit in the column header or the axis title rather than in
  every cell, unless the cells mix units.
- Numbers, dates, currencies, and percentages follow the locale's formatting
  rules, for example through `Intl.NumberFormat` and `Intl.DateTimeFormat`,
  rather than hand-built strings.
- A table has a caption or a heading that names it, header cells marked as
  headers, and a stated sort order.
- At narrow widths a table keeps the comparison readable, for example by
  scrolling inside a labeled region with its first column in view, rather than
  squeezing every column.

## Deltas and metric tiles

- Every delta states its comparison period and baseline, as in "+12% vs. the
  previous 30 days". A change with neither has nothing to be compared with.
- A metric tile states its value, unit, period, and source or the time it was
  last updated. A sparkline without axes states its period.
- Direction is not carried by color alone; pair it with a sign, an arrow, or
  words.

## Text alternatives

Every chart has a short text summary of what it shows and a table, or another
accessible form, of the same values. A chart image with neither leaves its
data to people who can see it. An interactive chart keeps its values reachable
by keyboard, or its table carries them.

## Charts without a data role

A chart that encodes no data the page needs, or shows placeholder or
illustrative values presented as real, is a content problem first; route it to
`verify-content`. Gradient fills, drop shadows, 3D extrusion, and glow on marks
add no data; count them with other decorative effects in the visual budget. Do
not wrap every chart in its own card; a container needs a boundary reason, as
in [Grouping cues](budget-rules.md#grouping-cues).
