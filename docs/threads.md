# Threads and approvals

[Back to the README](../README.md)

A **thread** is one conversation with one agent in one folder. Claude Code, Codex and ACP agents run side by side, each with its plan, tool calls, diff and cost. The agent's work lives in a git worktree when you ask for one, so threads do not trip over each other.

## Rings and Home

**perch rings when an agent needs you.** A permission prompt or a question lights up the thread, shows on Home, and reaches your phone as a notification. Approve, deny or answer from wherever you are. What counts as a ring in the terminal client is in [Rings](terminal.md#rings).

<p align="center">
  <img src="../assets/readme/rings.jpg" width="640" alt="An agent waits for approval to run npm test, its row in the sidebar is marked as needing you">
  <img src="../assets/readme/phone-inbox.jpg" width="196" alt="The same approval on the phone, next to an agent parked at its usage limit">
</p>

<p align="center"><img src="assets/approvals.svg" width="720" alt="The agent asks to run a command, it shows on Home and your phone, you choose Allow or Deny, and the agent continues"></p>

Nothing approves by itself. Scheduled and watcher runs wait on Home too: see [what an unattended run does at a permission prompt](agents.md#what-an-unattended-run-does-at-a-permission-prompt).

## Review, commit and open the pull request

The diff panel shows what an agent changed in its worktree. Stage, commit with the repository's hooks, push and open a PR through `gh`.

<p align="center"><img src="../assets/readme/ship.jpg" width="840" alt="The diff panel after a commit and push, with the opened pull request link"></p>

## Agents that work together

An agent can start sub-agents and wait for them. Mention a profile such as `@reviewer` in a thread and it answers there; agents can bring each other back in for a few turns. See [Agents that run agents](agents.md#agents-that-run-agents) and [profiles and rooms](agents.md#agent-profiles-and-rooms).

<p align="center"><img src="../assets/readme/rooms.jpg" width="840" alt="A thread where a reviewer profile checks the last commit, asks for a change and approves it"></p>

## Split panes

Open threads side by side or stacked with the split button in a pane's header, or drag a thread onto a pane. Any pane in a split can collapse into a slim strip with its **Collapse pane** button or the **Collapse pane** entry in the thread's "..." menu: the thread keeps running, the strip shows its state, and a press opens it again. The last open pane can't collapse. A collapsed thread that starts to need you opens by itself (turn that off in a parent's **Helpers** menu). Collapsed threads stay collapsed in that browser across reloads; a collapsed terminal opens again on reload.

A pane never gets narrower than about 20 rem (shorter than about 14 rem). When the window has no room for all of them, perch collapses helper threads first, the oldest first, then other panes, never the one you work in. Clicking such a strip opens it and collapses another in its place; they open again once the window has room.

## Usage limits

When a provider hits its usage limit, the thread continues on another provider or resumes when the limit resets (`fallback`, `auto_resume` in [the guardrails](agents.md#agents-that-run-agents)).

<p align="center"><img src="../assets/readme/handoff.jpg" width="640" alt="A Claude thread at its usage limit continued on Codex"></p>

## One daemon, every client

The browser and phone client (a PWA), the desktop app and the terminal client all attach to the same daemon. The terminal client works over ssh like tmux.

<p align="center"><img src="../assets/readme/tui.jpg" width="840" alt="The terminal client with the sidebar, a thread and a reviewer pane"></p>
