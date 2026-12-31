import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cancelProjectTestRun, getProjectTestSchedulingStatus, resolveTestReview, ingestTestRun, listProjectTestRuns, readCurrentProjectTestStatus, readProjectTestRun, runProjectTests, startProjectTestRun, runAcceptanceGate, runTaskAcceptanceGate, MAX_RUN_MS, MAX_ENTRY_MS } from "../../../Backend/src/ProjectValidation/TestRunner/testRunService.ts";
import { selectTaskTests } from "../../../Backend/src/ProjectData/ProjectStorage/testCatalogSelection.ts";
import { captureTestSourceFingerprints } from "../../../Backend/src/ProjectValidation/TestEvidence/testSourceState.ts";
import { readProjectMap } from "../../../Backend/src/ProjectData/ProjectService/documentWriteService.ts";
import { publishProjectRelease } from "../../../Backend/src/ProjectData/VersionManagement/roadmapService.ts";
import { superworkTest } from "../testKit.mjs";

async function createFixture(root, key, mode = "pass", catalogMode = "present") {
  const projectRoot = path.join(root, key);
  const documents = path.join(projectRoot, ".Superwork");
  const runtimeRoot = path.join(projectRoot, "Runtime");
  const sourceRoot = path.join(runtimeRoot, "src/Demo");
  const testRoot = path.join(runtimeRoot, "Test");
  await mkdir(path.join(documents, "environments"), { recursive: true });
  await mkdir(path.join(documents, "domains"), { recursive: true });
  await mkdir(sourceRoot, { recursive: true });
  await mkdir(testRoot, { recursive: true });
  await writeFile(path.join(sourceRoot, "implementation.mjs"), "export const ready = true;\n");
  await writeFile(path.join(testRoot, "pass.mjs"), "process.exit(0);\n");
  await writeFile(path.join(testRoot, "fail.mjs"), "process.exit(7);\n");
  await writeFile(path.join(testRoot, "hang.mjs"), "setInterval(() => {}, 1000);\n");

  const entries = mode === "pass" ? [
    { id: "test-function-demo", title: "Function test", targets: [{ kind: "function", id: "demo-api" }], files: ["Test/pass.mjs"] },
    { id: "test-domain-demo", title: "Domain test", targets: [{ kind: "domain", id: "demo" }], files: ["Test/pass.mjs"] },
    { id: "test-environment-runtime", title: "Environment test", targets: [{ kind: "environment", id: "runtime" }], files: ["Test/pass.mjs"] },
    { id: "test-project-fixture", title: "Project test", targets: [{ kind: "project", id: key }], files: ["Test/pass.mjs"] },
  ] : [
    { id: `test-project-${mode}`, title: `${mode} project test`, targets: [{ kind: "project", id: key }], files: [`Test/${mode}.mjs`] },
  ];
  const projectGraph = {
    environments: [{ id: "runtime", name: "Runtime" }],
    externalEnvironments: [{ id: "agent", name: "Agent" }],
    domains: [
      { id: "demo", environmentId: "runtime", name: "Demo", accent: "#336699" },
    ],
    components: [{ id: "demo-component", domainId: "demo", title: "Demo" }],
    functions: [{ functionId: "demo-api", providerComponentId: "demo-component", callers: [{ externalEnvironmentId: "agent" }], title: "Demo API", name: "Module" }],
    functionCalls: [],
    interfaces: [{ interfaceId: "demo-api", definitionDomainId: "demo", callers: [{ externalEnvironmentId: "agent" }] }],
    callbackRelations: [],
  };
  // The hierarchy fixture uses four distinct invocations. Identity tests need just one suite.
  if (mode === "pass" && !key.startsWith("scope-")) entries.splice(0, 3);
  const catalogEntry = entry => ({ ...entry, verification: "Run the declared project check.", expectedOutput: "The registered project test result is reported.", command: key.startsWith("scope-") ? ["node", "--title=" + entry.id] : ["node"], workingDirectory: "Runtime", judge: "exit-code" });
  const testCatalog = catalogMode === "present" ? {
    functions: entries.filter(entry => entry.targets[0].kind === "function").map(catalogEntry),
    interfaces: [],
    domains: entries.filter(entry => entry.targets[0].kind === "domain").map(catalogEntry),
    environments: entries.filter(entry => entry.targets[0].kind === "environment").map(catalogEntry),
    project: entries.filter(entry => entry.targets[0].kind === "project").map(catalogEntry),
  } : undefined;
  await writeFile(path.join(documents, "project.json"), JSON.stringify({
    schemaVersion: 8, id: key, name: key, purposeMarkdown: "Test project executor.",
    startupInstructionsMarkdown: "No startup required.", environmentIds: ["runtime"], projectGraph,
  }));
  if (testCatalog) await writeFile(path.join(documents, "test.json"), JSON.stringify({ schemaVersion: 1, id: "test", testCatalog }));
  await writeFile(path.join(documents, "environments/runtime.json"), JSON.stringify({
    id: "runtime", name: "Runtime", file: "environments/runtime.json", introduction: "Fixture runtime.",
    deploymentConfigs: [], domainIds: ["demo"],
  }));
  await writeFile(path.join(documents, "domains/demo.json"), JSON.stringify({
    id: "demo", environmentId: "runtime", name: "Demo", intro: "Fixture domain.", data: [], features: [],
    components: [{ id: "demo-component", title: "Demo API", sourceDirectory: "src/Demo", data: [], features: [], functions: [{
      id: "demo-api", title: "Demo API", subtitle: "Module", descriptionMarkdown: "## 描述\nReturns readiness.",
      operations: [{ name: "ready", input: "ready()", output: "boolean", description: "Reads readiness.", inputExample: "ready()", outputExample: "true" }],
    }] }],
  }));
  return { projectRoot, reportDirectory: path.resolve("test-results/superwork-runs", key) };
}

