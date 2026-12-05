# Quickstart

This guide takes you from a fresh install to a team run that changes files in a worktree. Install Corral first: [Download](../../README.md#download) lists the builds, and [Build from source](../../README.md#build-from-source) covers running it from a checkout. The words Crew, Worktree and Reins are explained in the [README](../../README.md#terms).

## 1. Connect a model

1. Open **Settings → Models**.
2. On the **Connections** tab, choose **Add connection**.
3. Sign in with a subscription, enter an API key, or add an OpenAI-compatible endpoint.

[Model connections](models.md) explains each method and where credentials are stored.

## 2. Start a conversation

Choose **New conversation** and type a request. A conversation needs no team, template or folder first.

To work as a team, open **Library → Templates** and start a conversation from a template.

## 3. Let runs change files

Corral's file tools change files only in a worktree. Without one, the agent can read a linked and trusted source folder, but its file tools do not change it.

1. In the conversation's **Changes** tab, choose **Set up a worktree**. The setup view shows one next step at a time.
2. **Link the source folder.** Choose **Open Folders & tools**, pick the project's folder (**Choose folder…** in the desktop app, or type its path in the browser), then choose **Link folder**. A worktree needs a Git repository, and Git must be installed.
3. **Trust the folder.** Turn on **Trust this repository** in the same settings; the setup view's **Open trust settings** leads there. Trust lets a conversation read the folder and run commands in it on this computer. It is not isolation, so trust only code you would run yourself.
4. **Make the worktree.** Choose **Make a worktree from** *commit*. The worktree starts from that commit; uncommitted changes in the source folder are not included. Once the folder is linked and trusted, sending a request with **Where the run works** on **Worktree** also makes it for you.

A folder that is not a Git repository can still be linked and trusted, so a conversation can read it and run commands, but it cannot hold a worktree.

## 4. Steer the run

While a run is going, open the activity bar above the message box to reach its Reins: pause, resume or **Stop the run**. A message you send while a step is running can **Join** that step, **Interrupt** it, or wait as the **Next request**.

## 5. Review and keep the changes

The **Changes** tab shows what the run changed in the worktree. Its Git view commits in the worktree, puts the commits on a branch and pushes it. A pull request line in the same tab then opens a pull request through your signed-in GitHub CLI (`gh`). Pull requests work only with repositories on github.com.
