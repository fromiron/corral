# Compare outcomes under matched conditions

Read this file when choosing or interpreting trials. Select only the rows
that can distinguish the relevant outcomes. Run on reset synthetic data
or compare a supplied trace with the same starting conditions.

| Question | Paired check | What to keep |
|---|---|---|
| Can stale edits overwrite a new value? | Open each editor at v1. Have another tab commit v2 before saving the open draft. Compare the submitted precondition, server result and read-back. | The version originally shown, the competing value and the local draft until the user explicitly resolves the conflict. |
| Does Close discard work? | Change a draft, then try Cancel, Escape, close control and navigation in separate trials. Repeat relevant paths during a delayed save and after rejection. Reopen the object. | The draft, error and available next action. An absent dialog alone says nothing about retained input. |
| Does consent trigger extra work? | Observe follow-on requests at a stub boundary after consent, cancellation and failure. Compare consent alone with explicitly choosing to run. | Count requests separately from executions. Never launch a real command. |
| Does the pointer hit the intended control? | At the failing viewport use a real pointer at the visible center. Record the hit target, propagation and resulting view. Compare keyboard activation. | A keyboard success can coexist with a pointer failure. Direct event dispatch bypasses hit testing. |
| Does the interaction preserve editing? | Compare caret and selection, Enter during IME composition, disabled reasons, focus on failure and return after dismissal. | Actual text and focus destination after the parent has settled. |

Record the first divergence and final user-visible consequence separately.
For example, a header might re-read the latest revision immediately before
saving, while the sidebar submits the revision seen on opening. Both can
show the same dialog. A successful response in the first path can mean the
other tab's title was lost. A source-only review should identify the suspect
revision read and request the paired write and read-back trace.
