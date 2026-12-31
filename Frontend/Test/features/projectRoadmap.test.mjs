import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nodeTest from "node:test";
import {
  applyProjectRoadmapPatch,
  finalizeProjectRelease,
  listEarlierGitHubLaunchVersions,
  listGitHubLaunchVersions,
  listPreviousGitHubLaunchVersion,
  readGitHubLaunchPlan,
  readProjectRoadmap,
  RoadmapError,
} from "../../../Backend/src/ProjectData/VersionManagement/roadmapService.ts";

const initialDocument = {
  schemaVersion: 6,
  roadmap: { milestones: [{ id: "build-workbench", title: "Build the workbench", details: "Support project planning.", status: "current" }] },
  launchPlans: {
    current: {
      summary: "紧凑版本计划",
      overview: "Ship a compact plan",
      milestoneIds: ["build-workbench"],
      tasks: [{
        id: "add-structured-data",
        title: "Add structured data",
        details: "Store the version plan.",
        milestoneIds: ["build-workbench"],
        acceptanceCriteria: ["The current plan validates and persists."],
        status: "planned",
        relatedDocuments: [],
        testTargets: [{ kind: "project" }],
        acceptanceEvidence: [],
      }],
    },
  },
};

let serialTests = Promise.resolve();
function test(name, run) {
  nodeTest(name, { concurrency: false }, async context => {
    const previous = serialTests;
    let release;
    const current = new Promise(resolve => { release = resolve; });
    serialTests = previous.then(() => current);
    await previous;
    context.after(() => release());
    await run(context);
  });
}

async function useFixture(t, name, projectKey = name) {
  const root = await mkdtemp(path.join(os.tmpdir(), `superwork-${name}-`));
  const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
  process.env.SUPERWORK_PROJECTS_ROOT = root;
  await mkdir(path.join(root, projectKey, ".Superwork"), { recursive: true });
  await mkdir(path.join(root, projectKey, ".Superwork", "environments"), { recursive: true });
  await writeFile(path.join(root, projectKey, ".Superwork", "project.json"), JSON.stringify({
    schemaVersion: 8,
    id: projectKey,
    name: "Roadmap Fixture",
    purposeMarkdown: "A project workbench.",
    startupInstructionsMarkdown: "Fixture project.",
    environmentIds: ["core"],
    projectGraph: { environments: [{ id: "core", name: "Core" }], externalEnvironments: [], domains: [], interfaces: [], callbackRelations: [] },
  }));
  await writeFile(path.join(root, projectKey, ".Superwork", "environments", "core.json"), JSON.stringify({
    id: "core", name: "Core", file: "environments/core.json", introduction: "Test fixture.", deploymentConfigs: [], domainIds: [],
  }));
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
    else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
    for (let attempt = 0; ; attempt++) {
      try {
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
        break;
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "EBUSY" && attempt < 5)) throw error;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
  });
  return { root, projectKey, projectDir: path.join(root, projectKey) };
}

function useFakeGit(t, config) {
  const previousRunner = process.env.SUPERWORK_GIT_RUNNER;
  const previousFake = process.env.SUPERWORK_GIT_FAKE;
  process.env.SUPERWORK_GIT_RUNNER = fileURLToPath(new URL("../support/fakeGitRunner.mjs", import.meta.url));
  process.env.SUPERWORK_GIT_FAKE = JSON.stringify(config);
  t.after(() => {
    if (previousRunner === undefined) delete process.env.SUPERWORK_GIT_RUNNER;
    else process.env.SUPERWORK_GIT_RUNNER = previousRunner;
    if (previousFake === undefined) delete process.env.SUPERWORK_GIT_FAKE;
    else process.env.SUPERWORK_GIT_FAKE = previousFake;
  });
}