superworkTest(
  { testId: "test-project-publish-and-prune", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "发布入口实际创建并推送 Tag；历史提交保留已完成里程碑，本地 Plan 在验证后递进并清理。" },
  import.meta.url,
  "release publishes the current candidate and prunes only the local Plan",
  async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), "superwork-release-"));
    const key = `release-${randomUUID()}`;
    const { projectRoot, reportDirectory } = await createFixture(root, key);
    const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const previousPath = process.env.PATH;
    const previousRunner = process.env.SUPERWORK_GIT_RUNNER;
    const previousFake = process.env.SUPERWORK_GIT_FAKE;
    t.after(async () => {
      process.env.PATH = previousPath;
      if (previousRunner === undefined) delete process.env.SUPERWORK_GIT_RUNNER;
      else process.env.SUPERWORK_GIT_RUNNER = previousRunner;
      if (previousFake === undefined) delete process.env.SUPERWORK_GIT_FAKE;
      else process.env.SUPERWORK_GIT_FAKE = previousFake;
      if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
      await rm(reportDirectory, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    });
    process.env.SUPERWORK_PROJECTS_ROOT = root;
    const gitBinary = process.platform === "win32" ? "git.exe" : execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const git = (args, cwd = projectRoot) => execFileSync(gitBinary, args, { cwd, encoding: "utf8" }).trim();
    const bare = path.join(root, "remote.git");
    git(["init", "--quiet", "--bare", bare], root);
    git(["init", "--quiet"]);
    git(["remote", "add", "origin", bare]);
    const milestone = { id: "done", title: "Done", details: "", status: "completed" };
    const snapshot = { schemaVersion: 6, roadmap: { milestones: [milestone] }, launchPlans: {
      current: { tag: "alpha-2.10", summary: "Release", overview: "", milestoneIds: ["done"], tasks: [] },
    } };
    const roadmap = path.join(projectRoot, ".Superwork", "roadmap.json");
    await writeFile(roadmap, JSON.stringify(snapshot));
    git(["add", "-A"]);
    git(["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "--quiet", "-m", "Release candidate"]);
    git(["config", "user.email", "fixture@example.invalid"]);
    git(["config", "user.name", "Fixture"]);
    process.env.SUPERWORK_GIT_RUNNER = fileURLToPath(new URL("../support/fakeGitRunner.mjs", import.meta.url));
    process.env.SUPERWORK_GIT_FAKE = JSON.stringify({ remote: "https://github.com/owner/repo.git\n", delegate: true });

    const report = await runAcceptanceGate(key, { kind: "project" });
    const result = await publishProjectRelease(key, report);
    assert.equal(result.tag, "alpha-2.10");
    assert.equal(result.nextTag, "alpha-2.11");
    assert.equal(result.removedMilestones, 1);
    assert.ok(result.runId);
    assert.equal(git(["rev-parse", "refs/tags/alpha-2.10^{commit}"], bare), result.commit);
    assert.deepEqual(JSON.parse(git(["show", "refs/tags/alpha-2.10:.Superwork/roadmap.json"], bare)), snapshot);
    const current = JSON.parse(await readFile(roadmap, "utf8"));
    assert.equal(current.launchPlans.current.tag, "alpha-2.11");
    assert.deepEqual(current.roadmap.milestones, []);
  },
);

superworkTest(
  { testId: "test-interface-project-validation-project-executor-scopes", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "Interface、Domain、Environment 与 Project 范围分别运行所选项目目录中绑定的测试，并返回完整通过报告。" },
  import.meta.url,
  "project test executor filters all four hierarchy scopes against the selected project catalog",
  async t => {
  const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-test-executor-scope-"));
  const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
  const projectKey = `scope-${randomUUID()}`;
  const fixture = await createFixture(projectsRoot, projectKey);
  process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
    else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
    await rm(fixture.reportDirectory, { recursive: true, force: true });
    await rm(projectsRoot, { recursive: true, force: true });
  });

  const map = await readProjectMap(projectKey, { includeTestCatalog: true });
  assert.equal(map.environments[0].domains.some(domain => domain.id === "project-validation"), false);
  assert.equal(map.testCatalog.project.length, 1);

  for (const [target, expectedCount] of [
    [{ kind: "function", id: "demo-api" }, 1],
    [{ kind: "domain", id: "demo" }, 2],
    [{ kind: "environment", id: "runtime" }, 3],
    [{ kind: "project" }, 4],
  ]) {
    const report = await runProjectTests(projectKey, target);
    assert.equal(report.state, "passed");
    assert.equal(report.summary.total, expectedCount);
    assert.deepEqual(report.sourceFingerprints && Object.keys(report.sourceFingerprints).length > 0, true);
  }

  const documents = path.join(fixture.projectRoot, ".Superwork");
  const changeDocument = async (file, change) => {
    const target = path.join(documents, file);
    const document = JSON.parse(await readFile(target, "utf8"));
    change(document);
    await writeFile(target, JSON.stringify(document));
  };
  await changeDocument("project.json", document => {
    document.projectGraph.domains.push({ id: "other", environmentId: "runtime", name: "Other", accent: "#336699" });
  });
  await changeDocument("environments/runtime.json", document => document.domainIds.push("other"));
  await mkdir(path.join(fixture.projectRoot, "Runtime/src/Other"), { recursive: true });
  await writeFile(path.join(documents, "domains/other.json"), JSON.stringify({
    id: "other", environmentId: "runtime", name: "Other", intro: "Second domain.", data: [], features: [], interfaces: [],
  }));
  await changeDocument("test.json", document => {
    const [entry] = document.testCatalog.domains;
    document.testCatalog.domains.push({ ...entry, id: "test-domain-other", targets: [{ kind: "domain", id: "other" }] });
  });
  const tasks = ["demo", "other"].map(id => ({
    id, title: id, details: "", milestoneIds: ["checkpoint"], status: "completed", acceptanceCriteria: ["Pass"],
    relatedDocuments: [], testTargets: [{ kind: "domain", id }], acceptanceEvidence: [],
  }));
  await writeFile(path.join(documents, "roadmap.json"), JSON.stringify({
    schemaVersion: 6, roadmap: { milestones: [{ id: "checkpoint", title: "Checkpoint", details: "", status: "current" }] },
    launchPlans: { current: { summary: "Fixture", overview: "", milestoneIds: ["checkpoint"], tasks } },
  }));
  const testRoot = path.join(fixture.projectRoot, "Runtime/Test");
  await writeFile(path.join(testRoot, "pass.mjs"), 'import { appendFileSync } from "node:fs"; appendFileSync("Test/invocations", "run\\n");');
  const combined = await runAcceptanceGate(projectKey, { kind: "milestone", id: "checkpoint" }, ["test-domain-demo", "test-domain-other", "test-function-demo"]);
  assert.equal(combined.state, "passed");
  assert.deepEqual(combined.cases.map(entry => entry.testId).sort(), ["test-domain-demo", "test-domain-other", "test-function-demo"]);
  assert.equal(await readFile(path.join(testRoot, "invocations"), "utf8"), "run\nrun\n");
  assert.equal((await readProjectTestRun(projectKey, combined.runId)).scope.kind, "milestone");
  },
);

