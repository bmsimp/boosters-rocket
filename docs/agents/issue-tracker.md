# Issue tracker: GitHub

Issues live in GitHub Issues on bmsimp/boosters-rocket (public) and are tracked on the private org project https://github.com/orgs/Boosters-Rocket/projects/1 (Status: Inbox, Next, In progress, Waiting on Brian, Done; private fields Priority and Area; milestones v1 for our club, Move to the org, Ready for other clubs). Anything private (security fixes, business decisions, club details) is a draft item on the project, never a public issue, and a public commit or PR never names it. Use `gh issue` for issues and `gh project item-add 1 --owner Boosters-Rocket` to put each new issue on the board.

The project is the one place for open work: what is in progress, what is waiting on Brian, what is next, and known bugs.

## Project, milestones and privacy

- Every new issue goes on the project: `gh project item-add 1 --owner Boosters-Rocket --url <issue url>`. Set its Status (new work starts in Inbox) with `gh project item-edit`.
- Priority (Now / Soon / Later) and Area are project fields, never labels: this repository is public, and labels are public.
- Give each issue a milestone: `gh issue create --milestone "v1 for our club"` (or "Move to the org", "Ready for other clubs").
- Anything private (a security fix, a business decision, a club's or a host's details) is a draft item on the project, never a public issue: `gh project item-create 1 --owner Boosters-Rocket --title "..." --body "..."`. A public commit, pull request or issue never names it or describes it. A public fix for a private security item is described neutrally, and its draft is closed by hand.
- An issue closes itself when a pull request that says `Fixes #<n>` merges into `main`.
- A builder merges its own pull request only under `docs/agents/merge-policy.md`. Every other merge, and every deploy, waits for Brian's word.
- An agent that stops needing Brian's word (copy to approve, a question, a decision he may disagree with, red CI) asks him with the AskUserQuestion tool, which is what makes Orca list the chat as needing him, and first marks it in three places: the label `needs-owner` on the PR or issue, a comment whose first words are "Waiting on you:", and the board's Status set to Waiting on Brian. In an Orca worktree it also runs `orca worktree set --worktree active --comment "Waiting on Brian: <question>" --workspace-status in-review --unread`. Whoever carries on after his answer removes `needs-owner`. The weekday digest lists every `needs-owner` item first.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: `gh issue close <number> --comment "..."`

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number> --comments` and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42` and fall back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue and put it on the project, as above. If what it would publish is private, make a draft item on the project instead.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only, the live gate). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open children (`gh issue list --state open`, scoped to the map's sub-issues / task list), drop any with an open blocker (`issue_dependencies_summary.blocked_by > 0`, or an open issue in the `Blocked by` line) or an assignee; first in map order wins.
- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
