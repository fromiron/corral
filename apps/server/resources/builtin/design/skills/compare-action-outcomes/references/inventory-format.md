# Call inventory

Read this when you have many call sites or need reproducible counts across
screens. For a short audit, use the same columns and grouping rules in a table.

## Prepare one revision

Start with [the example](../assets/inventory-example.json). Supply a UTF-8 JSON
object with a `revision` string and a `calls` array. Use your existing parser or
trace calls manually. Resolve aliases and re-exports before grouping. Use stable,
case-sensitive IDs unique within the revision and omit private data. Use only
the listed fields. Strings must be nonempty with no surrounding whitespace.

| Call field | Meaning |
| --- | --- |
| `definition_id` | Canonical declaration, such as a module and symbol. Keep same-name declarations in different modules separate. |
| `call_site_id` | Source location of the call. Reuse its ID when the same call appears on several screens. |
| `screen_id` | One screen hosting the call. Record a row for each screen. |
| `action` | One operation under comparison, such as `save` or `cancel`. |
| `exercised_scenario_ids` | Array of scenario IDs actually exercised here. Use the same ID for the same conditions across screens. Use `[]` for known untested, and `null` or omit the field for unknown. Keep planned cases out. |
| `unresolved_reason` | Explain any unresolved link, such as a dynamic slot. Required if any of the first four fields is missing or `null`. Omit for resolved calls. |

## Group and count

From the skill directory, run the optional offline helper with Python 3.9+.

```sh
python scripts/group_inventory.py assets/inventory-example.json
```

The helper prints JSON to stdout. Invalid input produces a diagnostic on
stderr and a nonzero exit status. Without Python, apply these rules manually.

1. Keep each row with a reason in `unresolved`, retaining known fields. Leave
   missing values as `null`. Never join rows through an unknown ID.
2. Group resolved rows by `definition_id` and `action`. In each group's `calls`,
   combine repeated site and screen pairs by taking the union of supplied
   scenario lists. Keep `null` if no list was supplied for that pair. Sort groups,
   pairs and scenario IDs for repeatable output.
3. Report `counts` as **measured** distinct known IDs in each category over
   all rows, including known fields on unresolved rows. Zero scenario IDs means
   zero documented scenarios. Execution can still be **unknown**. The counts
   cannot establish coverage, successful runs or equivalent outcomes.

In the example the first two rows trace the same board call directly and
through an alias. They contribute one call site and two scenarios. The editor
reuses that site with unknown execution. The dynamic slot contributes a site
but no definition. The result has 2 definitions, 4 call sites, 3 screens,
2 exercised scenarios, 3 groups and 1 unresolved row.
