# The worktree sweep

Orca leaves an automation's chat and worktree open when its agent finishes. The Stop hook `.claude/hooks/sweep-worktrees.mjs` closes them: at the end of any session's turn in this repository, at most every 10 minutes, it removes each worktree whose work is finished, with its local branch, then brings the main checkout's `main` up to date. It never holds a turn back.

**Removed**, when all of these hold:
- its pull request merged; or it has none, an automation started it and its agent marked it `completed` (triage);
- nothing is open in it, or only an automation's chat whose agent is done, with no question open, and idle for 30 minutes;
- every commit is on `main`, and nothing is uncommitted;
- the only ignored files in it are ones a command makes again (`node_modules/`, `.next/`, test output), or, once its pull request has merged, a builder's review notes (`.reviews/`, `.impeccable/`: what should last is in the PR body).

**Kept**: anything else. That includes a pinned workspace, the session's own worktree, a running worker's, an open or closed pull request, one labelled `needs-owner`, `.env` files, `.reviews/` notes in a worktree with no merged pull request, and anything Orca doesn't report clearly. A merged worktree kept because something is left in it is named in the session that swept.

- To keep a finished chat, pin its workspace.
- What Brian needs after a chat closes has to be on the pull request or the issue: the chat's last message goes with it.
- After a merge, `node .claude/hooks/sweep-worktrees.mjs --now` from the main checkout sweeps at once; a chat idle for under 30 minutes is still kept. `--dry-run` only says what it would do.
- A chat started before this hook was on `main` doesn't run it, but is swept by one that does.

Tests: `tests/unit/sweep-worktrees.test.ts`. The hook is agent configuration, so its changes are Brian's to merge.
