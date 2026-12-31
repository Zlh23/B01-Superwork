import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { validateResourceTags, validateTestExecutionSettings } from "../src/ProjectData/ProjectStorage/localWorkspaceData.ts";
import { applyProjectPatch, readDocument, readProjectTests } from "../src/ProjectData/ProjectService/documentWriteService.ts";

test("legacy projects resolve to serial execution and the existing 15 minute total timeout", () => {
  assert.deepEqual(validateTestExecutionSettings(undefined), {
    maxParallelTests: 1,
    timeoutMs: 900_000,
  });
});

test("project execution settings accept the new project defaults and configured 90 minute limit", () => {
  assert.deepEqual(validateTestExecutionSettings({ maxParallelTests: 4, timeoutMs: 5_400_000 }), {
    maxParallelTests: 4,
    timeoutMs: 5_400_000,
  });
});

test("project execution settings reject values outside the supported bounds", () => {
  assert.throws(() => validateTestExecutionSettings({ maxParallelTests: 0, timeoutMs: 900_000 }), /maxParallelTests/);
  assert.throws(() => validateTestExecutionSettings({ maxParallelTests: 17, timeoutMs: 900_000 }), /maxParallelTests/);
  assert.throws(() => validateTestExecutionSettings({ maxParallelTests: 4, timeoutMs: 7_200_001 }), /timeoutMs/);
  assert.throws(() => validateTestExecutionSettings({ maxParallelTests: 4, timeoutMs: 900_000, shell: true }), /不支持/);
});

test("resource tags are normalized and unique, with invalid lists rejected", () => {
  assert.deepEqual(validateResourceTags([" gpu ", "fixture" ]), ["gpu", "fixture"]);
  assert.throws(() => validateResourceTags(["gpu", " gpu "]), /resourceTags/);
  assert.throws(() => validateResourceTags([" "]), /resourceTags/);
});

test("revision-checked project settings and resource-tag patches persist through document validation", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "superwork-test-execution-contract-"));
  const projectKey = "contract-fixture";
  const documents = path.join(root, projectKey, ".Superwork");
  await mkdir(path.join(documents, "environments"), { recursive: true });
  const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
  process.env.SUPERWORK_PROJECTS_ROOT = root;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
    else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(path.join(documents, "project.json"), JSON.stringify({
    schemaVersion: 10, id: projectKey, name: projectKey, purposeMarkdown: "test", startupInstructionsMarkdown: "test",
    workflows: [], environmentIds: ["runtime"], testExecution: { maxParallelTests: 1, timeoutMs: 900_000 },
    projectGraph: { environments: [{ id: "runtime", name: "Runtime" }], externalEnvironments: [], domains: [], components: [], functions: [], callbackRelations: [] },
  }));
  await writeFile(path.join(documents, "environments/runtime.json"), JSON.stringify({
    id: "runtime", name: "Runtime", file: ".Superwork/environments/runtime.json", introduction: "test", deploymentConfigs: [], domainIds: [],
  }));
  await writeFile(path.join(documents, "test.json"), JSON.stringify({ schemaVersion: 1, id: "test", testCatalog: {
    components: [], functions: [], features: [], domains: [], environments: [],
    project: [{ id: "test-project-fixture", title: "fixture", targets: [{ kind: "project", id: projectKey }], verification: "test", expectedOutput: "test", files: [], command: ["node", "-e", "process.exit(0)"], workingDirectory: ".", judge: "exit-code" }],
  } }));

  const settings = await readDocument({ projectKey, kind: "project", id: "project" });
  await applyProjectPatch(projectKey, [{ op: "update_test_execution_settings", expectedRevision: settings.revision, testExecution: { maxParallelTests: 4, timeoutMs: 5_400_000 } }]);
  const persistedSettings = await readDocument({ projectKey, kind: "project", id: "project" });
  assert.deepEqual(JSON.parse(JSON.stringify(persistedSettings.content)).testExecution, { maxParallelTests: 4, timeoutMs: 5_400_000 });
  await assert.rejects(() => applyProjectPatch(projectKey, [{ op: "update_test_execution_settings", expectedRevision: settings.revision, testExecution: { maxParallelTests: 2, timeoutMs: 900_000 } }]), /被其他操作修改/);

  const catalog = await readDocument({ projectKey, kind: "test", id: "test" });
  await applyProjectPatch(projectKey, [{ op: "set_test_resource_tags", testId: "test-project-fixture", resourceTags: ["gpu"], expectedRevision: catalog.revision }]);
  const page = await readProjectTests(projectKey, { group: "project" });
  assert.deepEqual(page.tests[0].resourceTags, ["gpu"]);
  assert.notEqual(page.tests[0].resourceTags, undefined);
});
