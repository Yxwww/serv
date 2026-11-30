## Context

serv is a read-only loopback viewer with no runtime deps. The sidebar (`src/tree.ts`) reads one directory per request, so repo detection must stay per level. Prototyping compared four placements and four row styles; the choice is "line below + card popover".

## Goals / Non-Goals

**Goals:** show local branch and dirty/ahead-behind per repo folder and at the root; offer a read-only card with PR links and changed files, without a dependency or a command-execution endpoint.

**Non-Goals:** PR status on the tree line, per-file status markers, writes (commit, push, PR via API), a card in the main listing, recursive detection.

## Decisions

### Tree line

- Muted second line under the folder name: `branch · ●N · ↑a ↓b`; show `●N` only when non-zero, each arrow only when non-zero, else `clean`. The served root inside a repo gets the same line under the brand.
- The line is a real `<button>`; the folder name remains the navigation target.
- Detached HEAD shows the short SHA, no arrows; no upstream shows no arrows; no `.git` (dir or file) renders nothing.

### Popover card

- Anchored to the row, over the main content. One at a time; Esc, outside click, re-click, or another line closes/switches. `role="dialog"`; focus moves in and returns to the trigger.
- Contents: repo name/path, branch → upstream, ahead/behind, last commit, PR (number/title/Draft/CI) or "No pull request yet.", Open PR / Create PR, Copy branch, changed files linking into serv.
- Open/Create PR are plain links: the `gh` PR URL, else `…/compare/<branch>?expand=1` from a GitHub `origin` (other hosts get no Create PR link). Copy branch uses the client clipboard. `?git` runs only fixed read-only git/gh commands: no browser-controlled arguments and no mutating commands, and rejects cross-site/same-site requests.

### Data

- Tree line: local `git status --porcelain=v2 --branch` only, 2s timeout; no line on failure or timeout. A render waits ~400 ms; a slow line may be omitted there and appears on a later render once cached.
- Card details: lazy `?git` fragment on open (last commit, changed files, `gh pr view --json`). `gh` is optional: absent or timed out, show "No pull request yet." and point Create PR at a GitHub compare URL.
- Detection checks `.git` on each rendered level only; never recurses, preserving the "no recursive tree render" invariant.

### Conventions

- No runtime deps; `--a-*` tokens; `serv-` ids; escape every name. "Not a git repo" renders nothing. No-JS keeps the line but cannot open the popover.

## Risks / Trade-offs

- Slow git/gh blocks a row → 2s cap and silent absence; the page never fails on git.
- Narrow widths → clamp the popover to the viewport; test at 600px.
- Hostile branch/file names → escaped like every other name.
