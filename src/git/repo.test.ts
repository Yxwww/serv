import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHANGE_LIMIT,
  gitCard,
  gitLine,
  githubWebUrl,
  isRepoDir,
  parsePr,
  parseStatusV2,
  repoFor,
} from "./repo";

const tmp = mkdtempSync(join(tmpdir(), "serv-git-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const gitBin = Bun.which("git");

let n = 0;
function fixtureDir(name: string): string {
  const dir = join(tmp, `${n++}-${name}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function gitAt(dir: string, ...args: string[]): string {
  const run = Bun.spawnSync([gitBin!, ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return run.stdout.toString();
}

function initRepo(dir: string, branch = "main"): void {
  gitAt(dir, "init", "-q", "-b", branch);
  gitAt(dir, "config", "user.name", "serv");
  gitAt(dir, "config", "user.email", "serv@example.com");
}

function commitAll(dir: string, message = "init"): void {
  gitAt(dir, "add", "-A");
  gitAt(dir, "commit", "-qm", message);
}

describe("parseStatusV2", () => {
  test("reads headers, tracked states, renames and ignores", () => {
    const crafted =
      [
        "# branch.oid 0123456789abcdef0123456789abcdef01234567",
        "# branch.head feat/x",
        "# branch.upstream origin/feat/x",
        "# branch.ab +2 -3",
        "1 .M N... 100644 100644 100644 1111111 2222222 modified.txt",
        "1 A. N... 000000 100644 100644 3333333 4444444 added.txt",
        "2 R. N... 100644 100644 100644 5555555 6666666 R100 new name.txt",
        "old name.txt",
        "u UU N... 100644 100644 100644 100644 7777777 8888888 9999999 conflicted.txt",
        "? untracked.txt",
        "! ignored.txt",
      ].join("\0") + "\0";

    const parsed = parseStatusV2(crafted);
    expect(parsed.line).toEqual({
      branch: "feat/x",
      detached: false,
      dirty: 5,
      ahead: 2,
      behind: 3,
      upstream: "origin/feat/x",
    });
    expect(parsed.changes).toEqual([
      { status: "M", path: "modified.txt" },
      { status: "A", path: "added.txt" },
      { status: "R", path: "new name.txt" },
      { status: "U", path: "conflicted.txt" },
      { status: "??", path: "untracked.txt" },
    ]);
    expect(parsed.total).toBe(5);
  });

  test("the worktree side wins when both index and worktree changed", () => {
    const parsed = parseStatusV2(
      ["# branch.head main", "1 AM N... 100644 100644 100644 1111111 2222222 both.txt"].join("\0") + "\0",
    );
    expect(parsed.changes).toEqual([{ status: "M", path: "both.txt" }]);
  });

  test("uses the short oid when detached", () => {
    const parsed = parseStatusV2(
      ["# branch.oid 0123456789abcdef", "# branch.head (detached)"].join("\0") + "\0",
    );
    expect(parsed.line).toEqual({
      branch: "0123456",
      detached: true,
      dirty: 0,
      ahead: 0,
      behind: 0,
      upstream: null,
    });
  });

  test("counts past the change cap", () => {
    const records = ["# branch.head main"];
    for (let i = 0; i < CHANGE_LIMIT + 3; i++) records.push(`? f${i}.txt`);
    const parsed = parseStatusV2(records.join("\0") + "\0");
    expect(parsed.total).toBe(CHANGE_LIMIT + 3);
    expect(parsed.line.dirty).toBe(CHANGE_LIMIT + 3);
    expect(parsed.changes).toHaveLength(CHANGE_LIMIT);
    expect(parsed.changes[0]).toEqual({ status: "??", path: "f0.txt" });
  });
});

describe("githubWebUrl", () => {
  test("maps GitHub remotes and rejects everything else", () => {
    expect(githubWebUrl("git@github.com:o/r.git")).toBe("https://github.com/o/r");
    expect(githubWebUrl("https://github.com/o/r.git")).toBe("https://github.com/o/r");
    expect(githubWebUrl("https://github.com/o/r")).toBe("https://github.com/o/r");
    expect(githubWebUrl("ssh://git@github.com/o/r.git")).toBe("https://github.com/o/r");
    expect(githubWebUrl("ssh://git@github.com:22/o/r.git")).toBe("https://github.com/o/r");

    expect(githubWebUrl("git@gitlab.com:o/r.git")).toBeNull();
    expect(githubWebUrl("https://example.com/o/r.git")).toBeNull();
    expect(githubWebUrl("git@github.com:o/r/sub.git")).toBeNull();
    expect(githubWebUrl("nonsense")).toBeNull();
  });
});

describe("parsePr", () => {
  const base = {
    number: 7,
    title: "Add git info",
    url: "https://github.com/o/r/pull/7",
    isDraft: true,
  };

  test("reads draft state and aggregates checks", () => {
    const passing = parsePr(
      JSON.stringify({
        ...base,
        statusCheckRollup: [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }],
      }),
    );
    expect(passing).toEqual({
      number: 7,
      title: "Add git info",
      url: "https://github.com/o/r/pull/7",
      draft: true,
      checks: "pass",
    });

    const failing = parsePr(
      JSON.stringify({
        ...base,
        isDraft: false,
        statusCheckRollup: [
          { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
          { __typename: "StatusContext", state: "FAILURE" },
        ],
      }),
    );
    expect(failing?.checks).toBe("fail");

    const pending = parsePr(
      JSON.stringify({
        ...base,
        isDraft: false,
        statusCheckRollup: [{ __typename: "CheckRun", status: "IN_PROGRESS", conclusion: null }],
      }),
    );
    expect(pending?.checks).toBe("pending");

    // A running check outranks an already-successful one.
    const mixed = parsePr(
      JSON.stringify({
        ...base,
        isDraft: false,
        statusCheckRollup: [
          { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
          { __typename: "CheckRun", status: "IN_PROGRESS", conclusion: null },
        ],
      }),
    );
    expect(mixed?.checks).toBe("pending");

    const empty = parsePr(JSON.stringify({ ...base, isDraft: false, statusCheckRollup: [] }));
    expect(empty?.checks).toBeNull();
  });

  test("returns null for bad payloads", () => {
    expect(parsePr("not json")).toBeNull();
    expect(parsePr("null")).toBeNull();
    expect(parsePr("{}")).toBeNull();
  });
});

describe("isRepoDir", () => {
  test("sees a .git directory or file, and nothing else", () => {
    expect(isRepoDir(fixtureDir("isrepo-plain"))).toBe(false);

    const dirRepo = fixtureDir("isrepo-dir");
    mkdirSync(join(dirRepo, ".git"));
    expect(isRepoDir(dirRepo)).toBe(true);

    const worktree = fixtureDir("isrepo-file");
    writeFileSync(join(worktree, ".git"), "gitdir: /elsewhere\n");
    expect(isRepoDir(worktree)).toBe(true);
  });
});

describe("gitLine", () => {
  test.skipIf(!gitBin)("reports a clean repo with no upstream", async () => {
    const dir = fixtureDir("line-clean");
    initRepo(dir);
    writeFileSync(join(dir, "a.txt"), "x");
    commitAll(dir);

    expect(await gitLine(dir)).toEqual({
      branch: "main",
      detached: false,
      dirty: 0,
      ahead: 0,
      behind: 0,
      upstream: null,
    });
  });

  test.skipIf(!gitBin)("reports ahead and behind against a crafted upstream", async () => {
    const aheadDir = fixtureDir("line-ahead");
    initRepo(aheadDir);
    writeFileSync(join(aheadDir, "a.txt"), "1");
    commitAll(aheadDir);
    gitAt(aheadDir, "branch", "up");
    writeFileSync(join(aheadDir, "b.txt"), "2");
    commitAll(aheadDir, "local");
    gitAt(aheadDir, "branch", "--set-upstream-to=up");

    expect(await gitLine(aheadDir)).toEqual({
      branch: "main",
      detached: false,
      dirty: 0,
      ahead: 1,
      behind: 0,
      upstream: "up",
    });

    const behindDir = fixtureDir("line-behind");
    initRepo(behindDir);
    writeFileSync(join(behindDir, "a.txt"), "1");
    commitAll(behindDir);
    gitAt(behindDir, "branch", "up");
    gitAt(behindDir, "checkout", "-q", "up");
    writeFileSync(join(behindDir, "b.txt"), "2");
    commitAll(behindDir, "remote");
    gitAt(behindDir, "checkout", "-q", "main");
    gitAt(behindDir, "branch", "--set-upstream-to=up");

    expect(await gitLine(behindDir)).toEqual({
      branch: "main",
      detached: false,
      dirty: 0,
      ahead: 0,
      behind: 1,
      upstream: "up",
    });
  });

  test.skipIf(!gitBin)("uses the short sha when detached", async () => {
    const dir = fixtureDir("line-detached");
    initRepo(dir);
    writeFileSync(join(dir, "a.txt"), "x");
    commitAll(dir);
    const sha = gitAt(dir, "rev-parse", "HEAD").trim();
    gitAt(dir, "checkout", "-q", sha);

    expect(await gitLine(dir)).toEqual({
      branch: sha.slice(0, 7),
      detached: true,
      dirty: 0,
      ahead: 0,
      behind: 0,
      upstream: null,
    });
  });

  test("returns null outside a repo", async () => {
    expect(await gitLine(fixtureDir("line-norepo"))).toBeNull();
    expect(await gitCard(fixtureDir("card-norepo"))).toBeNull();
  });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("hard timeout", () => {
  test.skipIf(!gitBin)("kills the process group and clears the inflight", async () => {
    // Bun.which caches PATH at startup, so run the probe in a child.
    const bin = fixtureDir("fake-git-timeout");
    const pidFile = join(bin, "pids");
    const fakeGit = join(bin, "git");
    writeFileSync(fakeGit, `#!/bin/sh\necho $$ > '${pidFile}'\nsleep 6 &\necho $! >> '${pidFile}'\nwait\n`);
    chmodSync(fakeGit, 0o755);

    const dir = fixtureDir("timeout-dir");
    const modulePath = JSON.stringify(join(import.meta.dir, "repo.ts"));
    const script = `import { gitLine } from ${modulePath};
const start = Date.now();
const [a, b] = await Promise.all([gitLine(${JSON.stringify(dir)}), gitLine(${JSON.stringify(dir)})]);
console.log(JSON.stringify({ a, b, elapsed: Date.now() - start }));
process.exit(0);`;
    const run = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const result = JSON.parse(run.stdout.toString()) as { a: unknown; b: unknown; elapsed: number };
    expect(result.a).toBeNull();
    expect(result.b).toBeNull();
    expect(result.elapsed).toBeLessThan(2_600);

    const [shellPid, sleepPid] = readFileSync(pidFile, "utf8").trim().split(/\s+/).map(Number);
    for (let i = 0; i < 40 && (alive(shellPid!) || alive(sleepPid!)); i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(alive(shellPid!)).toBe(false);
    expect(alive(sleepPid!)).toBe(false);
  });

  test.skipIf(!gitBin)("repoFor caps a hung rev-parse and shares one cold spawn", () => {
    const bin = fixtureDir("fake-repo-timeout");
    const countFile = join(bin, "count");
    const fakeGit = join(bin, "git");
    writeFileSync(fakeGit, `#!/bin/sh\necho x >> '${countFile}'\nsleep 6\n`);
    chmodSync(fakeGit, 0o755);

    const dir = fixtureDir("repo-timeout-dir");
    const modulePath = JSON.stringify(join(import.meta.dir, "repo.ts"));
    const script = `import { repoFor } from ${modulePath};
const start = Date.now();
const [a, b] = await Promise.all([repoFor(${JSON.stringify(dir)}), repoFor(${JSON.stringify(dir)})]);
console.log(JSON.stringify({ a, b, elapsed: Date.now() - start }));
process.exit(0);`;
    const run = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const result = JSON.parse(run.stdout.toString()) as { a: unknown; b: unknown; elapsed: number };
    expect(result.a).toBeNull();
    expect(result.b).toBeNull();
    expect(result.elapsed).toBeLessThan(2_600);
    expect(readFileSync(countFile, "utf8").trim()).toBe("x");
  });
});

describe("gitCard", () => {
  test.skipIf(!gitBin)("reports changes, commit and a capped list", async () => {
    const dir = fixtureDir("card-dirty");
    initRepo(dir);
    writeFileSync(join(dir, "tracked.txt"), "one\n");
    writeFileSync(join(dir, "gone.txt"), "gone\n");
    writeFileSync(join(dir, "old.txt"), "old\n");
    commitAll(dir);

    writeFileSync(join(dir, "tracked.txt"), "two\n");
    writeFileSync(join(dir, "new.txt"), "new\n");
    gitAt(dir, "mv", "old.txt", "renamed.txt");
    rmSync(join(dir, "gone.txt"));

    const card = await gitCard(dir);
    expect(card).not.toBeNull();
    const byPath = Object.fromEntries(card!.changes.map((change) => [change.path, change.status]));
    expect(byPath).toEqual({
      "tracked.txt": "M",
      "new.txt": "??",
      "renamed.txt": "R",
      "gone.txt": "D",
    });
    expect(card!.dirty).toBe(4);
    expect(card!.changesTotal).toBe(4);
    expect(card!.top).toBe(realpathSync(dir));
    expect(card!.branch).toBe("main");
    expect(card!.commit).toEqual({
      sha: gitAt(dir, "rev-parse", "HEAD").trim(),
      subject: "init",
      author: "serv",
      time: Number(gitAt(dir, "log", "-1", "--format=%ct").trim()),
    });
    expect(card).not.toHaveProperty("webUrl");
    expect(card!.compareUrl).toBeNull();
    expect(card!.pr).toBeNull();
  });

  test.skipIf(!gitBin)("builds a GitHub web and compare URL per segment", async () => {
    const dir = fixtureDir("card-remote");
    initRepo(dir, "fix/u#1");
    writeFileSync(join(dir, "a.txt"), "x");
    commitAll(dir);
    gitAt(dir, "remote", "add", "origin", "git@github.com:acme/serv.git");

    const card = await gitCard(dir);
    expect(card).not.toHaveProperty("webUrl");
    expect(card?.compareUrl).toBe("https://github.com/acme/serv/compare/fix/u%231?expand=1");
  });

  test.skipIf(!gitBin)("spawns gh only when the origin is a GitHub repo", () => {
    // Bun.which caches PATH at startup, so run this in a child with the fake
    // gh already first on PATH.
    const bin = fixtureDir("fake-bin");
    const marker = join(bin, "gh-called");
    const json = '{"number":3,"title":"Add git info","url":"https://github.com/o/r/pull/3","isDraft":false,"statusCheckRollup":[{"__typename":"CheckRun","status":"COMPLETED","conclusion":"SUCCESS"}]}';
    const gh = join(bin, "gh");
    writeFileSync(gh, `#!/bin/sh\nprintf '%s' '${json}'\ntouch '${marker}'\n`);
    chmodSync(gh, 0o755);

    const local = fixtureDir("card-nongithub");
    initRepo(local);
    writeFileSync(join(local, "a.txt"), "x");
    commitAll(local);
    gitAt(local, "remote", "add", "origin", "git@gitlab.com:acme/serv.git");

    const github = fixtureDir("card-github");
    initRepo(github);
    writeFileSync(join(github, "a.txt"), "x");
    commitAll(github);
    gitAt(github, "remote", "add", "origin", "git@github.com:acme/serv.git");

    const gitModule = JSON.stringify(join(import.meta.dir, "repo.ts"));
    const probe = (repo: string): { compareUrl: string | null; pr: unknown } => {
      const script = `import { gitCard } from ${gitModule};\nconst card = await gitCard(${JSON.stringify(repo)});\nconsole.log(JSON.stringify({ compareUrl: card?.compareUrl ?? null, pr: card?.pr ?? null }));`;
      const run = Bun.spawnSync([process.execPath, "-e", script], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(run.exitCode, run.stderr.toString()).toBe(0);
      return JSON.parse(run.stdout.toString());
    };

    expect(probe(local)).toEqual({ compareUrl: null, pr: null });
    expect(existsSync(marker)).toBe(false);

    const noRemote = fixtureDir("card-noremote");
    initRepo(noRemote);
    writeFileSync(join(noRemote, "a.txt"), "x");
    commitAll(noRemote);
    expect(probe(noRemote)).toEqual({ compareUrl: null, pr: null });
    expect(existsSync(marker)).toBe(false);

    expect(probe(github)).toEqual({
      compareUrl: "https://github.com/acme/serv/compare/main?expand=1",

      pr: {
        number: 3,
        title: "Add git info",
        url: "https://github.com/o/r/pull/3",
        draft: false,
        checks: "pass",
      },
    });
    expect(existsSync(marker)).toBe(true);
  });

  test.skipIf(!gitBin)("omits the compare URL when detached", async () => {
    const dir = fixtureDir("card-detached");
    initRepo(dir);
    writeFileSync(join(dir, "a.txt"), "x");
    commitAll(dir);
    gitAt(dir, "remote", "add", "origin", "https://github.com/acme/serv.git");
    gitAt(dir, "checkout", "-q", "--detach");

    const card = await gitCard(dir);
    expect(card?.detached).toBe(true);
    expect(card?.compareUrl).toBeNull();
  });
});