test("Roadmap entity operations validate atomically and serialize concurrent edits", async t => {
  const { projectKey, projectDir } = await useFixture(t, "roadmap");
  const roadmapPath = path.join(projectDir, ".Superwork", "roadmap.json");
  await writeFile(roadmapPath, JSON.stringify(initialDocument));
  const empty = await readProjectRoadmap(projectKey);
  assert.equal(empty.path, ".Superwork/roadmap.json");
  await applyProjectRoadmapPatch(projectKey, [
    { op: "add_milestone", milestone: { id: "another-milestone", title: "Another milestone", details: "Details", status: "planned" } },
    { op: "update_plan", fields: { summary: "Edited" } },
  ]);
  await Promise.all([
    applyProjectRoadmapPatch(projectKey, [{ op: "add_milestone", milestone: { id: "concurrent-a", title: "Concurrent A", details: "", status: "planned" } }]),
    applyProjectRoadmapPatch(projectKey, [{ op: "add_milestone", milestone: { id: "concurrent-b", title: "Concurrent B", details: "", status: "planned" } }]),
  ]);
  const after = await readProjectRoadmap(projectKey);
  assert.deepEqual(after.document.roadmap.milestones.map(milestone => milestone.id), ["build-workbench", "another-milestone", "concurrent-a", "concurrent-b"]);
  assert.equal(after.document.launchPlans.current.summary, "Edited");
  const persisted = JSON.parse(await readFile(roadmapPath, "utf8"));
  assert.equal(persisted.schemaVersion, 6);
  await applyProjectRoadmapPatch(projectKey, [
    { op: "add_milestone", milestone: { id: "atomic-milestone", title: "Atomic milestone", details: "", status: "planned" } },
    { op: "add_task", task: { ...initialDocument.launchPlans.current.tasks[0], id: "atomic-task", title: "Atomic task", milestoneIds: ["atomic-milestone"] } },
  ]);
  const atomicDocument = (await readProjectRoadmap(projectKey)).document;
  assert.ok(atomicDocument.roadmap.milestones.some(item => item.id === "atomic-milestone"));
  assert.ok(atomicDocument.launchPlans.current.tasks.some(item => item.id === "atomic-task"));
  const beforeFailure = await readFile(roadmapPath, "utf8");
  await assert.rejects(applyProjectRoadmapPatch(projectKey, [
    { op: "add_milestone", milestone: { id: "rollback", title: "Rollback", details: "", status: "planned" } },
    { op: "add_task", task: { ...initialDocument.launchPlans.current.tasks[0], id: "invalid-task", milestoneIds: ["missing"] } },
  ]));
  assert.equal(await readFile(roadmapPath, "utf8"), beforeFailure, "failed batches leave no partial write");
  await assert.rejects(applyProjectRoadmapPatch(projectKey, [{ op: "add_milestone", milestone: { id: "build-workbench", title: "Duplicate", details: "", status: "planned" } }]), /ID 已存在/u);
});

test("B01 Roadmap task and related-document references accept a valid Component", async t => {
  const { projectKey, projectDir } = await useFixture(t, "roadmap-component-reference", "B01-Superwork");
  const documents = path.join(projectDir, ".Superwork");
  const projectPath = path.join(documents, "project.json");
  const project = JSON.parse(await readFile(projectPath, "utf8"));
  project.projectGraph.domains = [{ id: "ui", environmentId: "core", name: "UI", accent: "#336699" }];
  project.projectGraph.components = [{ id: "storage", domainId: "ui", title: "Storage" }];
  await writeFile(projectPath, JSON.stringify(project));
  const environmentPath = path.join(documents, "environments", "core.json");
  const environment = JSON.parse(await readFile(environmentPath, "utf8"));
  environment.domainIds = ["ui"];
  await writeFile(environmentPath, JSON.stringify(environment));
  await mkdir(path.join(documents, "domains"), { recursive: true });
  await mkdir(path.join(projectDir, "Runtime", "src", "Storage"), { recursive: true });
  await writeFile(path.join(projectDir, "Runtime", "src", "Storage", "index.mjs"), "export const ready = true;\n");
  await writeFile(path.join(documents, "domains", "ui.json"), JSON.stringify({
    id: "ui", environmentId: "core", name: "UI", intro: "UI domain.",
    components: [{ id: "storage", title: "Storage", intro: "Stores data.", sourceDirectory: "Runtime/src/Storage", data: [], features: [], functions: [] }],
  }));
  await writeFile(path.join(documents, "roadmap.json"), JSON.stringify(initialDocument));

  await applyProjectRoadmapPatch(projectKey, [{ op: "update_task", taskId: "add-structured-data", fields: {
    testTargets: [{ kind: "component", id: "storage" }],
    relatedDocuments: [{ kind: "component", domainId: "ui", id: "storage" }],
  } }]);

  const task = (await readProjectRoadmap(projectKey)).document.launchPlans.current.tasks[0];
  assert.deepEqual(task.testTargets, [{ kind: "component", id: "storage" }]);
  assert.deepEqual(task.relatedDocuments, [{ kind: "component", domainId: "ui", id: "storage" }]);
});