superworkTest(
  { testId: "test-interface-project-validation-empty-project-catalog", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "无 Project 测试目录的项目仍可读取地图和当前状态；状态为未测且 0 个用例，运行入口说明没有可自动执行项。" },
  import.meta.url,
  "projects without a catalog return untested zero-case status and a clear run message",
  async t => {
    const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-test-no-catalog-"));
    const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const projectKey = `no-catalog-${randomUUID()}`;
    const fixture = await createFixture(projectsRoot, projectKey, "pass", "missing");
    process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
    t.after(async () => {
      if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(projectsRoot, { recursive: true, force: true });
    });
    const map = await readProjectMap(projectKey);
    assert.equal(map.environments[0].domains.some(domain => domain.id === "project-validation"), false);
    const status = await readCurrentProjectTestStatus(projectKey);
    assert.equal(status.state, "untested");
    assert.deepEqual(status.summary, { total: 0, passed: 0, failed: 0, review: 0, untested: 0 });
    await assert.rejects(runProjectTests(projectKey, { kind: "project" }), /没有登记测试项/u);
  },
);

superworkTest(
  { testId: "test-interface-project-validation-task-reuses-current-evidence", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "任务完成门禁复用源码指纹仍匹配的通过证据，并保存可追溯的任务汇总 Run；不重复执行当前通过的测试。" },
  import.meta.url,
  "task acceptance gate reuses current passing test evidence",
  async t => {
    const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-task-gate-reuse-"));
    const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const projectKey = `task-gate-${randomUUID()}`;
    const fixture = await createFixture(projectsRoot, projectKey);
    process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
    t.after(async () => {
      if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(projectsRoot, { recursive: true, force: true });
    });

    const testId = "test-project-fixture";
    const testFile = path.join(fixture.projectRoot, "Runtime/Test/pass.mjs");
    await writeFile(testFile, 'import { appendFileSync } from "node:fs"; appendFileSync("Test/invocations", "run");');
    const initial = await runProjectTests(projectKey, { kind: "task", id: "task-gate" }, {}, [testId]);
    assert.equal(initial.state, "passed");

    const gate = await runTaskAcceptanceGate(projectKey, "task-gate", [testId]);
    assert.equal(gate.state, "passed");
    assert.equal(gate.scope.kind, "task");
    assert.equal(gate.summary.total, 1);
    assert.equal(gate.cases[0].actualOutput.includes(initial.runId), true);
    assert.equal(await readFile(path.join(fixture.projectRoot, "Runtime/Test/invocations"), "utf8"), "run");
    assert.equal((await readProjectTestRun(projectKey, gate.runId)).scope.kind, "task");
  },
);

superworkTest(
  { testId: "test-interface-project-validation-history-without-current-catalog", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "移除当前 Test JSON 后历史运行仍可读取；当前状态回到未测且 0 个自动用例，不复用历史通过状态。" },
  import.meta.url,
  "historical runs remain readable after the current Test JSON is removed",
  async t => {
    const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-test-history-no-catalog-"));
    const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const projectKey = `history-empty-${randomUUID()}`;
    const fixture = await createFixture(projectsRoot, projectKey);
    process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
    t.after(async () => {
      if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(projectsRoot, { recursive: true, force: true });
    });
    const report = await runProjectTests(projectKey, { kind: "project" });
    assert.equal(report.state, "passed");
    await rm(path.join(projectsRoot, projectKey, ".Superwork/test.json"));
    const current = await readCurrentProjectTestStatus(projectKey);
    assert.equal(current.state, "untested");
    assert.deepEqual(current.summary, { total: 0, passed: 0, failed: 0, review: 0, untested: 0 });
    const historical = await readProjectTestRun(projectKey, report.runId);
    assert.equal(historical.state, "passed");
  },
);

superworkTest(
  { testId: "test-interface-project-validation-generated-case-identities", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "测试用例改用登记的稳定 ID 后，旧的文件路径派生 ID 不再重复显示为未测；新结果保留，历史运行仍可读取。" },
  import.meta.url,
  "current test status ignores a superseded generated identity while preserving history",
  async t => {
    const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-test-identity-"));
    const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const projectKey = `identity-${randomUUID()}`;
    const fixture = await createFixture(projectsRoot, projectKey);
    process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
    t.after(async () => {
      if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(projectsRoot, { recursive: true, force: true });
    });

    const { fingerprints } = await captureTestSourceFingerprints(projectKey);
    const now = Date.now();
    const title = "stable identity case";
    const file = "Runtime/Test/pass.mjs";
    const base = {
      schemaVersion: 5,
      projectKey,
      scope: { kind: "project" },
      commit: null,
      finishedAt: new Date(now).toISOString(),
      state: "passed",
      exitCode: 0,
      complete: true,
      summary: { total: 1, passed: 1, failed: 0, review: 0, untested: 0 },
      sourceFingerprints: fingerprints,
      cases: [{ title, file, state: "passed", expectedOutput: "Pass", actualOutput: "Pass", targetIds: ["demo-api"], sourceScopes: ["function:demo-api"], requiresReview: false, review: { state: "not-required" }, events: [] }],
    };
    await ingestTestRun({ ...base, runId: randomUUID(), startedAt: new Date(now - 1_000).toISOString(), cases: [{ ...base.cases[0], testId: `${file}#${title}` }] });
    await ingestTestRun({ ...base, runId: randomUUID(), startedAt: new Date(now).toISOString(), cases: [{ ...base.cases[0], testId: "test-project-fixture" }] });

    const status = await readCurrentProjectTestStatus(projectKey);
    assert.equal(status.summary.total, 1);
    assert.equal(status.summary.passed, 1);
    assert.equal(status.summary.untested, 0);
    assert.equal(status.cases[0].testId, "test-project-fixture");
    assert.equal((await listProjectTestRuns(projectKey)).length, 2, "both reports remain in run history");
  },
);

superworkTest(
  { testId: "test-interface-project-validation-retired-case-identities", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "完整测试运行更新同一文件的用例清单后，已删除或改名的旧用例不再占据当前状态；旧运行报告仍可读取。" },
  import.meta.url,
  "current test status retires generated identities absent from the latest complete run of a test file",
  async t => {
    const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-test-retired-case-"));
    const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const projectKey = `retired-${randomUUID()}`;
    const fixture = await createFixture(projectsRoot, projectKey);
    process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
    t.after(async () => {
      if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(projectsRoot, { recursive: true, force: true });
    });

    const { fingerprints } = await captureTestSourceFingerprints(projectKey);
    const now = Date.now();
    const file = "Runtime/Test/pass.mjs";
    const base = {
      schemaVersion: 5,
      projectKey,
      scope: { kind: "project" },
      commit: null,
      finishedAt: new Date(now).toISOString(),
      state: "passed",
      exitCode: 0,
      complete: true,
      summary: { total: 1, passed: 1, failed: 0, review: 0, untested: 0 },
      sourceFingerprints: fingerprints,
    };
    const makeCase = title => ({
      testId: `${file}#${title}`, title, file, state: "passed", expectedOutput: "Pass", actualOutput: "Pass",
      targetIds: ["demo-api"], sourceScopes: ["function:demo-api"], requiresReview: false,
      review: { state: "not-required" }, events: [],
    });
    const oldReport = { ...base, runId: randomUUID(), startedAt: new Date(now - 1_000).toISOString(), cases: [makeCase("old title")] };
    const currentReport = { ...base, runId: randomUUID(), startedAt: new Date(now).toISOString(), cases: [makeCase("current title")] };
    await ingestTestRun(oldReport);
    await ingestTestRun(currentReport);

    const status = await readCurrentProjectTestStatus(projectKey);
    assert.deepEqual(status.cases.filter(c => c.state === "passed").map(c => c.testId), [currentReport.cases[0].testId]);
    assert.equal(status.cases.find(c => c.testId === "test-project-fixture").freshness, "never");
    assert.equal((await listProjectTestRuns(projectKey)).length, 2, "retired identity stays available in run history");
  },
);

