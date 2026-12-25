# Design review: [artifact]

Use only sections relevant to the request. Include scores and a verdict only
when scores were requested, and a release verdict only when a release decision
was requested. Separate proposed work from applied changes and observed
results; a review-only request does not authorize edits.

## Decision

- Verdict (only when scores were requested):
- Quality score (only when scores were requested):
- Slop-risk score (only when scores were requested):
- Project hard failures:
- Confidence:

## Scope

- Artifact:
- Request: review only / edits requested
- Verification scope: targeted (changed surfaces only) / release (only when a release decision was requested)
- Before version:
- Inspected version:
- User:
- Primary task:
- Decision contexts:
- Supplied evidence:
- Steps used, availability and reason for any added step:
- Evidence reused with its source and conditions, and checks repeated after changes:
- Not inspected:

## Findings

| Priority | Location | Evidence state and source | Signal | User impact | Minimal change | Verification method |
|---|---|---|---|---|---|---|

## Grounded content

- Verified facts:
- Missing facts:
- Prohibited inventions:

## Structure

- Dominant grammar:
- Content sequence:
- Rejected alternatives:
- Responsive reflow:

## User flows

Use only when a journey across screens or states is in scope.

| Journey and scenario | Design | Product | Effort | After a failure |
|---|---|---|---|---|

- Evidence: transitions verified by a run / seen, not run / inferred / no
  evidence
- Runs recorded, with input method, viewport, and revision:
- Regressions, improvements, and changes to judge, when revisions were
  compared:

## Components and interaction

Use only when reusable components, affordances, action hierarchy or
visibility, grouping cues, or design-system lifecycle are in scope.

| Component or decision context | Contract area | Evidence state | Status | Drift, unknown, or exception | Owner |
|---|---|---|---|---|---|

- Contract areas: anatomy, states, content, responsive, accessibility, tokens,
  parity, affordance mapping, action hierarchy, action visibility, grouping
  cues, system lifecycle

## Shared actions and request recovery

Include only the relevant comparison or operation. Link a shared finding
once to its supporting observations. Keep unverified effects unknown.

| Action and A/B locations | Starting conditions and capability options | Results A/B | Impact and evidence | Regression check |
|---|---|---|---|---|

| Operation and invariant | Fault boundary and event order | UI and service results | Attempts and distinct effects | Draft and next safe action | Evidence and limits |
|---|---|---|---|---|---|

## Visual budget

| Metric | Observed | Limit | Status | Exception |
|---|---:|---:|---|---|

### Nested-radius relationships

- Scope: none / evaluated / unknown
- Scope evidence:

| Location | Kind | Rule | Outer | Inner | Evidence state | Status | Exception |
|---|---|---|---|---|---|---|---|

## Copy

| Locale | Location | Decision | Original | Issue | Evidence status | Proposed copy | Evidence and voice basis | Unresolved |
|---|---|---|---|---|---|---|---|---|

### Multilingual parity

Use only when more than one locale or localized runtime messages are in scope.

| Meaning or action | Locales checked | Catalog key mapping | Terminology or priority drift | Runtime constraints checked | Decision |
|---|---|---|---|---|---|

## Motion

For timing work, keep recommendations separate from pattern decisions.
Mark untested playback as unknown in each mode.

| Pattern ID if inventoried | Location / role | Current timing and evidence | Proposed token or exception and reason | Applied? | Normal playback and evidence | Reduced motion and evidence |
|---|---|---|---|---|---|---|

For a pattern inventory, link any timing proposal by pattern ID.

| Pattern ID | Purpose | Decision | Reduced-motion behavior | Reduced-motion evidence |
|---|---|---|---|---|

## Accessibility

| Requirement | Status | Evidence | Fix | Verification |
|---|---|---|---|---|

## Change plan

1. Safe reversible removals
2. Structural consolidation
3. Copy replacement
4. Interaction changes
5. Deferred decisions requiring evidence

## Applied changes

For requested edits, include the actual diff or changed-file paths. Mark
unapplied recommendations as proposed or deferred.

| Location | Applied change | Diff or changed file | Rollback method |
|---|---|---|---|

## Verification

Record the inspected artifact version and the checks actually run after the
last edit. A suggested check is not a completed check. In targeted
verification, list unaffected checks as out of scope; a targeted result is not
a release verdict.

| Check or command | Result | Evidence | Unverified conditions |
|---|---|---|---|

- Deletion test:
- Substitution test:
- Semantic-structure test:
- Glance-hierarchy test:
- Primary-task test:
- Growth test:
- Reflow test:
- Keyboard and focus test:
- Reduced-motion test:
- Provenance test:
- Out of scope (targeted only):
- Nested-radius coherence test, when applicable:
- Journey-paths test, when a mapped journey changed:
- Motion playback test, when normal motion changed:

## Unknowns

-
