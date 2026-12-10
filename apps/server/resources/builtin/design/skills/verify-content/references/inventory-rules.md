# Inventory rules

## Atomic claims

Split compound statements when their parts have different evidence.

Bad:

```text
We are the fastest scheduling platform and save every team ten hours a week.
```

Better:

- Claim A: the product is a scheduling platform.
- Claim B: it is the fastest platform.
- Claim C: every team saves ten hours weekly.

Each claim may have a different status.

## Source quality

Prefer, in order:

1. product behavior or primary internal record;
2. approved first-party documentation;
3. attributable research or customer statement;
4. current public page;
5. inference from multiple sources;
6. unverified note, which can record a claim but never makes it publishable.

A source URL alone does not prove freshness. Record the relevant date or
version when available.

## Fact statuses

### Verified

Use only when a source directly supports the claim. Include an exact file,
section, record, or URL reference.

### Inferred

Use only when the conclusion follows from supplied evidence. State the
inference and its rationale. Do not rewrite it as a verified marketing claim.

### Placeholder

Use for internal layout or workflow testing only. Mark it visibly and record in
`replacement` what must replace it and who supplies it.

A claim that a draft or note makes without a source is not a placeholder: it
is prohibited until supported or approved, or it is listed as missing.

### Prohibited

Use for:

- known false statements;
- fabricated social proof;
- expired prices or capabilities;
- private or unapproved customer information;
- speculative roadmap represented as current functionality;
- claims a draft or note makes without a source, until a source or an approval
  arrives;
- claims the user explicitly forbids.

## Contradictions

Do not silently select the most convenient source. Record both statements and
identify the authority needed to resolve them. When both statements are facts,
link them so the conflict can be traced:

```json
{
  "summary": "The sales deck says $29 per month; the current product page says $39.",
  "facts": ["F-010", "F-011"],
  "resolution": "The pricing owner confirms the current price and its effective date."
}
```

The object form is shown here rather than in the bundled example because the
example's sources do not contradict each other. Plain text remains valid for a
conflict that is not yet split into facts.

A listed contradiction is unresolved. Keep its facts out of `safe_claims`; the
validator warns when a linked fact is listed there. When the authority settles
the conflict, record the outcome in the facts, for example by marking an
expired price `prohibited`, and remove the entry.

## Task orientation

Hand task-oriented organization of the content to `plan-structure` when that
skill is installed; otherwise record it as a follow-up.

## Safe writing

A safe claim can still be concise. Provenance does not require displaying a
citation beside every sentence, but the working inventory must preserve where
the claim came from.
