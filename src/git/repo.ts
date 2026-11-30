import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** Status lines shown for a repo folder, and the full popover payload. */

export type GitLine = {
  branch: string;
  detached: boolean;
  dirty: number;
  ahead: number;
  behind: number;
  upstream: string | null;
};

export type GitChange = { status: string; path: string };
export type GitCommit = { sha: string; subject: string; author: string; time: number };
export type GitPr = {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  checks: "pass" | "fail" | "pending" | null;
};

export type GitCard = GitLine & {
  top: string;
  commit: GitCommit | null;
  changes: GitChange[];
  changesTotal: number;
  compareUrl: string | null;
  pr: GitPr | null;
};

export const CHANGE_LIMIT = 50;

const SPAWN_TIMEOUT_MS = 2_000;
const LINE_TTL_MS = 15_000;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;

// The tree module raises this to 2× MAX_TREE_ENTRIES: one sidebar plus the
// expanded ancestors must fit, or a large folder can never warm up.
const DEFAULT_LINE_CACHE = 100;
let lineCacheLimit = DEFAULT_LINE_CACHE;

type SpawnResult = { code: number; out: string } | null;
type RunStats = { timedOut?: boolean; overflowed?: boolean };

function spawnEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key in process.env) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  for (const key in extra) env[key] = extra[key]!;
  return env;
}

/**
 * One argv spawn with a hard 2s kill. The deadline races both the stdout read
 * and the exit, so a grandchild holding the pipe cannot extend it. The child
 * runs in its own process group (POSIX) and is SIGKILLed as a group. Never
 * throws: a missing binary, a failed spawn, a cap, or a timeout reads as null.
 */
async function run(
  argv: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
  stats?: RunStats,
): Promise<SpawnResult> {
  const bin = argv[0];
  if (!bin) return null;

  let proc;
  try {
    proc = Bun.spawn(argv, {
      cwd: opts.cwd,
      stdout: "pipe",
      stderr: "ignore",
      env: opts.env ? spawnEnv(opts.env) : undefined,
      detached: true,
    });
  } catch {
    return null;
  }

  const stdout = proc.stdout;
  if (!stdout) {
    killTree(proc);
    try {
      await proc.exited;
    } catch {
      // Nothing left to reap.
    }
    return null;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      if (stats) stats.timedOut = true;
      killTree(proc);
      resolve(null);
    }, SPAWN_TIMEOUT_MS);
  });

  try {
    const out = await Promise.race([readStdout(stdout, proc, stats), deadline]);
    if (out === null) return null;
    const code = await Promise.race([exitCode(proc), deadline]);
    if (code === null) return null;
    return { code, out };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type ChildProc = {
  pid: number;
  kill: (signal?: number | NodeJS.Signals) => void;
};

async function exitCode(proc: { exited: Promise<number> }): Promise<number> {
  try {
    return await proc.exited;
  } catch {
    return -1;
  }
}

/** Bytes past MAX_STDOUT_BYTES are never buffered; the process is killed. */
async function readStdout(
  stream: ReadableStream<Uint8Array>,
  proc: ChildProc,
  stats?: RunStats,
): Promise<string | null> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = "";
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_STDOUT_BYTES) {
        if (stats) stats.overflowed = true;
        killTree(proc);
        return null;
      }
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
    return out;
  } catch {
    return null;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The pipe may already be closed.
    }
  }
}

function killTree(proc: ChildProc): void {
  try {
    process.kill(-proc.pid, "SIGKILL");
  } catch {
    // Not a group leader, or already gone.
  }
  try {
    proc.kill("SIGKILL");
  } catch {
    // Already gone.
  }
}

/** A repo folder is a directory with a `.git` entry (a worktree uses a file). */
export function isRepoDir(dir: string): boolean {
  return existsSync(join(dir, ".git"));
}

export type Repo = { git: string; top: string };

const repoCache = new Map<string, Repo | null>();
const repoInflight = new Map<string, Promise<Repo | null>>();

async function readRepo(root: string): Promise<Repo | null> {
  const git = Bun.which("git");
  if (!git) return null;
  const result = await run([git, "-C", root, "rev-parse", "--show-toplevel"]);
  if (!result || result.code !== 0) return null;
  const top = result.out.trim();
  return top ? { git, top: resolve(top) } : null;
}

