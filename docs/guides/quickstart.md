# Quickstart

This guide follows one change through Corral: connect a model, set up a worktree, decide in a meeting, hand the decision to a Crew, steer the run, read its Brief and open a pull request. Install Corral first: [Download](../../README.md#download) lists the builds, and [Build from source](../../README.md#build-from-source) covers running it from a checkout. The current release, `0.0.1-alpha.1`, predates the blind rounds, whiteboard, Crew plan, `Accept edits & checks`, round forks, Brief, shared config, harness proposals and replay used below, so build from source to follow every step. The words Crew, Worktree, Reins and Brief are explained in the [README](../../README.md#terms).

## 1. Connect a model

1. Open **Settings → Models**.
2. On the **Connections** tab, choose **Add connection**.
3. Sign in with a subscription, enter an API key, or add an OpenAI-compatible endpoint.

[Model connections](models.md) explains each method and where credentials are stored. A meeting works best with models from more than one provider, so connect two if you can.

The same tab lists **External agents**, such as Codex ACP, that speak the Agent Client Protocol. **Add external agent** registers one and checks it without a model request. They run only on Linux with bubblewrap, without network access, and stay read-only; the [README](../../README.md#known-limits) lists what that rules out.

## 2. Start a conversation

Choose **New conversation** and type a request. A conversation needs no team, template or folder first.

To work as a team, open **Library → Templates** and start a conversation from a template. **Build and break** builds the change, tries it in a browser preview the way a user would, and fixes what broke, for up to three rounds.

## 3. Let runs change files

Corral's file tools change files only in a worktree. Without one, the agent can read a linked and trusted source folder, but its file tools do not change it.

1. In the conversation's **Changes** tab, choose **Set up a worktree**. The setup view shows one next step at a time.
2. **Link the source folder.** Choose **Open Folders & tools**, pick the project's folder (**Choose folder…** in the desktop app, or type its path in the browser), then choose **Link folder**. A worktree needs a Git repository, and Git must be installed.
3. **Trust the folder.** Turn on **Trust this repository** in the same settings; the setup view's **Open trust settings** leads there. Trust lets a conversation read the folder and run commands in it on this computer. It is not isolation, so trust only code you would run yourself.
4. **Make the worktree.** Choose **Make a worktree from** *commit*. The worktree starts from that commit; uncommitted changes in the source folder are not included. Once the folder is linked and trusted, sending a request with **Where the run works** on **Worktree** also makes it for you.

A folder that is not a Git repository can still be linked and trusted, so a conversation can read it and run commands, but it cannot hold a worktree.

If the repository has a `.corral/` folder, the same **Folders & tools** settings show it under **Shared config**. Choose **Review and trust**, read the Crews, skills, checks and scenarios it declares and the commands they run, then choose **Trust this version**. Trusting runs nothing: each check or scenario still needs its own launch trust, and a later change to the folder asks for a new review.

## 4. Decide in a meeting

1. Open the project's menu in the sidebar, or the command palette, and choose **New meeting**. Give each participant a model, choose a **Secretary model**, then choose **Create meeting**.
2. Turn on **Blind round** in the message box and send the question. Every participant answers at once without seeing the others, and the answers appear together. In a linked and trusted folder, participants can list and read files before they answer; each answer shows the files it read.
3. Choose **Ask secretary for a plan**. The whiteboard sorts the minutes into issues, participant positions, agreements, remaining dissent, unverified facts and a decision candidate.
4. Work the cards from each card's menu, its context menu, or the bar that appears when you check cards: **Pin passage**, **Group as alternatives**, **Ask for a challenge**, **Adopt as…** or **Reject**. A challenge sends the chosen card to the participants you pick as a new round.
5. On the decision candidate, choose **Review and adopt**, check the draft, then choose **Adopt decision**. The decision is saved as the next version (Decision v1, v2…), and each adopted line keeps its link to the card it came from.

## 5. Hand off and shape the Crew plan

1. Choose **Hand off to work** on the adopted decision. Pick a **Target conversation** or **Create new conversation**.
2. Adjust the **Crew plan**: the **Pattern**, the **Included steps**, a **Model per step**, **Review rounds**, **Ask me before finishing**, **Breakpoints**, **Use Outrider** and a **Proof scenario**. A plan takes up to 6 completion criteria of up to 200 characters; when the decision has more, choose which ones go in. A choice that does not fit names what to change and keeps the last valid plan.
3. Choose **Hand off and start** to start the run, or **Hand off as draft** to leave it waiting in the target conversation.

A conversation with completion criteria shows the same **Crew plan** as a panel tab; **Use this plan** applies it there. To change a saved Crew's steps by hand, open it in the Library and choose **Edit flow**.

**Permissions**, in the handoff and in a conversation's message box, sets what a run may do without asking. **Accept edits & checks** lets it edit files, run the project's trusted registered checks and use this conversation's worktree preview; any other command still asks.

## 6. Steer the run

While a run is going, open the activity bar above the message box to reach its Reins: pause, resume or **Stop the run**. A message you send while a step is running can **Join** that step, **Interrupt** it, or wait as the **Next request**. A step with a breakpoint stops before it starts; read its input, change its settings if needed, and continue.

When a finished Crew run went wrong partway, choose **Run again from here** on a step, or **Fork from Round *n* (files from then)** on a loop round. Corral opens a sub-session with the files of that moment and leaves the original as it was, so you can compare the two. When the comparison shows that a role's instructions changed, **Propose this change for *role*** drafts that role's new instructions as a harness change, with no model call.

## 7. Read the Brief

When a run settles, the conversation shows the latest review verdict and any newly failing checks; choose **Open Brief**. The Brief, in the **Changes** tab, compares the worktree's starting commit (Base) with its current files (Head):

- **Completion criteria** list the review and challenge findings for each criterion and the checks those findings cite. A criterion from a meeting links back to its card, or to the first dissent card while dissent remains.
- **Checks** compare each registered check's latest result on Base and Head, new failures first.
- **Visual comparison** needs a visual scenario registered for the project; without one, it says so. **Capture pair** starts Base and Head in disposable copies and captures both in a real browser; compare them with **Curtain**, **Side by side** or **Pixel diff**.

Each block shows its source: **Observed** with the tree it was checked against, **Stale** if the files changed since, or **Agent summary** for a model's own account.

To read the Brief alone in a narrow window, choose **Copy link to Brief** from the **Changes** tab's menu and open the link.

On a criterion's findings, **Propose an update from these findings** drafts a harness change with no model call and shows it as a diff: to the worktree's `AGENTS.md` or a shared skill's file, or as a new version of a Library skill or a saved Crew. **Save as regression eval** keeps the case in the worktree's `.corral/evals/` folder, marked *not run*. A delivered Reins instruction offers the same two actions.

## 8. Keep the changes and open a pull request

The **Changes** tab shows what the run changed in the worktree. Its Git view commits in the worktree, puts the commits on a branch and pushes it. A pull request line in the same tab then opens a pull request through your signed-in GitHub CLI (`gh`). The server writes its `## Testing`, `## Decision` and `## Proof Brief` sections from the records for the commit you push, and refuses to open it if the branch on GitHub has moved. Pull requests work only with repositories on github.com.

To attach the Brief's capture pairs as well, choose a destination under **Captures in pull requests** in **Settings › Project › Folders & tools**. It is off by default and can use a dedicated branch of the same GitHub repository or another GitHub repository, uploading through `gh`. The pull request dialog then shows the pairs, where they go and whether that repository is public; clear its box to open the pull request without them.

## 9. Share a replay

On a finished run, choose **Export replay** to save a public record of it on this computer. It leaves out request bodies, your messages, local paths and credentials. **Open a replay file** in the command palette opens a record at `/replay` with no server or model, where you can step through its events.

Without a connected model, a project's empty conversation list offers **Explore a recorded sample**: a scripted run from a meeting decision to its Brief, recorded without a model.