superworkTest(
  { testId: "test-interface-project-validation-current-directory-cases", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "当前状态只汇总现行测试目录中的稳定项和自动化文件用例；已移除的稳定项及未登记文件用例不再计数，历史运行仍可读取。" },
  import.meta.url,
  "current test status is limited to stable catalog entries and registered automated test files",
  async t => {
    const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-current-test-directory-"));
    const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const projectKey = `directory-${randomUUID()}`;
    const fixture = await createFixture(projectsRoot, projectKey);
    await writeFile(path.join(fixture.projectRoot, "Runtime/Test/retired.mjs"), "process.exit(0);\n");
    process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
    t.after(async () => {
      if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(projectsRoot, { recursive: true, force: true });
    });

    const { fingerprints } = await captureTestSourceFingerprints(projectKey);
    const now = new Date().toISOString();
    const makeCase = (testId, title, file) => ({
      testId, title, file, state: "passed", expectedOutput: "Pass", actualOutput: "Pass",
      targetIds: [projectKey], sourceScopes: [`project:${projectKey}`], requiresReview: false,
      review: { state: "not-required" }, events: [],
    });
    const runId = randomUUID();
    await ingestTestRun({
      schemaVersion: 5, runId, projectKey, scope: { kind: "project" }, commit: null,
      startedAt: now, finishedAt: now, state: "passed", exitCode: 0, complete: true,
      summary: { total: 4, passed: 4, failed: 0, review: 0, untested: 0 }, sourceFingerprints: fingerprints,
      cases: [
        makeCase("test-project-fixture", "Current stable catalog entry", undefined),
        makeCase("Runtime/Test/pass.mjs#registered generated case", "registered generated case", "Runtime/Test/pass.mjs"),
        makeCase("test-project-removed", "Removed stable catalog entry", undefined),
        makeCase("Runtime/Test/retired.mjs#unregistered generated case", "unregistered generated case", "Runtime/Test/retired.mjs"),
      ],
    });

    const status = await readCurrentProjectTestStatus(projectKey);
    assert.deepEqual(status.cases.map(testCase => testCase.testId), [
      "Runtime/Test/pass.mjs#registered generated case",
      "test-project-fixture",
    ]);
    assert.deepEqual(status.summary, { total: 2, passed: 2, failed: 0, review: 0, untested: 0 });
    assert.equal((await listProjectTestRuns(projectKey)).length, 1, "the complete historical run remains readable");
    assert.equal((await listProjectTestRuns(projectKey))[0].runId, runId);
  },
);

superworkTest(
  { testId: "test-interface-project-validation-removed-target-cases", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "当前状态不显示只绑定到已移除 Environment、Domain 或 Interface 的测试项；原始运行历史保持可读。" },
  import.meta.url,
  "current test status excludes records bound only to removed project targets",
  async t => {
    const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-test-removed-target-"));
    const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const projectKey = `removed-target-${randomUUID()}`;
    const fixture = await createFixture(projectsRoot, projectKey);
    process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
    t.after(async () => {
      if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(projectsRoot, { recursive: true, force: true });
    });

    const { fingerprints } = await captureTestSourceFingerprints(projectKey);
    const now = new Date().toISOString();
    await ingestTestRun({
      schemaVersion: 5, runId: randomUUID(), projectKey, scope: { kind: "project" }, commit: null,
      startedAt: now, finishedAt: now, state: "passed", exitCode: 0, complete: true,
      summary: { total: 1, passed: 1, failed: 0, review: 0, untested: 0 }, sourceFingerprints: { ...fingerprints, "domain:removed-domain": "a".repeat(64) },
      cases: [{ testId: "retired-domain-case", title: "Removed domain", state: "passed", expectedOutput: "Pass", actualOutput: "Pass", targetIds: ["removed-domain"], sourceScopes: ["domain:removed-domain"], requiresReview: false, review: { state: "not-required" }, events: [] }],
    });

    const status = await readCurrentProjectTestStatus(projectKey);
    assert.deepEqual(status.summary, { total: 1, passed: 0, failed: 0, review: 0, untested: 1 });
    assert.equal(status.cases[0].freshness, "never");
    assert.equal((await listProjectTestRuns(projectKey)).length, 1, "removed target evidence stays in run history");
  },
);

