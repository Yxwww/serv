import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { respond } from "../serve";
import { relativeTime, renderGitCard } from "../render";
import { formatGitLine, runGitJobs } from "../tree";
import type { GitCard } from "./repo";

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

/** A repo with one commit, so status and log both work. */
function commitRepo(dir: string, branch = "main"): void {
  gitAt(dir, "init", "-q", "-b", branch);
  gitAt(dir, "config", "user.name", "serv");
  gitAt(dir, "config", "user.email", "serv@example.com");
  writeFileSync(join(dir, "tracked.txt"), "one\n");
  gitAt(dir, "add", "-A");
  gitAt(dir, "commit", "-qm", "init");
}

function sidebarOf(html: string): string {
  return html.slice(html.indexOf('<aside class="sidebar"'), html.indexOf("</aside>"));
}

function page(body: string): string {
  return body.slice(body.indexOf('<nav class="tree'), body.indexOf("</nav>"));
}

describe("formatGitLine", () => {
  test("shows only the non-zero parts, with clean when there is nothing to show", () => {
    expect(
      formatGitLine({ branch: "main", detached: false, dirty: 3, ahead: 2, behind: 1, upstream: "origin/main" }),
    ).toBe("main · ●3 · ↑2 ↓1");
    expect(
      formatGitLine({ branch: "main", detached: false, dirty: 0, ahead: 2, behind: 0, upstream: "origin/main" }),
    ).toBe("main · ↑2");
    expect(
      formatGitLine({ branch: "main", detached: false, dirty: 0, ahead: 0, behind: 0, upstream: null }),
    ).toBe("main · clean");
    // A detached HEAD never grows arrows, even if the counts were non-zero.
    expect(
      formatGitLine({ branch: "0123456", detached: true, dirty: 0, ahead: 1, behind: 1, upstream: null }),
    ).toBe("0123456 · clean");
  });
});

describe("git job pool", () => {
  test("stops starting queued jobs once the budget has expired", async () => {
    let started = 0;
    const jobs = Array.from({ length: 5 }, () => async () => {
      started++;
    });
    await runGitJobs(jobs, () => started > 0);
    expect(started).toBe(1);
  });

  test("never runs more than eight jobs at once", async () => {
    let running = 0;
    let peak = 0;
    const jobs = Array.from({ length: 20 }, () => async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 0));
      running--;
    });
    await runGitJobs(jobs);
    expect(peak).toBe(8);
  });
});

