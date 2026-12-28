import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { registerProjectRoadmapMcpTools } from "../../../Backend/src/ProjectData/roadmapMcp.ts";
import { registerSuperworkMcpTools } from "../../../Backend/src/ProjectData/superworkMcp.ts";

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve("..");

function registeredHandlers(register) {
  const handlers = new Map();
  register({ registerTool(name, _config, handler) { handlers.set(name, handler); } });
  return handlers;
}

async function git(cwd, ...args) {
  return execFileAsync("git", ["-C", cwd, ...args], { encoding: "utf8" });
}

async function createSideEffectFixture(t, suffix, { tag } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), `mcp-side-effects-${suffix}-`));
  const projectKey = `isolated-${suffix}`;
  const projectDir = path.join(root, projectKey);
  const bareDir = path.join(root, `${projectKey}.git`);
  await mkdir(projectDir, { recursive: true });
  await cp(path.join(repositoryRoot, ".Superwork"), path.join(projectDir, ".Superwork"), { recursive: true });
  const project = JSON.parse(await readFile(path.join(projectDir, ".Superwork/project.json"), "utf8"));
  project.id = projectKey;
  await writeFile(path.join(projectDir, ".Superwork/project.json"), JSON.stringify(project, null, 2) + "\n");
  const roadmapPath = path.join(projectDir, ".Superwork/roadmap.json");
  const roadmap = JSON.parse(await readFile(roadmapPath, "utf8"));
  const milestone = roadmap.roadmap.milestones.find(item => item.status === "current") || roadmap.roadmap.milestones[0];
  assert.ok(milestone, "fixture source needs a milestone");
  milestone.status = "current";
  const tasks = roadmap.launchPlans.current.tasks;
  for (const task of tasks) task.status = "completed";
  if (!tasks.some(task => task.milestoneIds.includes(milestone.id))) {
    tasks[0].milestoneIds = [milestone.id];
  }
  if (tag) roadmap.launchPlans.current.tag = tag;
  await writeFile(roadmapPath, JSON.stringify(roadmap, null, 2) + "\n");
  const domain = project.projectGraph.domains[0];
  assert.ok(domain, "fixture source needs a Domain");
  const milestoneTask = tasks.find(task => task.milestoneIds.includes(milestone.id));
  assert.ok(milestoneTask, "fixture milestone needs a related task");
  milestoneTask.testTargets = [{ kind: "domain", id: domain.id }];
  await writeFile(roadmapPath, JSON.stringify(roadmap, null, 2) + "\n");
  const testCatalog = { schemaVersion: 1, id: "test", testCatalog: { features: [{
    id: "isolated-acceptance", title: "Isolated acceptance", targets: [{ kind: "domain", id: domain.id }],
    owner: { kind: "feature", domainId: domain.id, id: "isolated-acceptance" }, verification: "Run isolated acceptance.", expectedOutput: "exit 0",
    files: [], command: ["node", "-e", "process.exit(0)"], workingDirectory: ".", judge: "exit-code",
  }], interfaces: [], domains: [], environments: [], project: [] } };
  await writeFile(path.join(projectDir, ".Superwork/test.json"), JSON.stringify(testCatalog, null, 2) + "\n");
  await git(root, "init", "--bare", bareDir);
  await git(projectDir, "init", "-b", "main");
  await git(projectDir, "config", "user.name", "Isolated test");
  await git(projectDir, "config", "user.email", "isolated@example.invalid");
  await git(projectDir, "remote", "add", "origin", bareDir);
  await git(projectDir, "add", "-A");
  await git(projectDir, "commit", "-m", "fixture baseline");
  await git(projectDir, "push", "-u", "origin", "main");
  const previous = {
    root: process.env.SUPERWORK_PROJECTS_ROOT,
    runner: process.env.SUPERWORK_GIT_RUNNER,
    fake: process.env.SUPERWORK_GIT_FAKE,
  };
  process.env.SUPERWORK_PROJECTS_ROOT = root;
  process.env.SUPERWORK_GIT_RUNNER = path.join(repositoryRoot, "Frontend/Test/support/fakeGitRunner.mjs");
  process.env.SUPERWORK_GIT_FAKE = JSON.stringify({ remote: "https://github.com/fixture/isolated.git" });
  t.after(async () => {
    for (const [key, value] of Object.entries({ SUPERWORK_PROJECTS_ROOT: previous.root, SUPERWORK_GIT_RUNNER: previous.runner, SUPERWORK_GIT_FAKE: previous.fake })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  return { root, projectKey, projectDir, bareDir, milestone, roadmap };
}

test("milestone completion passes acceptance and archives to an isolated bare remote", async t => {
  const fixture = await createSideEffectFixture(t, "milestone");
  const handlers = registeredHandlers(registerProjectRoadmapMcpTools);
  const result = await handlers.get("complete_project_milestone")({ projectKey: fixture.projectKey, milestoneId: fixture.milestone.id });
  assert.equal(result.isError, false, result.content[0].text);
  const receipt = JSON.parse(result.content[0].text);
  assert.equal(receipt.status, "completed");
  assert.match(receipt.runId, /^[0-9a-f-]{36}$/u);
  assert.equal((await git(fixture.bareDir, "rev-parse", "refs/heads/main")).stdout.trim(), receipt.commit);
  assert.equal((await git(fixture.projectDir, "status", "--porcelain")).stdout.trim(), "");
});

test("release publishing creates the requested tag in an isolated bare remote", async t => {
  const fixture = await createSideEffectFixture(t, "release", { tag: "alpha-1.42" });
  const handlers = registeredHandlers(registerProjectRoadmapMcpTools);
  const result = await handlers.get("publish_project_release")({ projectKey: fixture.projectKey });
  assert.equal(result.isError, false, result.content[0].text);
  const receipt = JSON.parse(result.content[0].text);
  assert.equal(receipt.tag, "alpha-1.42");
  assert.equal(receipt.commit, (await git(fixture.projectDir, "rev-parse", "HEAD")).stdout.trim());
  assert.equal((await git(fixture.bareDir, "rev-parse", "refs/tags/alpha-1.42^{commit}")).stdout.trim(), receipt.commit);
});

test("milestone completion rejects a missing local project without a remote write", async () => {
  const handlers = registeredHandlers(registerProjectRoadmapMcpTools);
  const result = await handlers.get("complete_project_milestone")({ projectKey: `missing-${Date.now()}`, milestoneId: "m1" });
  assert.equal(result.isError, true);
  assert.match(JSON.parse(result.content[0].text).error, /项目|目录|找不到/u);
});

test("release publishing rejects an unknown project before a release side effect", async () => {
  const handlers = registeredHandlers(registerProjectRoadmapMcpTools);
  const result = await handlers.get("publish_project_release")({ projectKey: `missing-${Date.now()}` });
  assert.equal(result.isError, true);
});

test("private registry write rejects an invalid registry payload", async () => {
  const handlers = registeredHandlers(registerSuperworkMcpTools);
  const result = await handlers.get("write_private_project_registry")({
    expectedBlobSha: "a".repeat(40), registry: { projects: "not-an-array" }, message: "test invalid registry",
  });
  assert.equal(result.isError, true);
});

test("private registry write persists a valid registry through mocked GitHub contents API", async t => {
  const oldFetch = globalThis.fetch;
  const oldToken = process.env.SUPERWORK_GITHUB_TOKEN;
  const oldRepo = process.env.SUPERWORK_DATA_REPOSITORY;
  const calls = [];
  process.env.SUPERWORK_GITHUB_TOKEN = "fixture-token";
  process.env.SUPERWORK_DATA_REPOSITORY = "fixture/registry";
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", body: init.body });
    if (String(url).includes("contents/registry.json?ref=main")) {
      return Response.json({ sha: "old-blob", encoding: "base64", content: Buffer.from('{"schemaVersion":1,"projects":[]}').toString("base64") });
    }
    if (String(url).endsWith("/commits/main")) return Response.json({ sha: "old-commit" });
    if (String(url).endsWith("/contents/registry.json")) return Response.json({ content: { sha: "new-blob" }, commit: { sha: "new-commit" } });
    throw new Error(`unexpected mock URL ${url}`);
  };
  t.after(() => {
    globalThis.fetch = oldFetch;
    if (oldToken === undefined) delete process.env.SUPERWORK_GITHUB_TOKEN; else process.env.SUPERWORK_GITHUB_TOKEN = oldToken;
    if (oldRepo === undefined) delete process.env.SUPERWORK_DATA_REPOSITORY; else process.env.SUPERWORK_DATA_REPOSITORY = oldRepo;
  });
  const handlers = registeredHandlers(registerSuperworkMcpTools);
  const registry = { schemaVersion: 1, projects: [{ id: "fixture-app", name: "Fixture App", folders: ["Tests"], repository: { owner: "fixture", name: "app" }, branch: "main", superworkPath: ".Superwork" }] };
  const result = await handlers.get("write_private_project_registry")({ expectedBlobSha: "old-blob", registry, message: "test registry write" });
  assert.equal(result.isError, false);
  const payload = JSON.parse(result.content[0].text);
  assert.equal("registry" in payload, false);
  assert.equal(payload.blobSha, "new-blob");
  assert.equal(payload.commitSha, "new-commit");
  assert.equal(calls.filter(call => call.method === "PUT").length, 1);
  const put = calls.find(call => call.method === "PUT");
  assert.equal(JSON.parse(put.body).branch, "main");
  assert.deepEqual(JSON.parse(Buffer.from(JSON.parse(put.body).content, "base64").toString("utf8")), registry);
});

async function runReleaseTag(fetchBody, status = 200) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "release-tag-test-"));
  try {
    const preload = path.join(dir, "mock-fetch.mjs");
    await writeFile(preload, `globalThis.fetch = async () => new Response(${JSON.stringify(fetchBody)}, { status: ${status}, headers: { "content-type": "application/json" } });\n`);
    const script = path.resolve("scripts/release-tag.mjs");
    return spawnSync(process.execPath, ["--import", preload, script], { cwd: path.resolve(".."), encoding: "utf8", timeout: 10_000 });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test("release-tag reports a successful publish receipt", async () => {
  const rpc = { result: { content: [{ type: "text", text: JSON.stringify({ tag: "alpha-1.2", commit: "1234567890123456", nextTag: "alpha-1.3", removedMilestones: 2, removedTasks: 4 }) }] } };
  const run = await runReleaseTag(JSON.stringify(rpc));
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /已发布 alpha-1\.2/u);
  assert.match(run.stdout, /alpha-1\.3/u);
});

test("release-tag exits nonzero on an MCP publish error", async () => {
  const rpc = { result: { isError: true, content: [{ type: "text", text: JSON.stringify({ error: "local acceptance failed" }) }] } };
  const run = await runReleaseTag(JSON.stringify(rpc));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /local acceptance failed/u);
});