test("repair_document only replaces an invalid baseline and validates the replacement", async t => {
  const { projectKey, projectDir } = await useFixture(t, "roadmap-legacy-repair");
  const roadmapPath = path.join(projectDir, ".Superwork", "roadmap.json");
  await writeFile(roadmapPath, JSON.stringify({ ...initialDocument, roadmap: { milestones: [{ ...initialDocument.roadmap.milestones[0], status: "in_progress" }] } }));
  const replacement = structuredClone(initialDocument);
  replacement.launchPlans.current.summary = "修复后的 Roadmap";
  await applyProjectRoadmapPatch(projectKey, [{ op: "repair_document", document: replacement }]);
  assert.deepEqual((await readProjectRoadmap(projectKey)).document, replacement);
  await assert.rejects(applyProjectRoadmapPatch(projectKey, [{ op: "repair_document", document: initialDocument }]), /仅允许修复无效 Roadmap/u);
  const invalidReplacement = structuredClone(replacement);
  invalidReplacement.launchPlans.current.milestoneIds = ["missing-milestone"];
  await writeFile(roadmapPath, "{ malformed json");
  await assert.rejects(applyProjectRoadmapPatch(projectKey, [{ op: "repair_document", document: invalidReplacement }]), /不存在|未认领/u);
});

test("Roadmap supports parallel current milestones and requires tested completion", async t => {
  const { projectKey, projectDir } = await useFixture(t, "milestone-checkpoint");
  const currentId = "build-workbench";
  const next = { id: "next-milestone", title: "Next milestone", details: "", status: "planned" };
  const completeCurrent = { op: "update_milestone", milestoneId: currentId, fields: { status: "completed" } };
  const completeTask = { op: "set_task_status", taskId: "add-structured-data", status: "completed" };
  const startNext = { op: "update_milestone", milestoneId: next.id, fields: { status: "current" } };
  await writeFile(path.join(projectDir, ".Superwork", "roadmap.json"), JSON.stringify(initialDocument));
  await applyProjectRoadmapPatch(projectKey, [{ op: "add_milestone", milestone: next }]);

  const roadmapPath = path.join(projectDir, ".Superwork", "roadmap.json");
  const original = await readFile(roadmapPath, "utf8");
  await applyProjectRoadmapPatch(projectKey, [startNext]);
  assert.deepEqual((await readProjectRoadmap(projectKey)).document.roadmap.milestones.map(milestone => milestone.status), ["current", "current"]);
  await assert.rejects(applyProjectRoadmapPatch(projectKey, [{ op: "update_milestone", milestoneId: currentId, fields: { status: "completed" } }]), /未完成任务：Add structured data/u);
  await applyProjectRoadmapPatch(projectKey, [{ op: "update_milestone", milestoneId: currentId, fields: { status: "paused" } }]);
  assert.equal((await readProjectRoadmap(projectKey)).document.launchPlans.current.tasks[0].status, "planned");
  assert.notEqual(await readFile(roadmapPath, "utf8"), original);
  await assert.rejects(applyProjectRoadmapPatch(projectKey, [completeTask]), /complete_project_task/u);
  await assert.rejects(applyProjectRoadmapPatch(projectKey, [{ op: "update_task", taskId: "add-structured-data", fields: { status: "completed" } }]), /complete_project_task/u);

  await assert.rejects(applyProjectRoadmapPatch(projectKey, [completeCurrent]), /未完成任务/u);
  await applyProjectRoadmapPatch(projectKey, [completeTask], { allowTaskCompletion: true, taskCompletionEvidence: "测试通过。Run ID fixture" });
  await applyProjectRoadmapPatch(projectKey, [completeCurrent], { allowCompletion: true });
  await applyProjectRoadmapPatch(projectKey, [startNext]);
  const result = await readProjectRoadmap(projectKey);
  assert.deepEqual(result.document.roadmap.milestones.map(milestone => milestone.status), ["completed", "current"]);
  assert.equal(result.document.launchPlans.current.tasks[0].status, "completed");
});