describe("card helpers", () => {
  test("relativeTime spans seconds through years", () => {
    const now = Date.UTC(2026, 0, 1);
    const rows: [number, string][] = [
      [now, "just now"],
      [now - 30_000, "just now"],
      [now - 60_000, "1m ago"],
      [now - 60 * 60_000, "1h ago"],
      [now - 24 * 60 * 60_000, "1d ago"],
      [now - 40 * 24 * 60 * 60_000, "1mo ago"],
      [now - 400 * 24 * 60 * 60_000, "1y ago"],
    ];
    for (const [at, label] of rows) expect(relativeTime(at / 1000, now)).toBe(label);
  });

  test("a non-HTTPS PR URL is never emitted as the primary link", () => {
    const card: GitCard = {
      branch: "main",
      detached: false,
      dirty: 0,
      ahead: 0,
      behind: 0,
      upstream: null,
      top: "/tmp/repo",
      commit: null,
      changes: [],
      changesTotal: 0,
      compareUrl: "https://github.com/acme/serv/compare/main?expand=1",
      pr: { number: 1, title: "Bad URL", url: "javascript:alert(1)", draft: false, checks: null },
    };
    const html = renderGitCard(card, () => null);
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Create PR");
    expect(html).toContain('href="https://github.com/acme/serv/compare/main?expand=1"');
  });

  test("renders upstream, divergence, a Draft PR with CI, and an untracked file", () => {
    const card: GitCard = {
      branch: "feat/git-info",
      detached: false,
      dirty: 1,
      ahead: 2,
      behind: 1,
      upstream: "origin/feat/git-info",
      top: "/tmp/serv",
      commit: { sha: "abcdef1234567890", subject: "Add git info", author: "serv", time: 1_700_000_000 },
      changes: [{ status: "??", path: "new file.txt" }],
      changesTotal: 1,
      compareUrl: null,
      pr: {
        number: 12,
        title: "Git info in serv",
        url: "https://github.com/acme/serv/pull/12",
        draft: true,
        checks: "pass",
      },
    };
    const html = renderGitCard(card, () => "/new%20file.txt");

    expect(html).toContain('class="git-arrow" aria-hidden="true">→</span>');
    expect(html).toContain('class="git-upstream" title="origin/feat/git-info">origin/feat/git-info</span>');
    expect(html).toContain('title="2 ahead, 1 behind"');
    expect(html).toContain("↑2");
    expect(html).toContain("↓1");
    expect(html).toContain("PR #12");
    expect(html).toContain("Git info in serv");
    expect(html).toContain(">Draft</span>");
    expect(html).toContain("CI passing");
    expect(html).toContain('href="https://github.com/acme/serv/pull/12" target="_blank" rel="noopener noreferrer"');

    // Untracked files read as U, with the full title.
    expect(html).toContain('class="git-change-mark git-change-u" title="Untracked">U</span>');
    expect(html).toContain('href="/new%20file.txt"');

    // The failing label is distinct from the passing one.
    const failing = renderGitCard(
      { ...card, pr: { ...card.pr!, checks: "fail" } },
      () => null,
    );
    expect(failing).toContain("CI failing");
    expect(failing).not.toContain("CI passing");
  });

  test.skipIf(!gitBin)("a 320-repo sidebar converges and a settled render spawns nothing", () => {
    const bin = fixtureDir("fake-git-cache");
    const countFile = join(bin, "count");
    const fakeGit = join(bin, "git");
    writeFileSync(
      fakeGit,
      `#!/bin/sh\ncase "$*" in\n  *"status --porcelain=v2 --branch -z"*)\n    printf x >> '${countFile}'\n    printf '# branch.head main\\0'\n    exit 0 ;;\nesac\nexit 1\n`,
    );
    chmodSync(fakeGit, 0o755);

    const root = fixtureDir("cache-320");
    // 299 repo rows plus the nested folder fill the root's 300-row cap; the
    // nested level adds 21 more, so 320 repo lines render in one sidebar.
    mkdirSync(join(root, "a-nested"));
    for (let i = 0; i < 299; i++) mkdirSync(join(root, `r${String(i).padStart(3, "0")}`, ".git"), { recursive: true });
    for (let i = 0; i < 21; i++) mkdirSync(join(root, "a-nested", `n${String(i).padStart(2, "0")}`, ".git"), { recursive: true });

    const modulePath = JSON.stringify(join(import.meta.dir, "..", "serve.ts"));
    const script = `import { respond } from ${modulePath};
import { readFileSync } from "node:fs";
const counter = () => { try { return readFileSync(${JSON.stringify(countFile)}, "utf8").length; } catch { return 0; } };
const lines = (html) => (html.match(/data-git-path=/g) || []).length;
const render = async () => {
  const before = counter();
  const html = await (await respond(${JSON.stringify(root)}, "http://localhost/a-nested/")).text();
  return { lines: lines(html), spawns: counter() - before };
};
let result = { lines: 0, spawns: 1 };
let renders = 0;
while (renders < 20 && result.spawns !== 0) {
  await new Promise((resolve) => setTimeout(resolve, 50));
  result = await render();
  renders++;
}
// Let the last render's in-flight jobs settle, then demand a warm render.
await new Promise((resolve) => setTimeout(resolve, 200));
const settled = await render();
console.log(JSON.stringify({ renders, lines: settled.lines, spawns: settled.spawns }));
process.exit(0);`;
    const run = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const result = JSON.parse(run.stdout.toString()) as { renders: number; lines: number; spawns: number };
    expect(result.lines).toBe(320);
    expect(result.spawns).toBe(0);
    expect(result.renders).toBeLessThan(20);
  });
});

describe("repo rows", () => {
  test.skipIf(!gitBin)("only repo folders get a status line, and the line is a button", async () => {
    const root = fixtureDir("rows");
    mkdirSync(join(root, "repo"));
    mkdirSync(join(root, "plain"));
    commitRepo(join(root, "repo"));

    const html = await (await respond(root, "http://localhost/")).text();
    const rows = page(sidebarOf(html));
    const repoRow = rows.split("</li>").find((row) => row.includes('href="/repo/"')) ?? "";
    const plainRow = rows.split("</li>").find((row) => row.includes('href="/plain/"')) ?? "";

    expect(repoRow).toContain('<button type="button" class="git-line" data-git-path="repo"');
    expect(repoRow).toContain('aria-haspopup="dialog"');
    expect(repoRow).toContain('aria-controls="serv-git-popover"');
    expect(repoRow).toContain('aria-expanded="false"');
    expect(repoRow).toContain("main · clean");
    expect(plainRow).not.toContain("git-line");
    // The folder name is still the navigating anchor.
    expect(repoRow).toContain('href="/repo/"');

    // A non-repo served root has no brand line either.
    expect(sidebarOf(html)).not.toContain("git-line-root");
  });

  test.skipIf(!gitBin)("?tree fragments carry the line for repo children", async () => {
    const root = fixtureDir("fragment");
    mkdirSync(join(root, "parent", "repo"), { recursive: true });
    commitRepo(join(root, "parent", "repo"));

    const frag = await (await respond(root, "http://localhost/parent/?tree")).text();
    expect(frag.startsWith("<ul>")).toBe(true);
    expect(frag).toContain('data-git-path="parent/repo"');
    expect(frag).toContain("main · clean");
  });

  test.skipIf(!gitBin)("the served root inside a repo gets the line under the brand", async () => {
    const root = fixtureDir("root-line");
    commitRepo(root);

    const html = await (await respond(root, "http://localhost/")).text();
    const sidebar = sidebarOf(html);
    expect(sidebar).toContain('<button type="button" class="git-line git-line-root" data-git-path=""');
    expect(sidebar).toContain("main · clean");
  });
});

