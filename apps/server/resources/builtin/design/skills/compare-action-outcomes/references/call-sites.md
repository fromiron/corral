# Trace a shared action

Read this file for project scans, wrappers or uncertain state ownership.

## From a visible action to its owner

1. Start at a real entry point. Identify the definition behind the control
   and its stable symbol or declaration location. Resolve aliases, barrel
   exports and lazy imports. Follow wrappers, slots, children passed as
   functions and controls inserted by a parent or portal. Check the final
   props after defaults, spreads and overrides.
2. Find other uses of that definition. Prefer the project's existing symbol
   index, parser or compiler when available. Treat text matches as leads.
   Keep same-named declarations distinct. List computed registries or
   dynamic routes that remain unresolved. Do not install a compiler or
   assume that a search found all uses.
3. At each use, trace the callback through parent handlers, event propagation,
   reducers or stores, effects, requests and local cleanup. Note where the
   displayed revision is captured and what value is sent. Track work that
   runs when a parent closes the dialog or unmounts the view.
4. Map calls to actual screens and reachable states. One call may render in
   several routes. Several calls can belong to one screen. A test, story
   or icon reference is not automatically a live control. Keep separate
   counts and name inclusions, exclusions and unresolved edges.

## Decide which effects to compare

| Evidence | Handling |
|---|---|
| Same action, same object, different parent callbacks | Follow both callbacks to the user's final result. |
| Documented read-only mode disables editing | Exclude editing in that mode. Compare shared actions such as closing or copying. |
| A parent owns expansion in one view | Compare displayed state, keyboard path, focus and persistence. Ownership alone does not establish drift. |
| Both controls say Remove, one detaches a link and one deletes the object | Check the intended targets and disclosures before pairing. Flag misleading affordances separately. |
| Conflicting tests expect different outcomes | Identify which requirement each test covers. Record the conflict and an experiment that would discriminate the behaviors. |

For a broad scan, choose comparable pairs that cover distinct behavior paths
and risks. State what remains unsampled. A count of identical call sites cannot
establish that all parent contexts behave alike.
