## 1. Git module

- [x] 1.1 `src/git/repo.ts`: repo detection (`.git` dir/file), `status --porcelain=v2 --branch` parse, 2s timeout.
- [x] 1.2 Card details: last commit, changed files, `gh pr view --json`; log/remote/gh failures omit their field, but a status timeout or output over the cap returns 504 for the whole card.
- [x] 1.3 `src/git/repo.test.ts`: clean, dirty, ahead/behind, no upstream, detached, timeout, missing git/gh, hostile names.

## 2. Tree and brand

- [x] 2.1 Render the line under repo folder rows and under the root brand; non-repo renders nothing.
- [x] 2.2 Line is a `serv-` `<button>`; the folder name still navigates.
- [x] 2.3 Tests: tree rows and `?tree` fragments include the line; names escaped.

## 3. `?git` fragment

- [x] 3.1 Route returns the card fragment (repo, branch/upstream, ahead/behind, last commit, changed files, PR or fallback).
- [x] 3.2 Tests: route shape, no `gh`, compare-URL fallback, hostile branch/file names.

## 4. Popover and styles

- [x] 4.1 Client: lazy fetch on open, one at a time, switch, Esc/outside/re-click, focus in/out, `role=dialog`.
- [x] 4.2 Copy branch via clipboard; Open/Create PR are links only.
- [x] 4.3 CSS from `--a-*` tokens; rebuild `src/styles.css`; no runtime deps.

## 5. Docs and QA

- [x] 5.1 README: the line, popover, optional git/`gh`, read-only links.
- [x] 5.2 Widths 600/1000/1280/1440, light/dark, keyboard, no-JS (line, no popover).
- [x] 5.3 Non-repo folder, no upstream, detached HEAD, no `gh`, hostile names escaped, network log only 127.0.0.1.
- [x] 5.4 `bun test`, `bunx tsc --noEmit`, `openspec validate --strict add-git-repo-info`.
