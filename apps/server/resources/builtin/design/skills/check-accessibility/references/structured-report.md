# Structured accessibility report

Read this file before writing an accessibility report as JSON or when
interpreting the result of `validate_accessibility_report.py`. A review
delivered in prose does not need it. The evidence rules in `SKILL.md` apply
either way.

- **Criteria.** The validator maps the baseline list in `SKILL.md` to its WCAG
  criteria by number, so start each criterion with its number, such as
  `2.4.7 Focus Visible`.
- **Not applicable.** Record a baseline criterion that does not apply with
  `required` set to false and the reason in its evidence, so the report shows
  it was considered.
- **Coverage.** The `coverage` object lists the criteria checked and the
  baseline criteria the report did not check. For a scoped request, leave the
  other criteria out so `coverage` lists them as not checked.
- **Blockers.** `no_reported_blockers` is false for every failed check, every
  required check that remains unknown, and every pass without an evidence
  state. Read it together with `coverage`.
- **Accepted risks.** Write one as `<check-id>:<status>`, such as
  `focus-visible:unknown`. It records an owner decision and does not clear the
  blocker.
