# Quickstart

Start with one model and one request. This guide follows a checkout bug from a conversation to the changed files, checks and [Brief](../../README.md#terms). You can stop after review or open a pull request.

[Download Corral](../../README.md#download) or [build from source](../../README.md#build-from-source). The desktop app includes its local runtime. From a checkout, use `pnpm dev --live` for a connected model. Plain `pnpm dev` runs a simulation. For a tour without a model, choose **See the demo without a model** on the first screen.

## 1. Connect a model

Open **Settings → Models → Connections → Add provider**. Sign in with a supported subscription, enter an API key or add an OpenAI-compatible endpoint. [Model connections](models.md) covers the options and where credentials are stored. Live requests may incur charges.

You can also register an [ACP agent](../specs/features/acp-adapter.md) through **Add provider**. Choose it in the composer to handle the conversation. If you enable independent review, select a separate review model that Corral can restrict to read-only access. It runs on the host with its own tools, isolation and approval policies. It may write files and reach outside the worktree. Corral adds no sandbox and handles supported permission requests only when the agent sends them. It distinguishes reported activity from file changes observed through snapshots. Internal model requests and full context remain unobserved. See [Known limits](../../README.md#known-limits).

## 2. Start a conversation

Choose **New conversation**, select your model and draft a request. You can start without a meeting or folder. For example, in a project with a checkout form, try this request.

> A failed payment shows the same error twice. Remove duplicates, keep distinct errors in order, and add a regression test.

For a question that needs no files, go straight to [sending the request](#4-send-the-request). For this example, set up a worktree first.

## 3. Link the folder and choose a worktree

1. Open **Settings** and select your project under **Project**. Choose its source folder (**Choose folder…** on desktop or enter the path in the browser) and choose **Link folder**.
2. Back in the conversation, choose **Worktree** under **Where the next request runs**. Sending the request creates the worktree. To create it first, open **Changes → Set up a worktree** and choose **Make a worktree from** the displayed commit.
3. Check the starting commit. A worktree requires a Git repository and leaves out uncommitted edits by default. To bring those edits along, choose **Source HEAD + uncommitted changes** when available. **Source folder** lets the run work directly in the linked folder, including a non-Git folder. In that mode, managed file tools only read files, but commands can change the source folder. Neither option is an OS sandbox.

If the repository has a `.corral/` folder, **Shared config** on the same page lets you inspect its skills, checks and scenarios. Choose **Review and trust**, read the definitions and commands, then choose **Trust this version** only if you trust them. This runs nothing. A changed configuration needs a new review.

## 4. Send the request

Check **Permissions** in the composer before you choose **Send**. For managed runs, **Accept edits & checks** allows file edits, registered project checks and this conversation's worktree preview. Other commands still ask. Review the project commands before allowing them.

Watch progress above the composer. Send a message to the agent while it works. For example, “Check the payment retry path first.” To queue a separate request for later, use **Alt+Enter**. Use **Stop** to end the current work.

## 5. Inspect changes, checks and the Brief

Choose **Review changes** under the answer. The changes open in the side panel, with each file's diff in place. In the checkout example, check that the implementation keeps distinct errors in order and that the test covers both duplicates and distinct messages.

To come back later, use **Show or hide the panel** and choose **Changes** from the empty panel or the **+** menu. The panel lists the files first and their **Evidence** below.

- Check the comparison scope above the files to distinguish this run from the whole conversation.
- **Checks** lets you run a registered check and read its output. If the tree changed after a check, run it again before relying on the result. **Check records** in the **⋯** menu keeps the earlier ones.
- Evidence compares the starting tree (Base) with the current working tree (Head). When a check fails after a run, Corral runs it on Base too, so you can tell a new failure from an old one. **Observed** identifies a tree Corral checked, **Stale** marks earlier evidence and **Agent summary** identifies the agent's account.
- **Completion criteria** link to review findings and the checks they cite. A criterion from a meeting links back to its card or remaining dissent.
- For a registered visual scenario, choose **Capture pair** to capture both trees in disposable copies. Compare them with **Curtain**, **Side by side** or **Pixel diff**.

If you want to test alternatives from the same starting point, choose **Compare models** before you send the request.

## 6. Keep the changes or open a pull request

Review the plan before applying worktree changes to the source folder. To share a branch instead, open **Git** from the **⋯** menu of **Changes** to commit in the worktree and push the branch. For a github.com repository, sign in with GitHub CLI (`gh`) and open a pull request from **Changes**.

Choose the target branch under **Base** and review the draft before submitting. The [pull request settings](../specs/features/pull-requests.md#pr에-싣는-것) control the evidence sections, including `## Testing` and `## Proof Brief`. Work handed off from a meeting can also include `## Decision`. Corral refuses to open the pull request if the remote head has moved.

Capture uploads are off by default. In **Settings**, select your project and find **Pull requests → Captures in pull requests**. There, choose a dedicated branch in the same repository or another GitHub repository. Check the pairs, destination and visibility in the dialog. Clear the attachment checkbox to open the pull request without uploading images.

### Review a linked pull request

Open **Session details** and choose the PR number. In **Code**, select a file to see its diff. In this simulated PR, `logo.png` accounts for the binary warning. Both text files are still reviewable. **Add comment** saves a local review note on the matching author worktree.

![The PR Code view shows the checkout fix and Add comment below a file list that includes a binary image.](../assets/quickstart/pr-code.png)

Returning to a saved file link restores the selection even when the file is on a later page. If the file is missing, choose **Back to changed files** to review the current list.

## Optional plans, advice and meetings

### Plan or ask for a second opinion

1. Try `/plan Investigate the payment retry path and propose a fix.` Once you have read the plan, ask the agent to implement it in the same conversation.
2. If you turn on **Advisor**, the agent can ask for help when it needs another opinion. A consultation can incur model charges.
3. For feedback on a finished answer, choose **Review once** and select a model. Read its feedback below your answer. Choose **Apply advice in a new request** to edit the follow-up before sending it.

### Decide in a meeting

1. Open the project's menu in the sidebar, or the command palette, and choose **New meeting**. Pick a team or the participants, check their models and the **Secretary model**, then choose **Create meeting**.
2. Send your question. The meeting picks who answers. To pick yourself, press a participant sitting behind the message box, write `@name`, or use the **To** button. In a linked folder, participants can list and read files before they answer. Each answer shows the files it read.
3. Choose **To → Answer apart** for independent opinions. Every participant answers at once without seeing the others, and the answers appear together.
4. The secretary keeps **Decisions** beside the conversation up to date. Under **To decide**, pick one of the options or write your own. Under **To check**, rule on disagreements and unverified facts. Everything you settled is under **Decided**, and you can undo it there. For the full minutes, choose **Take notes now** from the panel's menu.

### Hand off the decision

1. Choose **Hand off to work** at the bottom of the decisions. You can hand off while decisions are still open.
2. Check the task, the completion criteria and the model. The details hold the target conversation, the permissions and **Hand off as draft**.
3. Choose **Start** to begin the work in a new conversation.

Review **Permissions** in the handoff before starting.

To try a different approach, start a new request from the result. The original run and evidence stay intact.

## Optional follow-up

Use **Trace → Request history** to inspect an earlier request. Select **Events**, open an event and choose **View the run at this step** to see the recorded state. The current draft and running task are unchanged.

Select a tool call to inspect its reported input and output. **Back to current work** takes you to the active request.
