## Why

The sidebar tree shows folders but not their git state. Prototyping chose "line below + card popover".

## What Changes

- Repo rows get a muted second line, `branch · ●N · ↑a ↓b` (dirty and arrows only when non-zero, else `clean`); the served root gets the same line under the brand.
- The line is a `<button>` that opens one popover repo card anchored to the row; the folder name still navigates. No repo card in the main listing.
- Card: repo path, branch → upstream, ahead/behind, last commit, PR (number/title/Draft/CI) or "No pull request yet.", Open/Create PR, Copy branch, changed files linking into serv.
- Tree line: local git only (`git status --porcelain=v2 --branch`, 2s timeout, ~400 ms render budget). Card details load lazily via `?git`. Missing `gh` or a timeout shows "No pull request yet."
- Open/Create PR are links only (the `gh` URL, else `…/compare/<branch>?expand=1` from a GitHub `origin`); Copy branch uses the clipboard. `?git` runs only fixed read-only git/gh commands: no browser-controlled arguments and no mutating commands, and rejects cross-site/same-site requests.
- Repo detection is `.git` (dir or file) per rendered level, never recursive. No runtime deps; `--a-*` tokens; `serv-` ids; names escaped.

## Capabilities

### New Capabilities

- `git-repo-info`: sidebar status lines and the read-only repo card.

## Impact

- Code: new `src/git/repo.ts`, plus `src/tree.ts`, `src/render.ts`, `src/serve.ts` (`?git`), `src/styles.input.css` and its build, tests.
- Deps: none. Out of scope: PR status on the tree line, per-file status markers, any write action.