superworkTest(
  { testId: "test-interface-project-validation-two-version-history", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "历史索引只保留当前 Plan 与紧邻上一发布版本的报告；Plan 推进后窗口滚动、旧报告文件和索引指针被清除。" },
  import.meta.url,
  "test history retains only current and immediately previous published version reports",
  async t => {
    const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-test-retention-"));
    const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const projectKey = `retention-${randomUUID()}`;
    const fixture = await createFixture(projectsRoot, projectKey);
    process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
    const git = args => execFileSync("git", args, { cwd: fixture.projectRoot, encoding: "utf8" }).trim();
    const commit = marker => {
      execFileSync("git", ["add", "-A"], { cwd: fixture.projectRoot });
      execFileSync("git", ["-c", "user.name=Retention Test", "-c", "user.email=retention@example.test", "commit", "--allow-empty", "-m", marker], { cwd: fixture.projectRoot, stdio: "ignore" });
      return git(["rev-parse", "HEAD"]);
    };
    t.after(async () => {
      if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(projectsRoot, { recursive: true, force: true });
    });

    await writeFile(path.join(fixture.projectRoot, ".Superwork/roadmap.json"), JSON.stringify({
      schemaVersion: 6,
      roadmap: { milestones: [{ id: "release-history", title: "Release history", details: "", status: "current" }] },
      launchPlans: { current: { tag: "alpha-2.1", summary: "History", overview: "Fixture", milestoneIds: ["release-history"], tasks: [] } },
    }));
    execFileSync("git", ["init", "--quiet", "-b", "main"], { cwd: fixture.projectRoot });
    const ancientCommit = commit("pre-release history");
    commit("publish alpha 1.0");
    git(["tag", "alpha-1.0"]);
    commit("alpha 2.0 work");
    const previousReleaseCommit = commit("publish alpha 2.0");
    git(["tag", "alpha-2.0"]);
    const currentReleaseWorkCommit = commit("alpha 2.1 work");

    const { fingerprints } = await captureTestSourceFingerprints(projectKey);
    const reportAt = (runId, reportCommit, startedAt) => ({
      schemaVersion: 5, runId, projectKey, scope: { kind: "project" }, commit: reportCommit,
      startedAt, finishedAt: startedAt, state: "passed", exitCode: 0, complete: true,
      summary: { total: 1, passed: 1, failed: 0, review: 0, untested: 0 }, sourceFingerprints: fingerprints,
      cases: [{ testId: "test-project-fixture", title: "Retention case", state: "passed", expectedOutput: "Pass", actualOutput: "Pass", targetIds: ["project-validation"], sourceScopes: [`project:${projectKey}`], requiresReview: false, review: { state: "not-required" }, events: [] }],
    });
    const expired = reportAt(randomUUID(), ancientCommit, "2026-01-01T00:00:00.000Z");
    const previous = reportAt(randomUUID(), previousReleaseCommit, "2026-02-01T00:00:00.000Z");
    const current = reportAt(randomUUID(), currentReleaseWorkCommit, "2026-03-01T00:00:00.000Z");
    await mkdir(fixture.reportDirectory, { recursive: true });
    for (const report of [expired, previous, current]) await writeFile(path.join(fixture.reportDirectory, `${report.runId}.json`), JSON.stringify(report));
    await writeFile(path.join(fixture.reportDirectory, "index.json"), JSON.stringify({
      schemaVersion: 3,
      runs: [expired, previous, current].map(report => ({ runId: report.runId, startedAt: report.startedAt })),
      ignoredRunIds: [], latestCases: { "test-project-fixture": { runId: expired.runId, startedAt: expired.startedAt } },
    }));

    let runs = await listProjectTestRuns(projectKey, 10);
    assert.deepEqual(new Set(runs.map(report => report.runId)), new Set([previous.runId, current.runId]));
    assert.deepEqual((await readdir(fixture.reportDirectory)).filter(file => file.endsWith(".json") && file !== "index.json").sort(), [`${current.runId}.json`, `${previous.runId}.json`].sort());
    await assert.rejects(readFile(path.join(fixture.reportDirectory, `${expired.runId}.json`)), { code: "ENOENT" });
    await assert.rejects((await import("../../../Backend/src/ProjectValidation/TestRunner/testRunService.ts")).readProjectTestRun(projectKey, expired.runId), /找不到|ENOENT/u);
    assert.equal((await readCurrentProjectTestStatus(projectKey)).cases[0].testId, "test-project-fixture");
    assert.equal((await listProjectTestRuns(projectKey, 1)).length, 1, "history pagination remains bounded after cleanup");

    git(["tag", "alpha-2.1", currentReleaseWorkCommit]);
    await writeFile(path.join(fixture.projectRoot, ".Superwork/roadmap.json"), JSON.stringify({
      schemaVersion: 6,
      roadmap: { milestones: [{ id: "release-history", title: "Release history", details: "", status: "current" }] },
      launchPlans: { current: { tag: "alpha-2.2", summary: "History", overview: "Fixture", milestoneIds: ["release-history"], tasks: [] } },
    }));
    const nextReleaseWorkCommit = commit("alpha 2.2 work");
    const next = reportAt(randomUUID(), nextReleaseWorkCommit, "2026-04-01T00:00:00.000Z");
    await ingestTestRun(next);
    runs = await listProjectTestRuns(projectKey, 10);
    assert.deepEqual(new Set(runs.map(report => report.runId)), new Set([current.runId, next.runId]));
    await assert.rejects((await import("../../../Backend/src/ProjectValidation/TestRunner/testRunService.ts")).readProjectTestRun(projectKey, previous.runId), /找不到|ENOENT/u);
    const index = JSON.parse(await readFile(path.join(fixture.reportDirectory, "index.json"), "utf8"));
    assert.equal(index.runs.some(item => item.runId === previous.runId), false, "expired report pointers are removed from the derived index");
  },
);

superworkTest(
  { testId: "test-interface-project-validation-executor-failure-timeout", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "失败命令和超时命令均记录 failed 状态、退出码/超时诊断和 test:fail 事件，且报告完整可读。" },
  import.meta.url,
  "project test executor records failing and timed-out commands as failed with diagnostics",
  async t => {
  const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-test-executor-outcomes-"));
  const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
  const fixtureIds = [`failure-${randomUUID()}`, `timeout-${randomUUID()}`];
  const fixtures = await Promise.all(fixtureIds.map(key => createFixture(projectsRoot, key, key.startsWith("failure-") ? "fail" : "hang")));
  process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
    else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
    await Promise.all(fixtures.map(fixture => rm(fixture.reportDirectory, { recursive: true, force: true })));
    await rm(projectsRoot, { recursive: true, force: true });
  });

  assert.equal(MAX_RUN_MS, 900_000);
  assert.equal(MAX_ENTRY_MS, 300_000);
  const failed = await runProjectTests(fixtureIds[0], { kind: "project" }, { maxEntryMs: 2_000 });
  assert.equal(failed.state, "failed");
  assert.equal(failed.cases[0].state, "failed");
  assert.match(failed.cases[0].actualOutput, /退出码：7/u);
  assert.ok(failed.cases[0].events.some(event => event.type === "test:fail"));

  const timedOut = await runProjectTests(fixtureIds[1], { kind: "project" }, { maxEntryMs: 100 });
  assert.equal(timedOut.state, "failed");
  assert.equal(timedOut.cases[0].state, "failed");
  assert.match(timedOut.cases[0].actualOutput, /超时终止/u);
  assert.ok(timedOut.cases[0].events.some(event => event.type === "test:fail"));
  },
);

