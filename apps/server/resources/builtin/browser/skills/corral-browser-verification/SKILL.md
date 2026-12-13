---
name: corral-browser-verification
description: Verify local changes with an owned browser fixture or a managed service preview. Use for browser assertions and for manual sign-in handoff on a trusted local app.
compatibility: Designed for Corral.
---

Use only the browser tools provided for this execution. Report missing capabilities. Never install a browser, attach a personal profile, enable native permissions or substitute shell, evaluation or arbitrary code.

1. Check the intended local service, tree and acceptance criteria. A registered fixture is anonymous. Stay on its exact origin. A managed service uses its own preview lease.
2. For manual login or MFA, let the person take control of the managed desktop preview and use a test account. Never ask for login values, read cookies, type secrets, inspect storage or record the login screen. The person may explicitly save selected test sign-in data for a local Proof Brief scenario. After Return control, request a fresh browser_snapshot and use the new epoch and snapshot reference. Never reuse a pre-handoff observation.
3. On an anonymous fixture, navigate to the registered origin and call browser_snapshot. Use observed accessible names and targets. Assert readiness with browser_verify_element_visible or browser_verify_text_visible. A listening port, sleep or network idle alone cannot establish readiness.
4. Perform the requested action and assert the expected result. Keep failed assertions in the report. Only capture relevant anonymous UI using the owned output location. Do not supply filenames, upload files, or publish signed-in content.
5. Report the workflow, tree, assertions, observed outcome and limitations without credentials or private page data. Live preview observations are separate from the person's Base and Head comparison. Only the person starts a signed-in Proof Brief capture.
6. Leave cancellation and process cleanup to Corral. HTTP, redirect and WebSocket restrictions do not provide operating-system isolation.
