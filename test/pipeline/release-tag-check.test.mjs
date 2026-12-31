// The "compute release tags" step of .github/workflows/release.yml, run as the workflow runs it (its
// `run:` block is read from the file, so the test follows the workflow), against a scratch git repo.
// It pins the refusals that happen before anything is built or pushed, among them the one added for
// pazka/hosh-management#134: in pazka/datefinder a second dispatch of v0.6.1 on another commit re-pushed
// :v0.6.1 and :latest with other code and deployed it, while the tag and the GitHub release still named
// the first commit. Needs git and bash, so it runs on the runner (ci.yml, job "container smoke"), not in
// the node:alpine test container.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The `run: |` block of the step with `id: meta`, de-indented. */
function metaStep() {
  const lines = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8").split("\n");
  const id = lines.findIndex((l) => /^\s+id: meta\s*$/.test(l));
  assert.ok(id > 0, "release.yml has a step with id: meta");
  const run = lines.findIndex((l, i) => i > id && /^\s+run: \|\s*$/.test(l));
  assert.ok(run > id, "the meta step has a run: | block");
  const body = [];
  let indent = null;
  for (const l of lines.slice(run + 1)) {
    if (l.trim() === "") { body.push(""); continue; }
    const n = l.length - l.trimStart().length;
    if (indent === null) indent = n;
    if (n < indent) break;
    body.push(l.slice(indent));
  }
  return body.join("\n");
}

const STEP = metaStep();
let dir, remote, first, second;
const git = (...args) => execFileSync("git", ["-C", remote, ...args], { encoding: "utf8" }).trim();
const ident = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "henry-release-"));
  remote = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", remote]);
  const commit = (msg) => {
    git(...ident, "commit", "-q", "--allow-empty", "-m", msg);
    return git("rev-parse", "HEAD");
  };
  first = commit("first");
  git("tag", "v1.2.0", first); // lightweight
  git(...ident, "tag", "-a", "-m", "annotated", "v1.2.1", first);
  git(...ident, "tag", "-a", "-m", "annotated", "v1.3.0-rc.1", first);
  second = commit("second");
});
after(() => rm(dir, { recursive: true, force: true }));

/** Runs the step like the workflow does; returns its status, its log (stdout + stderr) and the GITHUB_OUTPUT it wrote. */
async function run(env) {
  const out = join(dir, `out-${Math.random().toString(36).slice(2)}`);
  await writeFile(out, "");
  const r = spawnSync("bash", ["-e", "-c", STEP], {
    cwd: ROOT,
    encoding: "utf8",
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, RELEASE_REMOTE: remote, ...env },
  });
  const output = Object.fromEntries(
    (await readFile(out, "utf8")).split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)),
  );
  // ::error:: lines go to stdout (the step) or stderr (the script): read both.
  return { status: r.status, stderr: r.stdout + r.stderr, output };
}
const dispatch = (version, sha, ref = "refs/heads/main") =>
  run({ GITHUB_REF: ref, REF_TYPE: "branch", REF_NAME: ref.split("/").pop(), INPUT_VERSION: version, SHA: sha });
const tagPush = (tag, sha) =>
  run({ GITHUB_REF: `refs/tags/${tag}`, REF_TYPE: "tag", REF_NAME: tag, INPUT_VERSION: "", SHA: sha });

test("a new version dispatched from main is released and deployed", async () => {
  const r = await dispatch("v1.2.2", second);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.output, { primary: "v1.2.2", latest: "true", minor: "1.2", deploy: "true", release: "true" });
});

test("the #134 replay: a version whose annotated tag is on another commit is refused, nothing output", async () => {
  const r = await dispatch("v1.2.1", second);
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`tag v1\\.2\\.1 already exists on ${first}, not on the commit of this run \\(${second}\\)`));
  assert.deepEqual(r.output, {});
});

test("a lightweight tag, or a prerelease tag, on another commit is refused too", async () => {
  for (const v of ["v1.2.0", "v1.3.0-rc.1"]) {
    const r = await dispatch(v, second);
    assert.equal(r.status, 1, v);
    assert.match(r.stderr, new RegExp(`tag ${v.replace(/\./g, "\\.")} already exists on ${first}`));
    assert.deepEqual(r.output, {});
  }
});

test("a re-run on the very commit of the tag is allowed (retry after a failed deploy)", async () => {
  for (const v of ["v1.2.0", "v1.2.1"]) {
    const r = await dispatch(v, first);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.output.primary, v);
    assert.equal(r.output.deploy, "true");
  }
});

test("a prerelease stays off :latest and is not deployed (unchanged)", async () => {
  const r = await dispatch("v1.4.0-rc.1", second);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.output, { primary: "v1.4.0-rc.1", latest: "false", minor: "", deploy: "false", release: "true" });
});

test("a tag push releases its own tag (the tag is on the commit of the run)", async () => {
  const r = await tagPush("v1.2.1", first);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.output, { primary: "v1.2.1", latest: "true", minor: "1.2", deploy: "true", release: "true" });
});

test("a dispatch with a version from another ref than main is refused (unchanged)", async () => {
  for (const ref of ["refs/heads/agent/x-20261230", "refs/tags/v1.2.1", "refs/heads/mainx"]) {
    const r = await dispatch("v1.9.0", second, ref);
    assert.equal(r.status, 1, ref);
    assert.match(r.stderr, /must be dispatched from main/);
    assert.deepEqual(r.output, {});
  }
});

test("a version that is not vX.Y.Z or vX.Y.Z-pre is refused, whole string (unchanged)", async () => {
  for (const v of ["1.9.0", "v1.9", "v1.9.0 ", "v1.9.0\nv1.9.1", "x\nv1.9.0", "v1.9.0;id"]) {
    const r = await dispatch(v, second);
    assert.equal(r.status, 1, JSON.stringify(v));
    assert.match(r.stderr, /version must be vX\.Y\.Z/);
    assert.deepEqual(r.output, {});
  }
});

test("tags that cannot be listed stop the release", async () => {
  const r = await run({ GITHUB_REF: "refs/heads/main", REF_TYPE: "branch", REF_NAME: "main", INPUT_VERSION: "v1.9.0", SHA: second, RELEASE_REMOTE: join(dir, "missing") });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot list the tags/);
  assert.deepEqual(r.output, {});
});

test("branch mode (push to main, no version) is unchanged: no tag check, :main-<sha>, no deploy", async () => {
  const r = await run({ GITHUB_REF: "refs/heads/main", REF_TYPE: "branch", REF_NAME: "main", INPUT_VERSION: "", SHA: second, RELEASE_REMOTE: join(dir, "missing") });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.output, { primary: `main-${second.slice(0, 7)}`, latest: "true", minor: "", deploy: "false", release: "false" });
});