superworkTest(
  { testId: "acceptance-lifecycle", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "相同命令只运行一次，复核结论更新原报告，过期证据保留。" },
  import.meta.url, "Owned tests share a command and retain review evidence", async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), "sw-acceptance-"));
    const key = "behavior-" + randomUUID();
    const old = process.env.SUPERWORK_PROJECTS_ROOT;
    const fixture = await createFixture(root, key);
    process.env.SUPERWORK_PROJECTS_ROOT = root;
    t.after(async () => {
      if (old === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = old;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    });
    const file = path.join(fixture.projectRoot, ".Superwork/test.json");
    const doc = JSON.parse(await readFile(file, "utf8"));
    const entries = doc.testCatalog.project;
    const suite = entries[0];
    suite.command = ["node", "Test/pass.mjs"];
    suite.files = [];
    suite.owner = { kind: "function", domainId: "demo", componentId: "demo-component", id: "demo-api" };
    await writeFile(path.join(fixture.projectRoot, "Runtime/Test/pass.mjs"), "import {appendFileSync} from 'node:fs'; appendFileSync('invocations', 'run');");
    entries.push({ ...suite, id: "duplicate" });
    const observed = { ...suite, id: "observed", judge: "json",
      command: ["node", "-e", 'console.log(JSON.stringify({state:"review", reason:"Check readiness", evidence:"event 1"}))'] };
    entries.push(observed);
    const save = () => writeFile(file, JSON.stringify(doc));
    await save();
    const read = () => readCurrentProjectTestStatus(key);
    assert.equal((await read()).cases[0].freshness, "never");
    const run = await runProjectTests(key, {kind:"project"});
    assert.equal(run.summary.total, 3);
    assert.equal(await readFile(path.join(fixture.projectRoot, "Runtime/invocations"), "utf8"), "run");
    assert.equal(run.state, "review");
    const evidence = { projectKey:key, runId:run.runId, testId:observed.id, rationale:"Ready", evidence:"event 1", decision:"accepted" };
    await resolveTestReview(evidence);
    assert.equal((await read()).state, "passed");
    observed.expectedOutput = "New expectation";
    await save();
    const updated = await read();
    assert.equal(updated.cases.find(item => item.testId === observed.id).freshness, "stale");
    assert.equal(updated.cases[0].state, "passed");
    await writeFile(path.join(fixture.projectRoot, "Runtime/Test/pass.mjs"), "process.exit(1)");
    assert.equal((await read()).cases[0].freshness, "stale");
    assert.equal((await readProjectTestRun(key,run.runId)).state,"passed");
  });


superworkTest(
  { testId: "task-domain-selection", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "任务按关联 Domain 和 Function 选择内部或外部 Function 所有者的测试。" },
  import.meta.url, "task selection spans declared domains and functions and excludes unrelated owners", () => {
    const owned = (id, domainId, kind = "feature") => ({
      id,
      judge: "exit-code",
      targets: [],
      owner: kind === "function" ? { kind, domainId, componentId: `${domainId}-component`, id } : { kind, domainId, id },
    });
    const external = { id:"provider-api", judge:"exit-code", targets:[{kind:"function",id:"provider-api"}], owner:{kind:"function",externalEnvironmentId:"provider",id:"provider-api"} };
    const snapshot = { environments:[{domains:[{id:"a",components:[]},{id:"b",components:[]},{id:"c",components:[]}]}], project:{projectGraph:{externalEnvironments:[{id:"provider",functions:[{id:"provider-api",callers:[{domainId:"a"}]}]}]}}, testCatalog:{
      functions:[external], environments:[], domains:[], project:[owned("one","a"), owned("two","b","function"), owned("outside","c")],
    }};
    const task = {testTargets:["a","b"].map(id => ({kind:"domain",id})), relatedDocuments:[]};
    assert.deepEqual(selectTaskTests(snapshot,task,true).map(test => test.id), ["provider-api","one","two"]);
    assert.deepEqual(selectTaskTests(snapshot,{...task,testTargets:[{kind:"function",id:"provider-api"}]},true).map(test => test.id), ["provider-api"]);
    assert.throws(() => selectTaskTests(snapshot,{...task,testTargets:[{kind:"project"}]},true), /Domain/u);
  });

superworkTest(
  { testId: "task-component-selection", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "任务按 Component 选择其自身、所属 Feature 和所提供 Function 的测试，并排除同 Domain 的其他 Component。" },
  import.meta.url, "task component scope selects only tests owned by that component and its records", () => {
    const component = { id: "editor", domainId: "ui", functions: [{ id: "editor-api" }], features: [{ id: "editor-workflow" }] };
    const sibling = { id: "settings", domainId: "ui", functions: [{ id: "settings-api" }], features: [{ id: "settings-workflow" }] };
    const entry = (id, owner) => ({ id, title: id, owner, targets: [], judge: "exit-code" });
    const snapshot = {
      environments: [{ domains: [{ id: "ui", components: [component, sibling] }] }],
      project: { projectGraph: { externalEnvironments: [] } },
      testCatalog: { components: [
        entry("editor-component", { kind: "component", domainId: "ui", id: "editor" }),
        entry("editor-feature", { kind: "feature", domainId: "ui", id: "editor-workflow" }),
        entry("editor-function", { kind: "function", domainId: "ui", componentId: "editor", id: "editor-api" }),
        entry("settings-component", { kind: "component", domainId: "ui", id: "settings" }),
        entry("settings-feature", { kind: "feature", domainId: "ui", id: "settings-workflow" }),
        entry("settings-function", { kind: "function", domainId: "ui", componentId: "settings", id: "settings-api" }),
      ] },
    };
    assert.deepEqual(
      selectTaskTests(snapshot, { testTargets: [{ kind: "component", id: "editor" }] }, true).map(test => test.id),
      ["editor-component", "editor-feature", "editor-function"],
    );
    assert.throws(
      () => selectTaskTests(snapshot, { testTargets: [{ kind: "component", id: "missing" }] }, true),
      /有效的 Component/u,
    );
  });

