import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

test("MCP reads stay scoped and ID roadmap edits are atomic", async () => {
  const sourceProject = fileURLToPath(new URL("../../../", import.meta.url));
  const root = await mkdtemp(path.join(os.tmpdir(), "superwork-mcp-scope-"));
  const fixture = path.join(root, "fixture");
  process.env.SUPERWORK_PROJECTS_ROOT = root;
  try {
    await mkdir(fixture, { recursive: true });
    await cp(path.join(sourceProject, ".Superwork"), path.join(fixture, ".Superwork"), { recursive: true });
    for (const directory of ["Backend", "Frontend", "Agent"]) {
      await symlink(path.join(sourceProject, directory), path.join(fixture, directory), process.platform === "win32" ? "junction" : "dir");
    }

    const [{ registerSuperworkMcpTools }, roadmapMcp, roadmap] = await Promise.all([
      import("../../../Backend/src/ProjectData/ProjectService/superworkMcp.ts"),
      import("../../../Backend/src/ApplicationComposition/McpComposition/roadmapMcp.ts"),
      import("../../../Backend/src/ProjectData/VersionManagement/roadmapService.ts"),
    ]);
    const tools = new Map();
    const server = { registerTool(name, _definition, handler) { tools.set(name, handler); } };
    registerSuperworkMcpTools(server);
    roadmapMcp.registerProjectRoadmapMcpTools(server);
    const payload = async (tool, input) => {
      const response = await tools.get(tool)(input);
      assert.equal(response.isError, false, JSON.stringify(response));
      return JSON.parse(response.content[0].text);
    };

    const map = await payload("read_project_map", { projectKey: "fixture" });
    assert.equal("testCatalog" in map, false);
    assert.equal("graph" in map, false);
    assert.ok(map.environments.every(environment => environment.domains.every(domain => Array.isArray(domain.features))));

    const project = { projectKey: "fixture", target: { kind: "project", id: "project" } };
    const directory = (await payload("read_entity", project)).entity;
    assert.ok(directory.workflowIndex.length > 1);
    assert.equal(directory.workflows, undefined);
    const [guide] = directory.workflowIndex;
    assert.deepEqual(Object.keys(guide).sort(), ["id", "title"]);
    const selected = (await payload("read_entity", { ...project, workflowIds: [guide.id, "absent-guide"] })).entity;
    assert.deepEqual(selected.missingWorkflowIds, ["absent-guide"]);
    assert.equal(selected.workflows.length, 1);
    assert.ok(selected.workflows[0].descriptionMarkdown);
    const full = (await payload("read_entity", { ...project, includeFull: true })).entity;
    assert.ok(full.projectGraph);
    await payload("apply_project_patch", { projectKey: "fixture", changes: [
      { op: "upsert_workflow", workflow: { ...selected.workflows[0], title: "Changed" } },
    ] });
    const updated = (await payload("read_entity", { ...project, includeFull: true })).entity;
    assert.equal(updated.workflows[0].title, "Changed");
    assert.deepEqual(updated.workflows.slice(1), full.workflows.slice(1));
    const page = await payload("query_tasks", { projectKey: "fixture", limit: 1 });
    assert.equal(page.nextOffset, 1);
    assert.equal(page.tasks[0].details, undefined);
    assert.deepEqual((await payload("query_tasks", { projectKey: "fixture", milestoneId: "missing" })).tasks, []);
    const roadmapDocument = JSON.parse(await readFile(path.join(fixture, ".Superwork/roadmap.json"), "utf8"));
    const task = roadmapDocument.launchPlans.current.tasks[0];
    assert.ok(tools.has("complete_project_task"), "task completion test gate is registered");
    const registeredTargets = task.testTargets;
    const registeredStatus = task.status;
    task.status = "planned";
    task.testTargets = [];
    await writeFile(path.join(fixture, ".Superwork/roadmap.json"), `${JSON.stringify(roadmapDocument, null, 2)}\n`);
    const noScope = await tools.get("complete_project_task")({ projectKey: "fixture", taskId: task.id });
    assert.equal(noScope.isError, true);
    assert.match(noScope.content[0].text, /没有登记测试范围/u);
    assert.equal((await payload("query_tasks", { projectKey: "fixture", taskId: task.id })).task.status, "planned");
    task.testTargets = registeredTargets;
    task.status = "planned";
    await writeFile(path.join(fixture, ".Superwork/roadmap.json"), `${JSON.stringify(roadmapDocument, null, 2)}\n`);
    for (const state of ["failed", "review", "untested"]) {
      await assert.rejects(roadmapMcp.completeTaskWithTestReport("fixture", task.id, {
        scope: { kind: "task", id: task.id }, runId: `blocked-${state}`, state, complete: true,
        summary: { total: 1, passed: 0, failed: state === "failed" ? 1 : 0, review: state === "review" ? 1 : 0, untested: state === "untested" ? 1 : 0 },
      }));
      assert.equal((await payload("query_tasks", { projectKey: "fixture", taskId: task.id })).task.status, "planned");
    }
    const passedRunId = "passed-task-run";
    const completion = await roadmapMcp.completeTaskWithTestReport("fixture", task.id, {
      scope: { kind: "task", id: task.id }, runId: passedRunId, state: "passed", complete: true,
      summary: { total: 1, passed: 1, failed: 0, review: 0, untested: 0 },
    });
    assert.equal(completion.status, "completed");
    assert.equal((await payload("query_tasks", { projectKey: "fixture", taskId: task.id })).task.status, "completed");
    await assert.rejects(roadmapMcp.completeTaskWithTestReport("fixture", task.id, {
      scope: { kind: "task", id: task.id }, runId: "duplicate", state: "passed", complete: true,
      summary: { total: 1, passed: 1, failed: 0, review: 0, untested: 0 },
    }), /已完成/u);
    task.status = registeredStatus;
    for (const entry of roadmapDocument.launchPlans.current.tasks.slice(0, 2)) {
      entry.details += " paginationfixture";
    }
    await writeFile(path.join(fixture, ".Superwork/roadmap.json"), `${JSON.stringify(roadmapDocument, null, 2)}\n`);
    task.acceptanceEvidence = Array.from({ length: 500 }, (_, index) => `${index}: ${"historical evidence ".repeat(80)}`);
    await writeFile(path.join(fixture, ".Superwork/roadmap.json"), `${JSON.stringify(roadmapDocument, null, 2)}\n`);
    const compactTask = await payload("query_tasks", { projectKey: "fixture", taskId: task.id });
    assert.equal("acceptanceEvidence" in compactTask.task, false);
    const fullTask = await payload("query_tasks", { projectKey: "fixture", taskId: task.id, include: ["evidence"], evidenceOffset: 3, evidenceLimit: 100 });
    assert.ok(Buffer.byteLength(JSON.stringify(compactTask)) * 100 < Buffer.byteLength(JSON.stringify(fullTask)));

    const testEntry = JSON.parse(await readFile(path.join(fixture, ".Superwork/test.json"), "utf8")).testCatalog.features[0];
    const tests = await payload("read_project_tests", { projectKey: "fixture", domainId: testEntry.owner.domainId, limit: 1 });
    assert.equal(tests.tests.length, 1);
    const singleTest = await payload("read_entity", { projectKey: "fixture", target: { kind: "test", id: testEntry.id } });
    assert.equal(singleTest.entity.id, testEntry.id);
    assert.equal(Array.isArray(singleTest.entity.targets), true);

    const compactContext = await payload("query_tasks", { projectKey: "fixture", taskId: task.id });
    assert.equal(compactContext.evidenceCount, 500);
    for (const key of ["documents", "historicalEvidence", "selectedTests", "currentTests"]) assert.equal(key in compactContext, false);
    const found = await payload("query_tasks", { projectKey: "fixture", query: task.title });
    assert.equal(found.tasks.find(item => item.id === task.id)?.milestones[0].id, task.milestoneIds[0]);
    const searchPage = await payload("query_tasks", { projectKey: "fixture", query: "paginationfixture", limit: 1 });
    assert.equal(searchPage.nextOffset, 1);
    const second = await payload("query_tasks", { projectKey: "fixture", query: "paginationfixture", limit: 1, offset: 1 });
    assert.notEqual(second.tasks[0].id, searchPage.tasks[0].id);
    const emptySearch = await payload("query_tasks", { projectKey: "fixture", query: "zzzzxmissingwordzzzzx" });
    assert.deepEqual(emptySearch.tasks, []);
    assert.equal(emptySearch.nextOffset, null);
    assert.deepEqual(emptySearch.milestones, []);
    const context = await payload("query_tasks", { projectKey: "fixture", taskId: task.id, include: ["documents", "tests", "evidence"] });
    assert.equal(context.historicalEvidence.total, 500);
    assert.equal(context.historicalEvidence.items.length, 3);
    assert.equal(context.historicalEvidence.nextOffset, 3);
    assert.equal(context.historicalEvidence.items[0], task.acceptanceEvidence.at(-1));
    assert.equal(fullTask.historicalEvidence.items[0], task.acceptanceEvidence.at(-4));
    assert.deepEqual(context.task.acceptanceCriteria, task.acceptanceCriteria);
    assert.equal(context.documents.length, task.relatedDocuments.length);
    assert.equal(context.milestones[0].id, task.milestoneIds[0]);
    assert.ok(context.selectedTests.length > 0);
    assert.equal("currentTests" in context, false);
    assert.match(context.testStatusHint, /query_test_results/u);
    assert.ok((await tools.get("query_tasks")({ projectKey: "fixture", taskId: "does-not-exist" })).isError);
    const relations = await payload("read_document_relations", { projectKey: "fixture", depth: 1,
      target: { kind: "function", domainId: "project-data", componentId: "project-data-component", id: "superwork-mcp-api" } });
    assert.ok(relations.edges.some(e => e.from === "component:agent-skills-component" && e.to === "component:project-data-component"));
    assert.ok(relations.edges.every(e => e.functionId === "superwork-mcp-api"));

    const original = structuredClone(task);
    const writePlan = () => writeFile(path.join(fixture, ".Superwork/roadmap.json"), JSON.stringify(roadmapDocument));
    const readContext = () => payload("query_tasks", { projectKey: "fixture", taskId: task.id, include: ["documents", "tests"] });
    task.relatedDocuments = [];
    task.testTargets = [];
    await writePlan();
    const empty = await readContext();
    assert.deepEqual(empty.documents, []);
    assert.deepEqual(empty.selectedTests, []);
    assert.equal("currentTests" in empty, false);
    task.relatedDocuments = [{ kind: "domain", id: "absent" }];
    await writePlan();
    assert.equal((await readContext()).documents[0].missing, true);
    Object.assign(task, original);
    await writePlan();

    const changedStatus = "planned";
    const receipt = await roadmap.applyProjectRoadmapPatch("fixture", [
      { op: "reorder_tasks", taskIds: [...roadmapDocument.launchPlans.current.tasks].reverse().map(item => item.id) },
      { op: "set_task_status", taskId: task.id, status: changedStatus },
    ]);
    assert.equal(receipt.changed[1].status, changedStatus);
    assert.equal((await payload("query_tasks", { projectKey: "fixture", taskId: task.id })).task.status, changedStatus);

    const beforeRejectedChange = await readFile(path.join(fixture, ".Superwork/roadmap.json"), "utf8");
    const referencedMilestoneId = task.milestoneIds[0];
    await assert.rejects(roadmap.applyProjectRoadmapPatch("fixture", [{ op: "remove_milestone", milestoneId: referencedMilestoneId }]));
    assert.equal(await readFile(path.join(fixture, ".Superwork/roadmap.json"), "utf8"), beforeRejectedChange);

    const invalidLegacy = JSON.parse(beforeRejectedChange);
    invalidLegacy.roadmap.milestones[0].status = "in_progress";
    const invalidLegacyText = `${JSON.stringify(invalidLegacy, null, 2)}\n`;
    await writeFile(path.join(fixture, ".Superwork/roadmap.json"), invalidLegacyText);
    const invalidReplacement = structuredClone(invalidLegacy);
    invalidReplacement.roadmap.milestones[0].status = "invalid";
    const rejectedReplacement = await tools.get("update_roadmap")({
      projectKey: "fixture",
      changes: [{ op: "repair_document", document: invalidReplacement }],
    });
    assert.equal(rejectedReplacement.isError, true);
    assert.match(rejectedReplacement.content[0].text, /Roadmap JSON 格式无效/u);
    assert.equal(await readFile(path.join(fixture, ".Superwork/roadmap.json"), "utf8"), invalidLegacyText);

    const unsafeCompletion = structuredClone(invalidLegacy);
    unsafeCompletion.roadmap.milestones[0].status = "current";
    unsafeCompletion.launchPlans.current.tasks.find(item => item.id === task.id).status = "completed";
    const rejectedCompletion = await tools.get("update_roadmap")({
      projectKey: "fixture",
      changes: [{ op: "repair_document", document: unsafeCompletion }],
    });
    assert.equal(rejectedCompletion.isError, true);
    assert.match(rejectedCompletion.content[0].text, /complete_project_task/u);
    assert.equal(await readFile(path.join(fixture, ".Superwork/roadmap.json"), "utf8"), invalidLegacyText);

    const repaired = structuredClone(invalidLegacy);
    repaired.roadmap.milestones[0].status = "current";
    const repairedReceipt = await tools.get("update_roadmap")({
      projectKey: "fixture",
      changes: [{ op: "repair_document", document: repaired }],
    });
    assert.equal(repairedReceipt.isError, false, JSON.stringify(repairedReceipt));
    const repairedPlan = await roadmap.readProjectRoadmap("fixture", { includeFull: true });
    assert.equal(repairedPlan.document.roadmap.milestones[0].status, "current");
    assert.deepEqual(repairedPlan.document.launchPlans.current.tasks.find(item => item.id === task.id).acceptanceEvidence,
      repaired.launchPlans.current.tasks.find(item => item.id === task.id).acceptanceEvidence);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Function relations follow component directions and distinguish Feature ownership", async () => {
  const { recordedRelations } = await import("../../../Backend/src/ProjectData/ProjectService/agentContext.ts");
  const target = { kind: "feature", domainId: "a", id: "f" };
  const snapshot = { environments: [{ domains: [{ id: "a", features: [{ id: "f" }], components: [
    { id: "a", functions: [] }, { id: "b", functions: [] }, { id: "c", functions: [] },
  ] }] }], project: { projectGraph: { components: ["a", "b", "c"].map(id => ({ id, domainId: "a", title: id })),
    functionCalls: [["a", "b"], ["b", "c"], ["c", "a"], ["a", "b"]].map(([callerComponentId, providerComponentId]) => ({
      callerComponentId, providerComponentId, functionId: callerComponentId + providerComponentId,
    })) } } };
  const document = { launchPlans: { current: { tasks: [{ id: "t", relatedDocuments: [target] }] } } };
  const read = depth => recordedRelations(snapshot, document, target, depth);
  assert.equal(read(1).edges.length, 0);
  assert.equal(read(5).edges.length, 0);
  assert.equal(read(1).tasks[0].taskId, "t");
  assert.match(read(1).scope, /不代表/u);
  snapshot.project.projectGraph.functionCalls = [];
  assert.match(read(1).notice, /不能据此/u);
});

test("Function 关系从具体 Function 的调用方开始并按调用方向追溯", async () => {
  const { recordedRelations } = await import("../../../Backend/src/ProjectData/ProjectService/agentContext.ts");
  const snapshot = {
    environments: [{ domains: [{ id: "domain-a", components: [
      { id: "provider-a", functions: [{ id: "function-a" }] },
      { id: "caller-b", functions: [{ id: "function-b" }] },
      { id: "caller-c", functions: [] },
    ] }] }],
    project: { projectGraph: {
      functions: [
        { functionId: "function-a", providerComponentId: "provider-a", callers: [{ componentId: "caller-b" }] },
        { functionId: "function-b", providerComponentId: "caller-b", callers: [{ componentId: "caller-c" }] },
      ],
      functionCalls: [
        { functionId: "function-a", callerComponentId: "caller-b", providerComponentId: "provider-a" },
        { functionId: "function-b", callerComponentId: "caller-c", providerComponentId: "caller-b" },
      ],
      communications: [],
    } },
  };
  const target = { kind: "function", domainId: "domain-a", componentId: "provider-a", id: "function-a" };
  const document = { launchPlans: { current: { tasks: [] } } };
  const result = recordedRelations(snapshot, document, target, 2);
  assert.deepEqual(result.edges.map(edge => [edge.from, edge.to, edge.functionId, edge.hop]), [
    ["component:caller-b", "component:provider-a", "function-a", 1],
    ["component:caller-c", "component:caller-b", "function-b", 2],
  ]);
});
