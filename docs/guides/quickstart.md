# Quickstart

Start with one model and one request. Follow a checkout bug from a conversation to the changed files, checks and [Brief](../specs/features/proof-brief.md). You can stop after review or open a pull request.

[Download Corral](../../README.md#download) or [build from source](../../README.md#build-from-source). The desktop app includes its local runtime. From a checkout, use `pnpm dev --live` for a connected model. Plain `pnpm dev` runs a simulation. Append `/demo` to the printed address to open the examples.

For a tour without a model, choose **See the demo without a model** on the first screen. **Run example** follows a sign-in fix in a conversation. **View a finished example** opens a simulated Brief. Compare how sign-out worked before and after the edit. Select a source line in the flow to see the change in code. Expand **Check log** to see the earlier failure and the passing result. Choose **Change the example file** to see why the earlier result is stale, then **Check again** to check the new version. **Start over** restores the example. These steps run in memory and leave your files untouched.

## 1. Connect a model

In an empty project, choose **Connect a model** next to your draft. You can also open **Settings → Models → Connections → Add provider**. Sign in with a supported subscription, enter an API key or add an OpenAI-compatible endpoint. [Model connections](models.md) covers the options and where credentials are stored. Live requests may incur charges.

If a supported agent is on your PATH, the first request offers up to two shortcuts and puts the rest under **More**. Corral looks for the executables without starting them. Select one, review the command and permissions, then choose **Add and use**. Your draft stays in place. This does not send it.

If you choose an [external ACP agent](../specs/llm-runtime.md), check its command and permissions first. The agent runs on the host with its own tools. It may write outside the worktree. Corral adds no sandbox and handles only permission requests the agent sends. It can compare file snapshots and show reported actions, but cannot observe the agent’s internal model requests or full context. For independent review, select a separate model that Corral can restrict to read-only access.

## 2. Start a conversation

Choose **New conversation**, select your model and draft a request. You can start without a meeting or folder. For example, in a project with a checkout form, try this request.

> A failed payment shows the same error twice. Remove duplicates, keep distinct errors in order, and add a regression test.

If you need no files, skip to [sending the request](#4-send-the-request). For this example, choose where the agent will work.

## 3. Link the folder and choose a worktree

1. Choose **Link folder** beside your first draft in an empty project, or open **Settings** and select your project under **Project**. Choose its source folder (**Choose folder…** on desktop or enter the path in the browser) and choose **Link folder**.
2. Back in the conversation, choose **Worktree** under **Where the next request runs**. Linking the folder alone leaves the source untouched. Sending creates the worktree. To create it first, open **Changes → Set up a worktree** and choose **Make a worktree from** the displayed commit.
3. Check the starting commit. A worktree requires a Git repository and leaves out uncommitted edits by default. To bring those edits along, choose **Source HEAD + uncommitted changes** when available. **Source folder** lets the run work directly in the linked folder, including a non-Git folder. In that mode, managed file tools only read files, but commands can change the source folder. Neither option is an OS sandbox.

To include instructions with Native Pi work, open **Project instruction file** in the project settings. Choose the root `AGENTS.md` or `CLAUDE.md`, read the preview and choose **Trust and use this version**. The default is **Off**. A changed file stays out of requests until you review and trust it again. [Project instructions](../specs/harness-contract.md#프로젝트-지침) grant no permissions.

If the repository has a `.corral/` folder, **Shared config** on the same page lets you inspect its skills, checks and scenarios. Choose **Review and trust**, read the definitions and commands, then choose **Trust this version** only if you trust them. This runs nothing. A changed configuration needs a new review.

## 4. Send the request

Check **Permissions** in the composer before you choose **Send**. For managed runs, **Accept edits & checks** allows file edits, registered project checks and this conversation's worktree preview. Other commands still ask. Review the project commands before allowing them.

Watch progress above the composer. To steer the current request, select **Send to → Add to this work** and send a message such as “Check the payment retry path first.” Use **Alt+Enter** to queue a separate request or **Stop** to end the current work. If Studio cannot save your model or permission choice, check the draft and send again after resolving the error.

## 5. Inspect changes, checks and the Brief

Choose **Review changes** under the answer. The changes open in the side panel, with each file's diff in place. In the checkout example, check that the implementation keeps distinct errors in order and that the test covers both duplicates and distinct messages.

Choose **View Brief** under the answer. Look for the change in the checkout screen, a flow diagram or an excerpt of the edited code. If a step links to a source line, open it to see the code from that comparison. **View code** opens the file diff. **Brief · Guide** opens a saved guide. On an older answer, choose **Run evidence** for the version recorded at the time.

For the conversation’s Brief, use the top bar, type `/brief` or press `Ctrl+Alt+E` (`⌘+⌥+E` on Mac). A linked pull request opens its own Brief. For a read-only view of the current worktree, open **Changes → ⋯ → Open reading view**. A copied link opens the Brief in the same local workspace.

If you have no registered checks, look for suggested checks after your first successful edit. Review the draft commands in project settings. You can discard them or save the ones you want. Opening a draft neither installs dependencies nor runs a check. Completion criteria you add now apply to the next request.

- Check the comparison scope above the files to distinguish this run from the whole conversation.
- **Checks** lets you run a registered check and read its output. If the tree changed after a check, run it again before relying on the result. **Check records** in the **⋯** menu keeps the earlier ones.
- The Brief shows check results, evidence sources and your review decision separately. Evidence compares the starting tree (Base) with the current working tree (Head). When a background check fails on a changed Head, Corral schedules the same check on Base. Confirm that both results are available before deciding whether a failure is new. **Observed** identifies a tree Corral checked, **Stale** marks earlier evidence and **Agent summary** identifies the agent's account.
- **Completion criteria** link to review findings and the checks they cite. A criterion from a meeting links back to its card or remaining dissent.
- To compare a page, choose **Capture screens** or **New capture**. Check the proposed command and path, for example `/checkout`. Pick screen sizes and themes. For just the order total, enter its CSS selector and choose the interaction state. Review any preparation step and run only commands you trust. **Run and capture** starts temporary copies of both versions. Saving the scenario is optional.
- Reopening the Brief reuses the captured images. Compare them with **Curtain** or **Side by side**, or use **Pixel diff** when the images have equal dimensions. You can run a saved scenario again from its comparison.

If you want to test alternatives from the same starting point, choose **Compare models** before you send the request.

## 6. Keep the changes or open a pull request

Review the plan before applying worktree changes to the source folder. To share a branch instead, open **Git** from the **⋯** menu of **Changes** to commit in the worktree and push the branch. For a github.com repository, sign in with GitHub CLI (`gh`) and open a pull request from **Changes**.

Choose the target branch under **Base** and review the draft before submitting. The [pull request settings](../specs/features/pull-requests.md) control the evidence sections, including `## Testing` and `## Proof Brief`. Work handed off from a meeting can also include `## Decision`. Corral refuses to open the pull request if the remote head has moved.

Capture uploads are off by default. In **Settings**, select your project and find **Pull requests → Captures in pull requests**. There, choose a dedicated branch in the same repository or another GitHub repository. Check the pairs, destination and visibility in the dialog. Clear the attachment checkbox to open the pull request without uploading images.

### Review a linked pull request

Open **Session details** and choose the PR number. In **Code**, select a file to see its diff. The example below shows a binary warning for `logo.png`. Both text files are still reviewable. **Add comment** saves a local review note on the matching author worktree.

![The PR Code view shows the checkout fix and Add comment below a file list that includes a binary image.](../assets/quickstart/pr-code.png)

Returning to a saved file link restores the selection even when the file is on a later page. If the file is missing, choose **Back to changed files** to review the current list.

## Optional plans, advice and meetings

### Plan or ask for a second opinion

1. Try `/plan Investigate the payment retry path and propose a fix.` Once you have read the plan, ask the agent to implement it in the same conversation.
2. If you turn on **Advisor**, the agent can ask for help when it needs another opinion. A consultation can incur model charges.
3. For feedback on a finished answer, choose **Review once** and select a model. Read its feedback below your answer. Choose **Apply advice in a new request** to edit the follow-up before sending it.

### Decide in a meeting

1. Open the project's menu in the sidebar, or the command palette, and choose **New meeting**. Pick a team or the participants, check their models and the **Secretary model**, then choose **Create meeting**.
2. Send your question. The meeting picks who answers. To choose who answers, select a participant next to the message box, type `@name` or use **To**. In a linked folder, participants can list and read files before they answer. Each answer shows the files it read.
3. Choose **To → Answer apart** for independent opinions. Every participant answers at once without seeing the others, and the answers appear together.
4. The secretary keeps **Decisions** beside the conversation up to date. Under **To decide**, pick one of the options or write your own. Under **To check**, rule on disagreements and unverified facts. Everything you settled is under **Decided**, and you can undo it there. For the full minutes, choose **Take notes now** from the panel's menu.

### Hand off the decision

1. Choose **Hand off to work** at the bottom of the decisions. You can hand off while decisions are still open.
2. Check the task, completion criteria and model. Expand the details to review the target conversation and **Permissions**.
3. Choose **Hand off as draft** to save without starting, or **Start** to begin work in the selected conversation.

To try a different approach, start a new request from the result. The original run and evidence stay intact.

## Optional follow-up

Use **Trace → Request history** to inspect an earlier request. Select **More → Events**, open an event and choose **View the run at this step** to see the recorded state. The current draft and running task are unchanged.

Select a tool call to inspect its reported input and output. **Back to current work** takes you to the active request.