superworkTest(
  { testId: "resource-tag-parallel-test-runs", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "单次项目运行内独立调用并行执行，冲突标签阻塞时可跳过队首，并发报告按目录顺序；项目并发上限跨run共享。" },
  import.meta.url, "parallel invocation scheduler respects resource tags and report order", async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), "superwork-parallel-runs-"));
    const key = `scope-parallel-${randomUUID()}`;
    const fixture = await createFixture(root, key);
    const old = process.env.SUPERWORK_PROJECTS_ROOT;
    process.env.SUPERWORK_PROJECTS_ROOT = root;
    t.after(async () => {
      if (old === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = old;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    });
    const catalogPath = path.join(fixture.projectRoot, ".Superwork/test.json");
    const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
    const entries = ["functions", "domains", "environments", "project"].flatMap(group => catalog.testCatalog[group]);
    assert.equal(entries.length, 4);
    for (const [index, entry] of entries.entries()) {
      entry.command = ["node"];
      entry.files = [`Test/parallel-${index}.mjs`];
      entry.resourceTags = index < 2 ? ["shared-device"] : index === 2 ? ["other-device"] : [];
      await writeFile(path.join(fixture.projectRoot, `Runtime/Test/parallel-${index}.mjs`),
        `console.log("start ${index} " + Date.now()); await new Promise(resolve => setTimeout(resolve, 500)); console.log("end ${index} " + Date.now());\n`);
    }
    await writeFile(catalogPath, JSON.stringify(catalog));
    const projectPath = path.join(fixture.projectRoot, ".Superwork/project.json");
    const project = JSON.parse(await readFile(projectPath, "utf8"));
    project.schemaVersion = 10;
    project.testExecution = { maxParallelTests: 4, timeoutMs: 60_000 };
    await writeFile(projectPath, JSON.stringify(project));

    const singleRunPromise = runProjectTests(key, { kind: "project" });
    let singleStatus;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      singleStatus = await getProjectTestSchedulingStatus(key);
      if (singleStatus.queued.length && singleStatus.running.length >= 3) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(singleStatus.running.some(item => item.testId === entries[2].id), true,
      "an unblocked later invocation should bypass the blocked queue head");
    assert.equal(singleStatus.queued.some(item => item.testId === entries[1].id), true,
      "the second invocation sharing the first invocation's resource should wait");
    const singleReport = await singleRunPromise;
    assert.deepEqual(singleReport.cases.map(item => item.testId), entries.map(item => item.id));
    assert.ok(Date.parse(singleReport.finishedAt) >= Date.parse(singleReport.startedAt));
    assert.ok(singleReport.cases.every(item => item.durationMs > 0));
    const singleIntervals = singleReport.cases.map(item => ({
      start: Number(item.actualOutput.match(/start \d+ (\d+)/u)?.[1]),
      end: Number(item.actualOutput.match(/end \d+ (\d+)/u)?.[1]),
      resourceTags: entries.find(entry => entry.id === item.testId).resourceTags,
    }));
    assert.ok(singleIntervals[0].end <= singleIntervals[1].start || singleIntervals[1].end <= singleIntervals[0].start,
      "same-tag invocations in one run must not overlap");
    const singleEvents = singleIntervals.flatMap(item => [{ at: item.start, delta: 1 }, { at: item.end, delta: -1 }])
      .sort((left, right) => left.at - right.at || left.delta - right.delta);
    let singleActive = 0;
    let singlePeak = 0;
    for (const event of singleEvents) { singleActive += event.delta; singlePeak = Math.max(singlePeak, singleActive); }
    assert.ok(singlePeak >= 3, `one run should execute independent invocations concurrently, peak was ${singlePeak}`);

    project.testExecution = { maxParallelTests: 2, timeoutMs: 60_000 };
    await writeFile(projectPath, JSON.stringify(project));
    const wallStart = Date.now();
    const reports = await Promise.all([
      runProjectTests(key, { kind: "project" }),
      runProjectTests(key, { kind: "project" }),
    ]);
    const wallDuration = Date.now() - wallStart;
    assert.ok(reports.every(report => report.cases.map(item => item.testId).join() === entries.map(item => item.id).join()));
    assert.ok(reports.every(report => report.cases.every(item => item.state === "passed")));
    assert.ok(wallDuration < 5_000, `expected bounded parallel execution, took ${wallDuration}ms`);
    const intervals = reports.flatMap(report => report.cases.map((item, entryIndex) => {
      const start = Number(item.actualOutput.match(/start \d+ (\d+)/u)?.[1]);
      const end = Number(item.actualOutput.match(/end \d+ (\d+)/u)?.[1]);
      assert.ok(Number.isFinite(start) && Number.isFinite(end), item.actualOutput);
      return { start, end, resourceTags: entries[entryIndex].resourceTags ?? [] };
    }));
    const tagged = intervals.filter(item => item.resourceTags.includes("shared-device"));
    for (let left = 0; left < tagged.length; left += 1) for (let right = left + 1; right < tagged.length; right += 1) {
      assert.ok(tagged[left].end <= tagged[right].start || tagged[right].end <= tagged[left].start,
        "entries in different runs sharing a resource tag must not overlap");
    }
    const events = intervals.flatMap((item, index) => [{ at: item.start, delta: 1 }, { at: item.end, delta: -1 }])
      .sort((left, right) => left.at - right.at || left.delta - right.delta);
    let active = 0;
    let peak = 0;
    for (const event of events) { active += event.delta; peak = Math.max(peak, active); }
    assert.equal(peak, 2, `project-wide maxParallelTests must cap concurrent entries across runs at 2, got ${peak}`);

    // This fixture uses the persisted project timeout, with one hanging child
    // and three queued same-tag entries so both active and never-started cases
    // are recorded before the scheduling resources are checked for release.
    for (const [index, entry] of entries.entries()) {
      entry.command = ["node"];
      entry.files = [`Test/project-timeout-${index}.mjs`];
      entry.resourceTags = ["persistent-timeout-device"];
      await writeFile(path.join(fixture.projectRoot, `Runtime/Test/project-timeout-${index}.mjs`),
        index === 0 ? "setInterval(() => {}, 1000);\n" : "await new Promise(resolve => setTimeout(resolve, 10_000));\n");
    }
    await writeFile(catalogPath, JSON.stringify(catalog));
    project.testExecution = { maxParallelTests: 1, timeoutMs: 1_000 };
    await writeFile(projectPath, JSON.stringify(project));
    const timeoutStart = Date.now();
    const persistedTimeoutReport = await runProjectTests(key, { kind: "project" });
    const timeoutWallMs = Date.now() - timeoutStart;
    assert.ok(timeoutWallMs >= 900 && timeoutWallMs < 5_000,
      `persisted 1000ms timeout should bound the run, elapsed ${timeoutWallMs}ms`);
    assert.equal(persistedTimeoutReport.complete, false);
    assert.equal(persistedTimeoutReport.exitCode, 124);
    assert.deepEqual(persistedTimeoutReport.cases.map(item => item.testId), entries.map(item => item.id));
    assert.ok(persistedTimeoutReport.cases.every(item => item.state === "untested"));
    assert.match(persistedTimeoutReport.cases[0].actualOutput, /测试运行已取消/u,
      "the active entry should be recorded as terminated");
    assert.ok(persistedTimeoutReport.cases.slice(1).every(item => item.actualOutput.includes("测试运行已取消")),
      "queued entries should be recorded without starting their commands");
    const afterPersistedTimeout = await getProjectTestSchedulingStatus(key);
    assert.equal(afterPersistedTimeout.running.length, 0);
    assert.equal(afterPersistedTimeout.queued.length, 0);
  });