/** One rev-parse per root, with the hard 2s cap and one cold spawn per root. */
export function repoFor(root: string): Promise<Repo | null> {
  const cached = repoCache.get(root);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = repoInflight.get(root);
  if (pending) return pending;

  const promise = readRepo(root)
    .catch(() => null)
    .then((repo) => {
      repoCache.set(root, repo);
      return repo;
    })
    .finally(() => {
      repoInflight.delete(root);
    });
  repoInflight.set(root, promise);
  return promise;
}

// One page render may ask for the same folder's line twice; a short cache
// keeps that to one spawn without hiding a change for long.
const lineCache = new Map<string, { at: number; value: GitLine | null }>();
const lineInflight = new Map<string, Promise<GitLine | null>>();

export async function gitLine(dir: string): Promise<GitLine | null> {
  const hit = lineCache.get(dir);
  if (hit && Date.now() - hit.at < LINE_TTL_MS) return hit.value;

  const pending = lineInflight.get(dir);
  if (pending) return pending;

  const promise = readLine(dir)
    .catch(() => null)
    .then((value) => {
      pruneLineCache(Date.now());
      lineCache.set(dir, { at: Date.now(), value });
      return value;
    })
    .finally(() => {
      lineInflight.delete(dir);
    });
  lineInflight.set(dir, promise);
  return promise;
}

/** Raise the bound when the tree knows its row cap; expires entries first. */
export function setLineCacheLimit(limit: number): void {
  lineCacheLimit = Math.max(1, Math.floor(limit));
  pruneLineCache(Date.now(), 0);
}

function pruneLineCache(now: number, reserve = 1): void {
  for (const [key, entry] of lineCache) {
    if (now - entry.at >= LINE_TTL_MS) lineCache.delete(key);
  }
  while (lineCache.size > lineCacheLimit - reserve) {
    const oldest = lineCache.keys().next().value;
    if (oldest === undefined) break;
    lineCache.delete(oldest);
  }
}

async function readLine(dir: string): Promise<GitLine | null> {
  const git = Bun.which("git");
  if (!git) return null;
  const result = await run([git, "-C", dir, "status", "--porcelain=v2", "--branch", "-z"]);
  if (!result || result.code !== 0) return null;
  return parseStatusV2(result.out).line;
}

export type GitCardResult = { card: GitCard | null; timedOut: boolean };

export async function gitCard(dir: string): Promise<GitCard | null> {
  return (await gitCardResult(dir)).card;
}

/** Separates "not a repo" from "git did not answer in time" for the route. */
export async function gitCardResult(dir: string): Promise<GitCardResult> {
  const git = Bun.which("git");
  if (!git) return { card: null, timedOut: false };

  const statusStats: RunStats = {};
  const statusPromise = run(
    [git, "-C", dir, "status", "--porcelain=v2", "--branch", "-z"],
    {},
    statusStats,
  );
  const topPromise = run([git, "-C", dir, "rev-parse", "--show-toplevel"]);
  const logPromise = run([git, "-C", dir, "log", "-1", "--format=%H%x00%an%x00%ct%x00%s"]);
  const remotePromise = run([git, "-C", dir, "remote", "get-url", "origin"]);

  // gh needs the repo top as cwd and a GitHub remote; a non-GitHub origin has
  // no PR to link, so it must not pay for the spawn.
  const gh = Bun.which("gh");
  const ghPromise: Promise<SpawnResult> = gh
    ? Promise.all([topPromise, remotePromise]).then(([topResult, remoteResult]) => {
        const top = topResult && topResult.code === 0 ? topResult.out.trim() : "";
        if (!top) return null;
        const remote = remoteResult && remoteResult.code === 0 ? remoteResult.out.trim() : "";
        if (!githubWebUrl(remote)) return null;
        return run(
          [gh, "pr", "view", "--json", "number,title,url,isDraft,statusCheckRollup"],
          { cwd: top, env: { GH_PROMPT_DISABLED: "1" } },
        );
      })
    : Promise.resolve(null);

  const [status, topResult, log, remote] = await Promise.all([
    statusPromise,
    topPromise,
    logPromise,
    remotePromise,
  ]);
  // A capped output is as unusable as a timeout, so the route can answer 504.
  if (statusStats.timedOut || statusStats.overflowed) return { card: null, timedOut: true };
  if (!status || status.code !== 0 || !topResult || topResult.code !== 0) {
    return { card: null, timedOut: false };
  }
  const top = topResult.out.trim();
  if (!top) return { card: null, timedOut: false };

  const parsed = parseStatusV2(status.out);
  const webUrl = remote && remote.code === 0 ? githubWebUrl(remote.out.trim()) : null;
  const compareUrl =
    webUrl && !parsed.line.detached && parsed.line.branch
      ? `${webUrl}/compare/${encodeRef(parsed.line.branch)}?expand=1`
      : null;

  const ghResult = await ghPromise;
  const pr = ghResult && ghResult.code === 0 ? parsePr(ghResult.out) : null;

  return {
    card: {
      ...parsed.line,
      top,
      commit: parseCommit(log),
      changes: parsed.changes,
      changesTotal: parsed.total,
      compareUrl,
      pr,
    },
    timedOut: false,
  };
}