test("Roadmap allows pausing only after an active task is returned to planned", async t => {
  const { projectKey, projectDir } = await useFixture(t, "pause-active-task");
  const document = structuredClone(initialDocument);
  document.launchPlans.current.tasks[0].status = "in_progress";
  await writeFile(path.join(projectDir, ".Superwork", "roadmap.json"), JSON.stringify(document));
  await assert.rejects(applyProjectRoadmapPatch(projectKey, [
    { op: "update_milestone", milestoneId: "build-workbench", fields: { status: "paused" } },
  ]), /只能关联当前里程碑/u);
  await applyProjectRoadmapPatch(projectKey, [
    { op: "set_task_status", taskId: "add-structured-data", status: "planned" },
    { op: "update_milestone", milestoneId: "build-workbench", fields: { status: "paused" } },
  ]);
  const result = await readProjectRoadmap(projectKey);
  assert.equal(result.document.roadmap.milestones[0].status, "paused");
  assert.equal(result.document.launchPlans.current.tasks[0].status, "planned");
});

test("Roadmap read returns an empty structured document when .Superwork is absent", async t => {
  const { projectKey, projectDir } = await useFixture(t, "roadmap-empty");
  await rm(path.join(projectDir, ".Superwork"), { recursive: true, force: true });
  const result = await readProjectRoadmap(projectKey, { localOnly: true });
  assert.deepEqual(result.document, {
    schemaVersion: 6,
    roadmap: { milestones: [] },
    launchPlans: { current: { summary: "暂无计划", overview: "", milestoneIds: [], tasks: [] } },
  });
});

test("Launch Plan reads the structured JSON snapshot from a GitHub Tag commit", async t => {
  const { projectKey } = await useFixture(t, "launch-plan");
  const previousFetch = globalThis.fetch;
  const commit = "a".repeat(40);
  useFakeGit(t, {
    remote: "git@github.com:owner/repo.git\n",
    refs: `${commit} refs/tags/v1.2.0\n`,
    failCatFile: true,
    delegate: false,
  });
  const snapshot = { ...initialDocument, launchPlans: { current: { ...initialDocument.launchPlans.current, overview: "Version 1.2.0 snapshot" } } };
  globalThis.fetch = async () => new Response(JSON.stringify(snapshot), { status: 200, headers: { "content-type": "application/json" } });
  t.after(async () => {
    globalThis.fetch = previousFetch;
  });

  const versions = await listGitHubLaunchVersions(projectKey, true);
  assert.equal(versions.repository, "github.com/owner/repo");
  assert.equal(versions.versions[0].tag, "v1.2.0");
  assert.equal(versions.versions[0].summary, "紧凑版本计划");

  const historical = await readGitHubLaunchPlan(projectKey, "v1.2.0");
  assert.equal(historical.hasSnapshot, true);
  assert.equal(historical.hasLaunchPlan, true);
  assert.equal(historical.launchPlan.overview, "Version 1.2.0 snapshot");
  assert.equal(historical.launchPlan.tasks[0].title, "Add structured data");
  assert.deepEqual(historical.milestones.map(item => item.id), ["build-workbench"]);
});

test("Published Tag keeps its completed milestones while the next local Plan drops them", async t => {
  const { root, projectKey, projectDir } = await useFixture(t, "release-archive", "fixture-release-archive");
  const previousFetch = globalThis.fetch;
  const refs = path.join(root, "refs");
  const commit = "b".repeat(40);
  const tag = "alpha-2.10";
  const snapshot = structuredClone(initialDocument);
  const plan = snapshot.launchPlans.current;
  plan.tag = tag;
  snapshot.roadmap.milestones[0].status = "completed";
  snapshot.roadmap.milestones.push({ id: "continue", title: "Continue", details: "", status: "paused" });
  plan.milestoneIds.push("continue");
  plan.tasks[0].status = "completed";
  plan.tasks.push({ ...plan.tasks[0], id: "carry-forward", status: "planned", milestoneIds: ["build-workbench", "continue"] });
  const roadmap = path.join(projectDir, ".Superwork", "roadmap.json");
  await writeFile(roadmap, JSON.stringify(snapshot));
  await writeFile(refs, "");
  useFakeGit(t, { remote: "git@github.com:owner/repo.git\n", refsFile: refs, delegate: false });
  globalThis.fetch = async () => new Response(JSON.stringify(snapshot));
  t.after(() => {
    globalThis.fetch = previousFetch;
  });

  await assert.rejects(finalizeProjectRelease(projectKey, tag, commit), /尚未指向发布提交/u);
  assert.deepEqual(JSON.parse(await readFile(roadmap, "utf8")), snapshot);
  await writeFile(refs, `${commit} refs/tags/${tag}\n`);
  assert.deepEqual(await finalizeProjectRelease(projectKey, tag, commit), {
    tag, nextTag: "alpha-2.11", removedMilestones: 1, removedTasks: 1,
  });
  const local = JSON.parse(await readFile(roadmap, "utf8"));
  assert.deepEqual(local.roadmap.milestones.map(item => item.id), ["continue"]);
  assert.deepEqual(local.launchPlans.current.milestoneIds, ["continue"]);
  assert.deepEqual(local.launchPlans.current.tasks.map(task => [task.id, task.milestoneIds]), [["carry-forward", ["continue"]]]);
  assert.equal(local.launchPlans.current.tag, "alpha-2.11");
  const history = await readGitHubLaunchPlan(projectKey, tag);
  assert.deepEqual(history.milestones, snapshot.roadmap.milestones);
  assert.deepEqual(history.launchPlan.tasks, plan.tasks);
  assert.equal((await finalizeProjectRelease(projectKey, tag, commit)).removedMilestones, 0);
});

