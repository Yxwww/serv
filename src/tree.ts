import { readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { chevronIcon, closeIcon, dotsIcon, fileIcon, folderIcon, folderOpenIcon } from "./icons";
import { compareEntries, escapeHtml, tagAttrs } from "./render";
import { rowPath, type Entry as Tag, type Row } from "./files";
import { gitLine, isRepoDir, repoFor, setLineCacheLimit, type GitLine } from "./git/repo";

/** Root-relative directory paths ("": the served root) that have a status line. */
export type TreeGitLines = Map<string, GitLine>;

/** Per-folder cap: one `node_modules` level must not bloat every page. */
export const MAX_TREE_ENTRIES = 300;

// A sidebar can show one level per ancestor plus the current one; keep two
// sidebars' worth of status so a large folder converges on the next render.
setLineCacheLimit(MAX_TREE_ENTRIES * 2);

export type TreeEntry = { name: string; dir: boolean };

/** One directory's rows, read once: all entries and the capped ones shown. */
export type TreeLevel = { rel: string; entries: TreeEntry[]; shown: TreeEntry[] };
export type TreeLevels = Map<string, TreeLevel>;

/**
 * One directory per call, never a recursive walk. `withFileTypes` avoids a stat
 * per entry; only symlinks need one, to tell a linked directory from a file.
 * Dotfiles are rows too; the client hides them. `.git` is never shown.
 */
export function listTree(dir: string): TreeEntry[] {
  const entries: TreeEntry[] = [];
  for (const dirent of readdirSync(dir, { withFileTypes: true })) {
    if (dirent.name === ".git") continue;
    let isDir = dirent.isDirectory();
    if (!isDir && dirent.isSymbolicLink()) {
      try {
        isDir = statSync(join(dir, dirent.name)).isDirectory();
      } catch {
        continue; // dangling symlink
      }
    }
    entries.push({ name: dirent.name, dir: isDir });
  }
  entries.sort(compareEntries);
  return entries;
}

function hrefFor(path: string): string {
  const dir = path.endsWith("/");
  const bare = dir ? path.slice(0, -1) : path;
  const encoded = bare.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  if (!encoded) return "/";
  return "/" + encoded + (dir ? "/" : "");
}

/**
 * The levels the sidebar opens: the root, then each directory leading to the
 * current entry. A directory page opens its own level; a file page stops at
 * its parent.
 */
export function expandedDirs(activeRel: string, isDir: boolean): string[] {
  const parts = activeRel ? activeRel.split("/").filter(Boolean) : [];
  const upto = isDir ? parts.length : parts.length - 1;
  const dirs = [""];
  for (let i = 1; i <= upto; i++) dirs.push(parts.slice(0, i).join("/"));
  return dirs;
}

/** Indent depth: the number of segments in the parent directory's path. */
function depthOf(dirRel: string): number {
  return dirRel ? dirRel.split("/").filter(Boolean).length : 0;
}

function makeLevel(rel: string, entries: readonly TreeEntry[]): TreeLevel {
  const all = [...entries];
  const shown = all.length > MAX_TREE_ENTRIES ? all.slice(0, MAX_TREE_ENTRIES) : all;
  return { rel, entries: all, shown };
}

function levelFor(dirAbs: string, rel: string): TreeLevel | undefined {
  try {
    return makeLevel(rel, listTree(dirAbs));
  } catch {
    return undefined; // unreadable directory
  }
}

function readLevel(rootAbs: string, rel: string, current?: readonly TreeEntry[]): TreeLevel | undefined {
  if (current) return makeLevel(rel, current);
  return levelFor(rel ? join(rootAbs, rel) : rootAbs, rel);
}

/**
 * Read every expanded level once. A directory listing passes the entries it
 * already read for the current directory, so that one is not walked twice.
 */
export function readTreeLevels(
  rootAbs: string,
  activeRel: string,
  isDir: boolean,
  current?: readonly TreeEntry[],
): TreeLevels {
  const levels: TreeLevels = new Map();
  for (const rel of expandedDirs(activeRel, isDir)) {
    const level = readLevel(rootAbs, rel, current && rel === activeRel ? current : undefined);
    if (level) levels.set(rel, level);
  }
  return levels;
}

/** A single level, for a lazy `?tree` fragment. */
export function readTreeLevel(rootAbs: string, rel: string): TreeLevels {
  const levels: TreeLevels = new Map();
  const level = readLevel(rootAbs, rel);
  if (level) levels.set(rel, level);
  return levels;
}

/** `branch · ●N · ↑a ↓b`, with only the non-zero parts; clean when all are zero. */
export function formatGitLine(line: GitLine): string {
  let text = line.branch || "(no branch)";
  if (line.dirty > 0) text += ` · ●${line.dirty}`;
  // A detached HEAD has no upstream, so divergence is never meaningful there.
  if (!line.detached && (line.ahead > 0 || line.behind > 0)) {
    text += " · ";
    if (line.ahead > 0) text += `↑${line.ahead}`;
    if (line.ahead > 0 && line.behind > 0) text += " ";
    if (line.behind > 0) text += `↓${line.behind}`;
  }
  if (line.dirty === 0 && (line.detached || (line.ahead === 0 && line.behind === 0))) {
    text += " · clean";
  }
  return text;
}

const GIT_CONCURRENCY = 8;
/** A page waits only this long for git; late lines warm the cache instead. */
const GIT_RENDER_BUDGET_MS = 400;

/** Exported so the budget test can prove no queued job starts after it. */
export async function runGitJobs(
  jobs: readonly (() => Promise<void>)[],
  stopped: () => boolean = () => false,
): Promise<void> {
  let next = 0;
  async function worker(): Promise<void> {
    while (!stopped() && next < jobs.length) {
      const job = jobs[next++];
      if (job) await job();
    }
  }
  const workers: Promise<void>[] = [];
  for (let i = 0; i < Math.min(GIT_CONCURRENCY, jobs.length); i++) workers.push(worker());
  await Promise.all(workers);
}

/**
 * Status lines for repo rows of the rendered levels, plus the served root when
 * asked. Only a `.git` stat happens for non-repo folders. At most eight git
 * calls run at once, and the caller gets whatever answered within the render
 * budget; the rest keep running and warm gitLine's cache.
 */
export async function collectGitLines(
  rootAbs: string,
  levels: TreeLevels,
  withRoot = false,
): Promise<TreeGitLines> {
  const lines: TreeGitLines = new Map();
  const jobs: (() => Promise<void>)[] = [];
  for (const level of levels.values()) {
    const levelAbs = level.rel ? join(rootAbs, level.rel) : rootAbs;
    for (const entry of level.shown) {
      if (!entry.dir) continue;
      const dirAbs = join(levelAbs, entry.name);
      if (!isRepoDir(dirAbs)) continue;
      const rel = level.rel ? `${level.rel}/${entry.name}` : entry.name;
      jobs.push(() => gitLine(dirAbs).then((line) => {
        if (line) lines.set(rel, line);
      }));
    }
  }
  if (withRoot) {
    // Match tagRows' key so the two cold calls share one rev-parse.
    let realRoot = rootAbs;
    try {
      realRoot = realpathSync(rootAbs);
    } catch {
      // Keep the lexical root.
    }
    // rev-parse first: a root outside a repo must not pay for `status`.
    jobs.push(() => repoFor(realRoot).then((repo) => {
      if (!repo) return;
      return gitLine(rootAbs).then((line) => {
        if (line) lines.set("", line);
      });
    }));
  }
  if (jobs.length === 0) return lines;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      stopped = true; // running jobs may finish; queued ones must not start
      resolve();
    }, GIT_RENDER_BUDGET_MS);
  });
  try {
    await Promise.race([runGitJobs(jobs, () => stopped), budget]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  return lines;
}

function gitLineButton(path: string, name: string, line: GitLine, root = false): string {
  const text = escapeHtml(formatGitLine(line));
  const label = escapeHtml(name);
  return `<button type="button" class="git-line${root ? " git-line-root" : ""}" data-git-path="${escapeHtml(path)}" title="${text}" aria-haspopup="dialog" aria-controls="serv-git-popover" aria-expanded="false" aria-label="Git details for ${label}: ${text}"><span class="git-line-text">${text}</span>${chevronIcon()}</button>`;
}

/** The per-row "⋯" trigger; the client owns the menu and its CSS. */
function rowMenuButton(rel: string, name: string): string {
  return `<button type="button" class="row-menu-btn" data-row-path="${escapeHtml(rel)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${escapeHtml(name)}">${dotsIcon()}</button>`;
}

/** Paths of exactly the rows the sidebar renders, for tagRows. */
export function treeRowPaths(levels: TreeLevels): Row[] {
  const rows: Row[] = [];
  for (const level of levels.values()) {
    for (const entry of level.shown) rows.push({ path: rowPath(level.rel, entry.name, entry.dir) });
  }
  return rows;
}

function entryLi(
  dirRel: string,
  entry: TreeEntry,
  activeRel: string,
  tags: Map<string, Tag> | undefined,
  levels: TreeLevels,
  git: TreeGitLines | undefined,
): string {
  const path = rowPath(dirRel, entry.name, entry.dir);
  const rel = entry.dir ? path.slice(0, -1) : path;
  const attrs = tagAttrs(tags?.get(path), entry.name);
  const href = escapeHtml(hrefFor(path));
  const label = escapeHtml(entry.name) + (entry.dir ? "/" : "");
  const depth = depthOf(dirRel);

  if (!entry.dir) {
    const here = rel === activeRel;
    const current = here ? ' aria-current="page"' : "";
    return `<li class="f${here ? " current" : ""}"${attrs} style="--depth:${depth}"><span class="ticon">${fileIcon(entry.name)}</span><a href="${href}"${current}>${label}</a>${rowMenuButton(rel, entry.name)}</li>`;
  }

  const here = rel === activeRel;
  const current = here ? ' aria-current="page"' : "";
  const icons = `<span class="ticon ticon-folder">${folderIcon()}</span><span class="ticon ticon-open">${folderOpenIcon()}</span>`;
  const line = git?.get(rel);
  const link = `<a href="${href}"${current}>${label}</a>`;
  // The line sits under the name, inside the summary; clicking it opens the
  // card, while the anchor still navigates.
  const summary = line
    ? `<span class="tree-row-main">${link}${gitLineButton(rel, entry.name, line)}</span>`
    : link;
  const classes = `d${here ? " current" : ""}${line ? " git" : ""}`;
  const menu = rowMenuButton(rel, entry.name);
  // Open only the folders that lead to the current page; the rest load on demand.
  if (here || activeRel.startsWith(rel + "/")) {
    const children = renderLevel(rel, activeRel, tags, levels, git);
    return `<li class="${classes}"${attrs}><details open data-src="${href}" data-loaded="1"><summary style="--depth:${depth}">${icons}${summary}${menu}</summary>${children}</details></li>`;
  }
  return `<li class="${classes}"${attrs}><details data-src="${href}" data-loaded="0"><summary style="--depth:${depth}">${icons}${summary}${menu}</summary><ul></ul></details></li>`;
}

function renderLevel(
  dirRel: string,
  activeRel: string,
  tags: Map<string, Tag> | undefined,
  levels: TreeLevels,
  git?: TreeGitLines,
): string {
  const level = levels.get(dirRel);
  if (!level) return "<ul></ul>"; // unreadable directory

  let items = "";
  for (const entry of level.shown) items += entryLi(dirRel, entry, activeRel, tags, levels, git);
  if (level.entries.length > level.shown.length) {
    const rest = level.entries.length - level.shown.length;
    items += `<li class="more"><a href="${escapeHtml(hrefFor(rowPath("", dirRel, true)))}" style="--depth:${depthOf(dirRel)}">… ${rest} more</a></li>`;
  }
  return `<ul>${items}</ul>`;
}

/** The whole sidebar, expanded along the current page's path. */
export function renderSidebar(
  rootAbs: string,
  activeRel: string,
  tags: Map<string, Tag> | undefined,
  levels: TreeLevels,
  git?: TreeGitLines,
): string {
  const tree = renderLevel("", activeRel, tags, levels, git);
  const rootLabel = basename(rootAbs) || rootAbs;
  const rootLine = git?.get("");
  const rootButton = rootLine ? gitLineButton("", rootLabel, rootLine, true) : "";
  return `<aside class="sidebar" id="serv-tree"><div class="sidebar-head"><div class="sidebar-brand"><a class="brand" href="/" title="Home">serv<span class="brand-dot">.</span></a><span class="brand-root" title="${escapeHtml(rootAbs)}">${escapeHtml(rootLabel)}</span>${rowMenuButton("", rootLabel)}<button type="button" class="nav-close" title="Close file tree" aria-label="Close file tree">${closeIcon()}</button></div>${rootButton}</div><nav class="tree sidebar-scroll" aria-label="Files">${tree}</nav></aside>`;
}

/** Children of one directory, for the lazy `GET /dir/?tree` expansion. */
export function renderTreeFragment(
  dirRel: string,
  tags: Map<string, Tag> | undefined,
  levels: TreeLevels,
  git?: TreeGitLines,
): string {
  return renderLevel(dirRel, "", tags, levels, git);
}