superworkTest(
  { testId: "test-run-active-cancellation", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "活动测试运行取消后会终止子进程、写入不完整报告并释放调度资源。" },
  import.meta.url, "active test run cancellation stops its child and releases its slot", async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), "superwork-cancel-run-"));
    const key = `cancel-${randomUUID()}`;
    const fixture = await createFixture(root, key, "hang");
    const old = process.env.SUPERWORK_PROJECTS_ROOT;
    process.env.SUPERWORK_PROJECTS_ROOT = root;
    t.after(async () => {
      if (old === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = old;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    });
    const projectPath = path.join(fixture.projectRoot, ".Superwork/project.json");
    const project = JSON.parse(await readFile(projectPath, "utf8"));
    project.schemaVersion = 10;
    project.testExecution = { maxParallelTests: 1, timeoutMs: 60_000 };
    await writeFile(projectPath, JSON.stringify(project));
    const request = await startProjectTestRun(key, { target: { kind: "project" } });
    assert.equal(request.phase, "running");
    const before = await getProjectTestSchedulingStatus(key);
    assert.equal(before.running.some(item => item.runId === request.runId), true);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(cancelProjectTestRun(key, request.runId), true);
    let report;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try { report = await readProjectTestRun(key, request.runId); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    assert.ok(report, "cancelled run should retain a report");
    assert.equal(report.complete, false);
    assert.equal(report.cases[0].state, "untested");
    const after = await getProjectTestSchedulingStatus(key);
    assert.equal(after.running.some(item => item.runId === request.runId), false);
    assert.equal(after.queued.some(item => item.runId === request.runId), false);
  });

superworkTest(
  { testId: "test-run-failure-timeout-release", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "子进程超时终止和失败结束后资源锁均释放，后续冲突调用继续执行。" },
  import.meta.url, "timed out and failed invocations release resource tags", async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), "superwork-release-tags-"));
    const key = `scope-release-${randomUUID()}`;
    const fixture = await createFixture(root, key);
    const old = process.env.SUPERWORK_PROJECTS_ROOT;
    process.env.SUPERWORK_PROJECTS_ROOT = root;
    t.after(async () => {
      if (old === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = old;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    });
    const catalogPath = path.join(fixture.projectRoot, ".Superwork/test.json");
    const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
    const entries = ["functions", "domains", "environments", "project"].flatMap(group => catalog.testCatalog[group]);
    for (const [index, entry] of entries.entries()) {
      entry.command = ["node"];
      entry.files = [`Test/release-${index}.mjs`];
      entry.resourceTags = index < 2 ? ["device"] : ["cpu"];
      const source = index === 0 ? "setInterval(() => {}, 1000);" : index === 2 ? "process.exit(9);" : "process.exit(0);";
      await writeFile(path.join(fixture.projectRoot, `Runtime/Test/release-${index}.mjs`), `${source}\n`);
    }
    await writeFile(catalogPath, JSON.stringify(catalog));
    const projectPath = path.join(fixture.projectRoot, ".Superwork/project.json");
    const project = JSON.parse(await readFile(projectPath, "utf8"));
    project.schemaVersion = 10;
    project.testExecution = { maxParallelTests: 1, timeoutMs: 30_000 };
    await writeFile(projectPath, JSON.stringify(project));

    const report = await runProjectTests(key, { kind: "project" }, { maxEntryMs: 100 });
    assert.equal(report.complete, true, "per-entry failure and timeout still produce a complete run report");
    assert.deepEqual(report.cases.map(item => item.state), ["failed", "passed", "failed", "passed"]);
    assert.match(report.cases[0].actualOutput, /超时终止/u);
    assert.ok(report.cases[1].durationMs > 0, "same-tag entry after timeout should start");
    assert.ok(report.cases[3].durationMs > 0, "same-tag entry after failure should start");
  });

superworkTest(
  { testId: "legacy-test-run-serial-scheduler", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "未配置新并发设置的旧项目仍串行执行测试调用。" },
  import.meta.url, "legacy project test runs remain serial", async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), "superwork-legacy-serial-"));
    const key = `scope-legacy-${randomUUID()}`;
    const fixture = await createFixture(root, key);
    const old = process.env.SUPERWORK_PROJECTS_ROOT;
    process.env.SUPERWORK_PROJECTS_ROOT = root;
    t.after(async () => {
      if (old === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = old;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    });
    const catalogPath = path.join(fixture.projectRoot, ".Superwork/test.json");
    const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
    const entries = ["functions", "domains", "environments", "project"].flatMap(group => catalog.testCatalog[group]);
    for (const [index, entry] of entries.entries()) {
      entry.command = ["node"];
      entry.files = [`Test/serial-${index}.mjs`];
      await writeFile(path.join(fixture.projectRoot, `Runtime/Test/serial-${index}.mjs`), "await new Promise(resolve => setTimeout(resolve, 150));\n");
    }
    await writeFile(catalogPath, JSON.stringify(catalog));
    const run = runProjectTests(key, { kind: "project" });
    let status;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      status = await getProjectTestSchedulingStatus(key);
      if (status.queued.length >= 2) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(status.maxParallelTests, 1);
    assert.equal(status.running.length, 1);
    assert.equal(status.queued.length, 3);
    const report = await run;
    assert.equal(report.cases.length, 4);
    assert.equal(report.complete, true);
  });

superworkTest(
  { testId: "test-run-queued-cancellation", targetIds: ["project-validation-test-runs"], requiresReview: false, expectedOutput: "等待中的测试运行可取消并保存未测报告，且不会执行其子进程。" },
  import.meta.url, "queued test run cancellation writes an untested report", async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), "superwork-cancel-queued-"));
    const key = `cancel-queued-${randomUUID()}`;
    const fixture = await createFixture(root, key);
    const old = process.env.SUPERWORK_PROJECTS_ROOT;
    process.env.SUPERWORK_PROJECTS_ROOT = root;
    t.after(async () => {
      if (old === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = old;
      await rm(fixture.reportDirectory, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    });
    await writeFile(path.join(fixture.projectRoot, "Runtime/Test/pass.mjs"), "await new Promise(resolve => setTimeout(resolve, 600));\n");
    const projectPath = path.join(fixture.projectRoot, ".Superwork/project.json");
    const project = JSON.parse(await readFile(projectPath, "utf8"));
    project.schemaVersion = 10;
    project.testExecution = { maxParallelTests: 1, timeoutMs: 60_000 };
    await writeFile(projectPath, JSON.stringify(project));

    const first = await startProjectTestRun(key, { target: { kind: "project" } });
    const second = await startProjectTestRun(key, { target: { kind: "project" } });
    assert.equal(first.phase, "running");
    assert.equal(second.phase, "queued");
    assert.equal(cancelProjectTestRun(key, second.runId), true);
    let canceledReport;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try { canceledReport = await readProjectTestRun(key, second.runId); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 40)); }
    }
    assert.ok(canceledReport);
    assert.equal(canceledReport.complete, false);
    assert.equal(canceledReport.cases[0].state, "untested");
    let firstReport;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try { firstReport = await readProjectTestRun(key, first.runId); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 40)); }
    }
    assert.ok(firstReport);
    assert.equal(firstReport.complete, true);
    const final = await getProjectTestSchedulingStatus(key);
    assert.equal(final.queued.some(item => item.runId === second.runId), false);
    assert.equal(final.running.some(item => item.runId === first.runId), false);
  });