test("default history lookup reads one prior Tag summary; older Tags have no plans read until selected", async t => {
  const { projectKey } = await useFixture(t, "previous-launch-tag", "fixture-previous-tags");
  const previousFetch = globalThis.fetch;
  const commits = { "alpha-1.8": "8".repeat(40), "alpha-1.9": "9".repeat(40), "alpha-1.4": "4".repeat(40) };
  const refs = Object.entries(commits).map(([tag, commit]) => `${commit} refs/tags/${tag}`).join("\n");
  useFakeGit(t, {
    remote: "git@github.com:owner/repo.git\n",
    refs: `${refs}\n`,
    failCatFile: true,
    delegate: false,
  });
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return new Response(JSON.stringify(initialDocument), { status: 200, headers: { "content-type": "application/json" } });
  };
  t.after(async () => {
    globalThis.fetch = previousFetch;
  });

  const previous = await listPreviousGitHubLaunchVersion(projectKey, "alpha-2.0");
  assert.deepEqual(previous.versions.map(version => version.tag), ["alpha-1.9"]);
  assert.equal(previous.hasEarlierVersions, true);
  assert.equal(fetchCalls, 1, "only the immediately prior tag's Roadmap is read");

  const earlier = await listEarlierGitHubLaunchVersions(projectKey, previous.versions[0].tag);
  assert.deepEqual(earlier.versions.map(version => version.tag), ["alpha-1.8", "alpha-1.4"]);
  assert.equal(fetchCalls, 1, "enumerating older tags does not read their plans");
  const handlers = new Map();
  registerProjectRoadmapMcpTools({ registerTool(name, spec, call) {
    handlers.set(name, args => call(spec.inputSchema.parse({ projectKey, ...args })));
  } });
  const versions = async args => {
    const result = await handlers.get("read_versions")(args);
    assert.equal(result.isError, false, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  assert.equal((await versions({ currentTag: "alpha-2.0" })).versions[0].tag, "alpha-1.9");
  assert.equal((await versions({ beforeTag: "alpha-1.9", limit: 1 })).nextOffset, 1);
  assert.equal((await versions({ refresh: true, offset: 1, limit: 1 })).versions[0].tag, "alpha-1.8");
  assert.deepEqual((await versions({ offset: 9 })).versions, []);
  assert.equal((await versions({ tag: "alpha-1.9" })).commit, commits["alpha-1.9"]);
  assert.ok((await handlers.get("read_versions")({ tag: "absent" })).isError);
});

import { registerProjectRoadmapMcpTools } from "../../../Backend/src/ApplicationComposition/McpComposition/roadmapMcp.ts";
import { versionsReadOptionsSchema, roadmapReadOptionsSchema } from "../../../Backend/src/ProjectData/VersionManagement/roadmapContract.ts";

test("Roadmap read selectors reject conflicting version choices and unknown fields", () => {
  assert.equal(versionsReadOptionsSchema.safeParse({ projectKey: "fixture", tag: "v1" }).success, true);
  assert.equal(versionsReadOptionsSchema.safeParse({ projectKey: "fixture", tag: "v1", beforeTag: "v0" }).success, false);
  assert.equal(versionsReadOptionsSchema.safeParse({ projectKey: "fixture", offset: -1 }).success, false);
  assert.equal(roadmapReadOptionsSchema.safeParse({ projectKey: "fixture", unexpected: true }).success, false);
});
