## Purpose

Expose local git state in serv's sidebar and, on demand, a read-only repo card.

## ADDED Requirements

### Requirement: Repo rows carry a status line

A sidebar folder row MUST render a muted second line when its folder contains `.git` (directory or file). The line MUST show the branch, then `●N` when changed files exist, then `↑a` / `↓b` when ahead/behind are non-zero; with none of these it MUST show `clean`. A folder without `.git` MUST render no line. The served root inside a repo MUST get the same line under the sidebar brand.

#### Scenario: Changes and divergence

- **WHEN** a repo folder is on `main` with 3 changed files, 2 ahead and 1 behind
- **THEN** its line reads `main · ●3 · ↑2 ↓1`

#### Scenario: Clean, no upstream, or not a repo

- **WHEN** a repo folder has no changes and no divergence, its branch has no upstream, or a folder has no `.git`
- **THEN** the repo line shows `branch · clean` with no arrows, and the non-repo row renders nothing

### Requirement: The status line opens one repo card

The line MUST be a `<button>`; activating it MUST open a repo card popover anchored to the row and extending over the main content. Activating the folder name MUST still navigate. Only one popover may be open: Esc, an outside click, re-activating the line, or activating another line MUST close or switch it. The popover MUST have `role="dialog"` and move focus inside on open. Esc and re-activating the same line MUST return focus to the trigger; an outside click MUST close without moving focus.

#### Scenario: Open, switch, close

- **WHEN** the user activates one repo line, then another, then presses Esc
- **THEN** exactly one card is open at a time and Esc closes it, returning focus to the last trigger

### Requirement: The card is read-only

The card MUST show repo name/path, branch → upstream, ahead/behind, last commit, PR (number, title, Draft, CI) or "No pull request yet.", Open PR / Create PR, Copy branch, and changed files linking into serv. Copy branch MUST use the client clipboard.

#### Scenario: PR exists

- **WHEN** `gh pr view` returns a PR for the checked-out branch
- **THEN** the card shows its number, title, Draft and CI state, and Open PR links to it

#### Scenario: No `gh` or no PR

- **WHEN** `gh` is missing, times out, or reports no PR
- **THEN** the card shows "No pull request yet." and Create PR links to a GitHub compare URL

### Requirement: PR links are safe

Open/Create PR MUST be links: an HTTPS `gh` PR URL, else a GitHub `…/compare/<branch>?expand=1` URL. A non-GitHub origin gets no Create PR link.

#### Scenario: Non-GitHub origin

- **WHEN** `origin` is not a GitHub remote
- **THEN** the card offers no Create PR link

### Requirement: `?git` runs fixed read-only commands

`?git` MUST run only fixed read-only git/gh commands: no browser-controlled arguments and no mutating commands. It MUST reject `cross-site` and `same-site` requests with 403; `same-origin`, `none`, or an absent `Sec-Fetch-Site` are allowed.

#### Scenario: Cross-site probe

- **WHEN** the request carries `Sec-Fetch-Site: cross-site`
- **THEN** the response is 403

### Requirement: Data, detection, and failure

The tree line MUST use local git only (`git status --porcelain=v2 --branch`) with a 2s timeout, and MUST render no line on failure or timeout. A line MAY be omitted when its lookup misses the ~400 ms render budget; a later render MUST show it once cached. Card details MUST load lazily through `?git`. Detection MUST check `.git` per rendered tree level only and MUST NOT recurse.

#### Scenario: Git unavailable

- **WHEN** `git status` fails or exceeds 2s
- **THEN** the row renders unchanged and the page still loads

#### Scenario: Lookup misses the render budget

- **WHEN** a healthy repo's `git status` takes longer than the ~400 ms render budget
- **THEN** that render may omit the line, and a later render shows it once the cached lookup finishes

### Requirement: Rendering rules

A detached HEAD MUST show the short SHA with no arrows. The feature MUST add no runtime dependency, use `--a-*` tokens and `serv-` ids, and escape every branch and file name.

#### Scenario: Detached HEAD and worktree

- **WHEN** the repo is on a detached HEAD, or a folder contains a `.git` file (a worktree) with HTML in its branch name
- **THEN** the line shows the short SHA with no arrows, and the worktree is a repo with the name escaped