describe("?git fragment", () => {
  test.skipIf(!gitBin)("renders the card and escapes hostile branch and file names", async () => {
    const root = fixtureDir("hostile");
    commitRepo(root);
    writeFileSync(join(root, "gone.txt"), "gone\n");
    gitAt(root, "add", "-A");
    gitAt(root, "commit", "-qm", "add gone");
    rmSync(join(root, "gone.txt"));
    // Both of these ref/path names are valid to git but hostile to HTML.
    gitAt(root, "checkout", "-q", "-b", 'feat/<&"quoted');
    writeFileSync(join(root, 'a<"&>.txt'), "new\n");

    const tree = sidebarOf(await (await respond(root, "http://localhost/")).text());
    expect(tree).toContain("feat/&lt;&amp;&quot;quoted");
    expect(tree).not.toContain('feat/<&"quoted');

    const res = await respond(root, "http://localhost/?git");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const card = await res.text();

    expect(card).toContain('id="serv-git-card-title"');
    expect(card).toContain("feat/&lt;&amp;&quot;quoted");
    expect(card).not.toContain('feat/<&"quoted');
    expect(card).toContain('a&lt;&quot;&amp;&gt;.txt');
    expect(card).toContain('href="/a%3C%22%26%3E.txt"');

    // Deleted paths are text, never links.
    expect(card).toContain("git-change-d");
    expect(card).toContain('>gone.txt</span>');
    expect(card).not.toContain('href="/gone.txt"');

    // No upstream and no gh PR: no divergence, but the fallback row stays.
    expect(card).not.toContain("git-ab");
    expect(card).not.toContain("git-arrow");
    expect(card).toContain("No pull request yet.");
    expect(card).toContain("Copy branch");
    expect(card).toContain('data-git-copy="feat/&lt;&amp;&quot;quoted"');
  });

  test.skipIf(!gitBin)("links repo-root paths only when they are inside the served root", async () => {
    const repo = fixtureDir("subdir");
    commitRepo(repo);
    const sub = join(repo, "sub");
    mkdirSync(sub);
    writeFileSync(join(sub, "tracked.txt"), "one\n");
    gitAt(repo, "add", "-A");
    gitAt(repo, "commit", "-qm", "add sub");
    writeFileSync(join(sub, "tracked.txt"), "two\n");
    writeFileSync(join(repo, "outside.txt"), "o\n");

    const card = await (await respond(sub, "http://localhost/?git")).text();
    expect(card).toContain('href="/tracked.txt"');
    expect(card).toContain('>outside.txt</span>');
    expect(card).not.toContain('href="/outside.txt"');
  });

  test.skipIf(!gitBin)("?git answers only same-origin requests and no-store", async () => {
    const root = fixtureDir("site");
    commitRepo(root);

    const cross = await respond(root, "http://localhost/?git", { "sec-fetch-site": "cross-site" });
    expect(cross.status).toBe(403);
    const sameSite = await respond(root, "http://localhost/?git", { "sec-fetch-site": "same-site" });
    expect(sameSite.status).toBe(403);

    const sameOrigin = await respond(root, "http://localhost/?git", { "sec-fetch-site": "same-origin" });
    expect(sameOrigin.status).toBe(200);
    expect(sameOrigin.headers.get("cache-control")).toBe("no-store");
    expect((await respond(root, "http://localhost/?git", { "sec-fetch-site": "none" })).status).toBe(200);
    // Curl sends no site header at all.
    expect((await respond(root, "http://localhost/?git")).status).toBe(200);
  });

  test.skipIf(!gitBin)("one slow repo does not hold the page past the render budget", () => {
    const bin = fixtureDir("fake-git-budget");
    const fakeGit = join(bin, "git");
    writeFileSync(
      fakeGit,
      `#!/bin/sh\ncase "$*" in\n  *slow*) sleep 1 ;;\nesac\nexec "${gitBin}" "$@"\n`,
    );
    chmodSync(fakeGit, 0o755);

    const root = fixtureDir("budget");
    mkdirSync(join(root, "slow"));
    mkdirSync(join(root, "fast"));
    commitRepo(join(root, "slow"));
    commitRepo(join(root, "fast"));

    const modulePath = JSON.stringify(join(import.meta.dir, "../serve.ts"));
    const script = `import { respond } from ${modulePath};
const start = Date.now();
const html = await (await respond(${JSON.stringify(root)}, "http://localhost/")).text();
console.log(JSON.stringify({
  elapsed: Date.now() - start,
  slow: html.includes('data-git-path="slow"'),
  fast: html.includes('data-git-path="fast"')
}));
process.exit(0);`;
    const run = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const result = JSON.parse(run.stdout.toString()) as { elapsed: number; slow: boolean; fast: boolean };
    expect(result.fast).toBe(true);
    expect(result.slow).toBe(false);
    expect(result.elapsed).toBeLessThan(1_000);
  });

  test.skipIf(!gitBin)("a git status timeout is a 504, not a 404", () => {
    const bin = fixtureDir("fake-git-504");
    const fakeGit = join(bin, "git");
    writeFileSync(
      fakeGit,
      `#!/bin/sh\ncase "$*" in\n  *status*) sleep 5 ;;\nesac\nexec "${gitBin}" "$@"\n`,
    );
    chmodSync(fakeGit, 0o755);

    const root = fixtureDir("timeout-card");
    commitRepo(root);

    const modulePath = JSON.stringify(join(import.meta.dir, "../serve.ts"));
    const script = `import { respond } from ${modulePath};
const start = Date.now();
const res = await respond(${JSON.stringify(root)}, "http://localhost/?git");
console.log(JSON.stringify({ status: res.status, elapsed: Date.now() - start, body: await res.text() }));
process.exit(0);`;
    const run = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const result = JSON.parse(run.stdout.toString()) as { status: number; elapsed: number; body: string };
    expect(result.status).toBe(504);
    expect(result.body).toBe("Gateway Timeout\n");
    expect(result.elapsed).toBeLessThan(3_500);
  });

  test.skipIf(!gitBin)("a capped git output is a 504, not a 404", () => {
    const bin = fixtureDir("fake-git-cap");
    const fakeGit = join(bin, "git");
    writeFileSync(
      fakeGit,
      `#!/bin/sh\ncase "$*" in\n  *status*) head -c 5000000 /dev/zero; exit 0 ;;\nesac\nexec "${gitBin}" "$@"\n`,
    );
    chmodSync(fakeGit, 0o755);

    const root = fixtureDir("cap-card");
    commitRepo(root);

    const modulePath = JSON.stringify(join(import.meta.dir, "../serve.ts"));
    const script = `import { respond } from ${modulePath};
const res = await respond(${JSON.stringify(root)}, "http://localhost/?git");
console.log(JSON.stringify({ status: res.status, body: await res.text() }));
process.exit(0);`;
    const run = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const result = JSON.parse(run.stdout.toString()) as { status: number; body: string };
    expect(result.status).toBe(504);
    expect(result.body).toBe("Gateway Timeout\n");
  });

  test.skipIf(!gitBin)("404s for a directory that is not a repo, and rejects traversal", async () => {
    const root = fixtureDir("route");
    mkdirSync(join(root, "plain"));

    const notRepo = await respond(root, "http://localhost/plain/?git");
    expect(notRepo.status).toBe(404);
    expect(await notRepo.text()).toBe("Not Found\n");

    const traversal = await respond(root, "http://localhost/sub/%2e%2e%2fsecret/?git");
    expect(traversal.status).toBe(403);
  });

  test.skipIf(!gitBin)("shows a detached HEAD as the short sha with no arrows", async () => {
    const root = fixtureDir("detached");
    commitRepo(root);
    const sha = gitAt(root, "rev-parse", "HEAD").trim();
    gitAt(root, "checkout", "-q", "--detach");

    const html = await (await respond(root, "http://localhost/")).text();
    const line = sidebarOf(html);
    expect(line).toContain(`${sha.slice(0, 7)} · clean`);
    expect(line).not.toContain("↑");
    expect(line).not.toContain("↓");

    const card = await (await respond(root, "http://localhost/?git")).text();
    expect(card).toContain('class="git-branch-name"');
    expect(card).toContain(sha.slice(0, 7));
    expect(card).not.toContain("git-ab");
    expect(card).not.toContain("git-arrow");
  });
});