function parseCommit(result: SpawnResult): GitCommit | null {
  if (!result || result.code !== 0) return null;
  const text = result.out.endsWith("\n") ? result.out.slice(0, -1) : result.out;
  const fields = text.split("\0");
  if (fields.length < 4) return null;
  const sha = fields[0]!;
  const author = fields[1]!;
  const rawTime = fields[2]!;
  const subject = fields[3]!;
  const time = Number(rawTime);
  if (!sha || rawTime === "" || !Number.isFinite(time)) return null;
  return { sha, subject, author, time };
}

const OID = "# branch.oid ";
const HEAD = "# branch.head ";
const UPSTREAM = "# branch.upstream ";
const AB = "# branch.ab ";

/**
 * `git status --porcelain=v2 --branch -z`. Header and entry records are
 * NUL-terminated; a rename's original path is the next NUL field. Entries are
 * counted in full but only CHANGE_LIMIT are returned.
 */
export function parseStatusV2(out: string): {
  line: GitLine;
  changes: GitChange[];
  total: number;
} {
  let oid = "";
  let branch = "";
  let detached = false;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const changes: GitChange[] = [];
  let total = 0;

  const records = out.split("\0");
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (!record) continue;
    const kind = record.charCodeAt(0);

    if (kind === 35) {
      // '#'
      if (record.startsWith(OID)) {
        oid = record.slice(OID.length);
      } else if (record.startsWith(HEAD)) {
        const head = record.slice(HEAD.length);
        if (head === "(detached)") detached = true;
        else branch = head;
      } else if (record.startsWith(UPSTREAM)) {
        upstream = record.slice(UPSTREAM.length);
      } else if (record.startsWith(AB)) {
        const counts = record.slice(AB.length);
        const space = counts.indexOf(" ");
        if (space > 0) {
          ahead = Number(counts.slice(1, space)) || 0;
          behind = Number(counts.slice(space + 2)) || 0;
        }
      }
      continue;
    }

    if (kind === 33) continue; // '!': ignored entries are not changes

    if (kind === 63) {
      // '?': untracked
      total++;
      if (changes.length < CHANGE_LIMIT) changes.push({ status: "??", path: record.slice(2) });
      continue;
    }

    if (kind === 49) {
      // '1': ordinary change; 8 fields before the path
      total++;
      if (changes.length < CHANGE_LIMIT) {
        changes.push({ status: statusLetter(record, 2, 3), path: afterSpaces(record, 8) });
      }
      continue;
    }

    if (kind === 50) {
      // '2': rename/copy; 9 fields before the path, then the original path
      total++;
      if (changes.length < CHANGE_LIMIT) {
        changes.push({ status: statusLetter(record, 2, 3), path: afterSpaces(record, 9) });
      }
      i++; // consume the original-path NUL field
      continue;
    }

    if (kind === 117) {
      // 'u': unmerged; 10 fields before the path
      total++;
      if (changes.length < CHANGE_LIMIT) {
        changes.push({ status: statusLetter(record, 2, 3), path: afterSpaces(record, 10) });
      }
    }
  }

  if (detached) branch = oid.slice(0, 7);

  return {
    line: { branch, detached, dirty: total, ahead, behind, upstream },
    changes,
    total,
  };
}

