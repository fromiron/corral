# Reconcile the original intent

Read this file when a result is late, missing, disputed or appears twice.

## Decide what the response means

Match the operation and endpoint, response details, consistency guarantee
and API contract before acting on a status. Separate the original write
from lookups about it. The following examples depend on those contracts.

| Evidence | What to check next |
|---|---|
| Rename rejected with 409 and a definitive revision mismatch | Stop pending confirmation. Read the latest title, retain the unsaved name and require explicit resolution. Replacing the original precondition with the latest revision silently discards the competing edit. |
| Receipt lookup returns 404 after a locally blocked first send | Check whether the service guarantees non-acceptance and safe retry for that identity. Only under that guarantee test retry with the **same** logical ID and unchanged intent. Count effects after recovery. |
| Target lookup returns 404 and the contract confirms deletion | End recovery for that target. Preserve the draft and explain the missing target. Never recreate it implicitly. |
| Receipt is absent from a lagging replica, expired or unavailable | Keep the outcome unknown. Check the authoritative operation history by original identity, including terminal jobs. Do not start a replacement. |
| Operation accepted but the following read fails | Keep the receipt. Retry only the read within the bound. Acknowledgement does not necessarily establish completion. |

## Check reconciliation in the UI

- Tie status to object, operation and draft generation. A late reply can
  settle an earlier version while a newer edit remains dirty. Roll back
  only the affected optimistic change and preserve subsequent edits.
- Compare the order of events at the service with the order visible to
  the user. A cancellation request can lose its reply even when cancellation
  won. Resolve the outcome from the original operation where possible.
- Count writes, read-only lookups and business effects independently. Two
  transport attempts with one stable effect ID can represent one effect.
  Repeated snapshots of the same receipt do not add effects. Two writes
  that set the same value can also look like one change. If the evidence
  cannot distinguish those possibilities, name the missing record.
- At the deadline, present a truthful status and the next safe action.
  Read-only status or history lookup may still be useful after active polling
  has stopped. Avoid both an endless spinner and a fabricated success.
