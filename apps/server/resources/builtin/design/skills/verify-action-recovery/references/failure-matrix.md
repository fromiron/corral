# Choose a fault boundary

Read this file for an experiment or a coverage review. Change one relevant
condition at a time. Begin with a known state and a local, synthetic target.
Keep each trace tied to its original user intent.

| Boundary | Intervention or supplied event order | Invariant and discriminating evidence |
|---|---|---|
| Before submission | Reject the first matching request locally before forwarding. | The service never receives that attempt. Confirm zero effects in the scoped ledger and retained input before considering safe retry. |
| After durable effect | Forward once, capture the service response and hide it from the client. Include a job that finishes before lookup. | Recover by original identity. Expect one recorded effect across recovery, including any permitted retry. An empty active list does not exclude a completed job. |
| Definitive rejection | Have a second editor commit a competing revision, or remove a synthetic target in setup. | Verify the rejection under the contract, end pending confirmation, refresh current state and retain the local draft. |
| Cancel races execution | In separate trials let confirmed cancellation win, then let execution win. Hide a cancellation reply in a bounded variant. | A confirmed cancellation stays cancelled. If execution won, show the real outcome. If unclear, reconcile both events against the original operation before the deadline. |
| Leave during save | Switch from A to B before releasing A's reply, edit B, then return to A. | A owns the result, recovery controls and any newer A draft. B keeps its own input and receives no A feedback. |
| Retry accepted, refresh fails | After an explicitly safe retry, let only the following read fail. | Bind follow-up input to the accepted operation, stop stale loading and offer a read-only refresh. Do not resubmit to refresh. |
| Repeated activation or stale result | Activate twice, issue competing Start and Remove actions, or edit while a previous save is held. | Check mutual exclusion under the contract, distinct effect count, late response ownership and the newest input. |

## Keep the harness from creating the failure

- Choose a bound for attempts, elapsed time, side effects and held work.
  Distinguish the test's intentional user retry from network retries.
  Inspect any automatic retries in the harness before forwarding a write.
- Intercept only the intended method, target and logical operation. Keep
  unrelated traffic within the local sandbox. If a safe match is impossible,
  use a supplied trace or describe the missing experiment.
- A before-send block consumes the request without forwarding. For response
  loss, mark the forward as consumed before starting it. After it starts,
  even a timeout leaves the outcome uncertain. Settle the client side
  from the captured response or a simulated failure. Never call a fallback
  that would send the request again.
- In a finally path, settle held work without another write, remove the
  interception and restore isolated test state. Record incomplete cleanup.

A stubbed service establishes only its modeled behavior. A browser log can
establish that the client attempted a request. Neither alone proves a real
service committed exactly once.