/** One display letter: the worktree side wins, then the index side. */
function statusLetter(record: string, x: number, y: number): string {
  const worktree = record.charAt(y);
  if (worktree !== "." && worktree !== " ") return worktree;
  const index = record.charAt(x);
  if (index !== "." && index !== " ") return index;
  return ".";
}

/** Path after the first `count` spaces; paths themselves may contain spaces. */
function afterSpaces(record: string, count: number): string {
  let spaces = 0;
  for (let i = 0; i < record.length; i++) {
    if (record.charCodeAt(i) === 32) {
      spaces++;
      if (spaces === count) return record.slice(i + 1);
    }
  }
  return "";
}

/** Encode each branch path segment, keeping the slashes between them. */
function encodeRef(branch: string): string {
  const parts = branch.split("/");
  let out = encodeURIComponent(parts[0]!);
  for (let i = 1; i < parts.length; i++) out += "/" + encodeURIComponent(parts[i]!);
  return out;
}

/** GitHub's https form for an ssh/https/scp-like remote; null otherwise. */
export function githubWebUrl(remote: string): string | null {
  const value = remote.trim();
  if (!value) return null;

  let host: string;
  let path: string;
  const scheme = value.indexOf("://");
  if (scheme !== -1) {
    const rest = value.slice(scheme + 3);
    const slash = rest.indexOf("/");
    if (slash === -1) return null;
    let authority = rest.slice(0, slash);
    path = rest.slice(slash + 1);
    const at = authority.lastIndexOf("@");
    if (at !== -1) authority = authority.slice(at + 1);
    const port = authority.lastIndexOf(":");
    if (port !== -1) authority = authority.slice(0, port);
    host = authority;
  } else {
    // scp-like: [user@]host:path
    const at = value.indexOf("@");
    const body = at === -1 ? value : value.slice(at + 1);
    const colon = body.indexOf(":");
    if (colon === -1) return null;
    host = body.slice(0, colon);
    path = body.slice(colon + 1);
  }

  if (host.toLowerCase() !== "github.com") return null;

  while (path.startsWith("/")) path = path.slice(1);
  while (path.endsWith("/")) path = path.slice(0, -1);
  if (path.endsWith(".git")) path = path.slice(0, -4);
  const parts = path.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return `https://github.com/${path}`;
}

/** `gh pr view --json number,title,url,isDraft,statusCheckRollup`. */
export function parsePr(json: string): GitPr | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const obj = data as Record<string, unknown>;
  if (typeof obj.number !== "number" || !Number.isFinite(obj.number)) return null;
  if (typeof obj.title !== "string" || typeof obj.url !== "string") return null;

  return {
    number: obj.number,
    title: obj.title,
    url: obj.url,
    draft: obj.isDraft === true,
    checks: checksState(obj.statusCheckRollup),
  };
}

function checksState(raw: unknown): GitPr["checks"] {
  if (!Array.isArray(raw) || raw.length === 0) return null;

  let pass = false;
  let pending = false;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const check = entry as Record<string, unknown>;
    const conclusion = typeof check.conclusion === "string" ? check.conclusion : "";
    const state = typeof check.state === "string" ? check.state : "";

    if (conclusion) {
      if (conclusion === "SUCCESS" || conclusion === "NEUTRAL" || conclusion === "SKIPPED") {
        pass = true;
      } else if (
        conclusion === "FAILURE" ||
        conclusion === "ERROR" ||
        conclusion === "TIMED_OUT" ||
        conclusion === "CANCELLED" ||
        conclusion === "ACTION_REQUIRED" ||
        conclusion === "STARTUP_FAILURE" ||
        conclusion === "STALE"
      ) {
        return "fail";
      } else {
        pending = true;
      }
    } else if (state) {
      if (state === "SUCCESS") pass = true;
      else if (state === "FAILURE" || state === "ERROR") return "fail";
      else pending = true;
    } else {
      pending = true; // a CheckRun still queued or running
    }
  }

  if (pending) return "pending";
  if (pass) return "pass";
  return null;
}
