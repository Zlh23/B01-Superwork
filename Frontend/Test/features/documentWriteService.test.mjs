import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath as fsRealpath, rename as fsRename, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DocumentCommitError,
  DocumentConflictError,
  DocumentPathError,
  DocumentValidationError,
  applyProjectPatch,
  initializeProjectDocuments,
  loadQueuedSuperworkProject,
  readDocument,
  readEntity,
  readProjectMap,
  setDocumentFsHooks,
  updateDocument,
  updateDocuments,
} from "../../../Backend/src/ProjectData/ProjectService/documentWriteService.ts";
import { assertLocalhostMcpRequest } from "../../../Backend/src/ProjectData/ProjectService/localhostGuard.ts";
import { loadSuperworkProject } from "../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceData.ts";
import { GET as getProjectRoute } from "../../../Backend/src/http/routes/project/route.ts";
import { createTestSnakeProject } from "../support/test-snake-project.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const projectsRoot = path.resolve(process.cwd(), "../../..");

async function copySnakeUnderCatalog() {
  const catalog = await mkdtemp(path.join(os.tmpdir(), "superwork-catalog-"));
  const projectKey = "tmp-snake-docs";
  const root = path.join(catalog, projectKey);
  await createTestSnakeProject(root);
  return { catalog, projectKey, root };
}

async function copySuperworkUnderCatalog() {
  const catalog = await mkdtemp(path.join(os.tmpdir(), "superwork-relations-"));
  const projectKey = "B01-Superwork";
  const root = path.join(catalog, "B", projectKey);
  const projectRoot = path.resolve(process.cwd(), "..");
  const ignored = new Set(["node_modules", ".next", "test-results", ".git"]);
  await Promise.all([".Superwork", "Frontend", "Backend", "Agent"].map(item =>
    cp(path.join(projectRoot, item), path.join(root, item), {
      recursive: true,
      filter: source => !path.relative(projectRoot, source).split(path.sep).some(part => ignored.has(part)),
    }),
  ));
  return { catalog, projectKey, root };
}

function withProjectsRoot(t, catalog) {
  const previous = process.env.SUPERWORK_PROJECTS_ROOT;
  process.env.SUPERWORK_PROJECTS_ROOT = catalog;
  t.after(() => {
    if (previous === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
    else process.env.SUPERWORK_PROJECTS_ROOT = previous;
  });
}

test("本机 Host/Origin 护栏拒绝跨源浏览器请求", () => {
  assert.equal(assertLocalhostMcpRequest(new Request("http://127.0.0.1:9664/api/mcp", { headers: { host: "127.0.0.1:9664" } })), null);
  const badHost = assertLocalhostMcpRequest(new Request("http://127.0.0.1:9664/api/mcp", { headers: { host: "evil.example" } }));
  assert.equal(badHost?.status, 403);
  const badOrigin = assertLocalhostMcpRequest(new Request("http://127.0.0.1:9664/api/mcp", {
    headers: { host: "127.0.0.1:9664", origin: "https://evil.example" },
  }));
  assert.equal(badOrigin?.status, 403);
});

test("schema v8 首次 Component 写入迁移为 v9，并保留 Function 与调用 Component", async t => {
  const { catalog, projectKey, root } = await copySnakeUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);
  const legacyComponentId = "snake-game-service-component";
  const legacyFeature = await readEntity(projectKey, { kind: "feature", domainId: "snake-game-ui", componentId: "snake-game-ui-component", id: "snake-ui-canvas" });
  const legacyFunction = await readEntity(projectKey, { kind: "function", domainId: "snake-game-service", componentId: legacyComponentId, id: "snake-game-http-api" });
  assert.equal(legacyFeature.entity.id, "snake-ui-canvas");
  assert.equal(legacyFunction.entity.id, "snake-game-http-api");

  const legacyTests = {
    schemaVersion: 1,
    id: "test",
    testCatalog: { interfaces: [{
      id: "snake-api-test",
      title: "Snake API test",
      targets: [{ kind: "interface", id: "snake-game-http-api" }],
      owner: { kind: "interface", domainId: "snake-game-service", id: "snake-game-http-api" },
      verification: "Read the old test catalog entry.",
      expectedOutput: "The entry is returned as a Function test.",
      files: ["Backend/src/SnakeGameService/server.js"],
      command: ["node", "--check", "src/SnakeGameService/server.js"],
      workingDirectory: "Backend",
      judge: "exit-code",
    }], domains: [], environments: [], project: [] },
  };
  await writeFile(path.join(root, ".Superwork/test.json"), JSON.stringify(legacyTests));
  const legacyTest = await readEntity(projectKey, { kind: "test", id: "snake-api-test" });
  assert.equal(legacyTest.entity.id, "snake-api-test");
  assert.equal(legacyTest.entity.targets[0].kind, "function");
  await applyProjectPatch(projectKey, [{ op: "set_field", target: { kind: "test", id: "snake-api-test" }, field: "title", value: "Updated API test" }]);
  const migratedCatalog = (await loadSuperworkProject({ projectName: projectKey })).testCatalog;
  assert.equal(migratedCatalog.functions.length, 1);
  assert.equal(migratedCatalog.functions[0].id, "snake-api-test");
  assert.equal(migratedCatalog.functions[0].title, "Updated API test");

  await mkdir(path.join(root, "Backend/src/SnakeApi"), { recursive: true });
  await assert.rejects(
    () => applyProjectPatch(projectKey, [
      { op: "upsert_component", domainId: "snake-game-service", component: { id: "snake-api", title: "Snake API", sourceDirectory: "Backend/src/SnakeApi", intro: "   " } },
    ]),
    /Component 简介不能为空/u,
  );
  await applyProjectPatch(projectKey, [
    { op: "upsert_component", domainId: "snake-game-service", component: { id: "snake-api", title: "Snake API", sourceDirectory: "Backend/src/SnakeApi", intro: "蛇棋 API 组件负责提供服务端操作。" } },
    { op: "upsert_component_entity", domainId: "snake-game-service", componentId: "snake-api", entityKind: "function", entity: {
      id: "snake-api-query", title: "Query", subtitle: "HTTP", descriptionMarkdown: "## 描述\nReads state.\n\n## 输入\nrequest\n\n## 输出\nstate\n\n## 输入示例\n`query()`\n\n## 输出示例\n`state`",
      operations: [{ name: "query", input: "request", output: "state", description: "Reads state.", inputExample: "query()", outputExample: "state" }],
    }, functionBinding: { callers: [{ componentId: "snake-game-ui-component" }] } },
  ]);
  const manifest = JSON.parse(await readFile(path.join(root, ".Superwork/project.json"), "utf8"));
  const domain = JSON.parse(await readFile(path.join(root, ".Superwork/domains/snake-game-service.json"), "utf8"));
  assert.equal(manifest.schemaVersion, 9);
  assert.equal("interfaces" in manifest.projectGraph, false);
  assert.ok(domain.components.some(component => component.id === "snake-game-service-component"));
  assert.equal("data" in domain, false);
  assert.equal("interfaces" in domain, false);
  const loaded = await loadSuperworkProject({ projectName: projectKey });
  assert.ok(loaded.project.projectGraph.functions.some(fn => fn.functionId === "snake-api-query"));
  const call = loaded.project.projectGraph.functionCalls.find(item => item.functionId === "snake-api-query");
  assert.equal(call?.callerComponentId, "snake-game-ui-component");
  assert.equal(call?.providerComponentId, "snake-api");
  const component = await readEntity(projectKey, { kind: "component", domainId: "snake-game-service", id: "snake-api" });
  assert.equal(component.entity.intro, "蛇棋 API 组件负责提供服务端操作。");
  await applyProjectPatch(projectKey, [{ op: "set_field", target: { kind: "component", domainId: "snake-game-service", id: "snake-api" }, field: "intro", value: "蛇棋服务端 API 组件。" }]);
  assert.equal((await readEntity(projectKey, { kind: "component", domainId: "snake-game-service", id: "snake-api" })).entity.intro, "蛇棋服务端 API 组件。");
  await assert.rejects(
    () => applyProjectPatch(projectKey, [{ op: "set_field", target: { kind: "component", domainId: "snake-game-service", id: "snake-api" }, field: "intro", value: "  " }]),
    /Component 简介不能为空/u,
  );
  assert.equal(loaded.rootWarnings.some(warning => warning.includes("重复归属") || warning.includes("悬空")), false);
});

test("文档更新在校验通过后写入，并拒绝过期 revision", async t => {
  const { catalog, projectKey, root } = await copySnakeUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);

  const before = await readDocument({ projectKey, kind: "environment", id: "frontend" });
  const next = structuredClone(before.content);
  next.introduction = `${next.introduction}\n\n修订测试。`;
  const updated = await updateDocument({
    projectKey,
    kind: "environment",
    id: "frontend",
    expectedRevision: before.revision,
    content: next,
  });
  assert.notEqual(updated.revision, before.revision);
  const disk = JSON.parse(await readFile(path.join(root, ".Superwork/environments/frontend.json"), "utf8"));
  assert.match(disk.introduction, /修订测试/);

  await assert.rejects(
    () => updateDocument({
      projectKey,
      kind: "environment",
      id: "frontend",
      expectedRevision: before.revision,
      content: next,
    }),
    error => error instanceof DocumentConflictError && error.code === "REVISION_CONFLICT",
  );
});

test("无效 schema 与越权文档 ID 被拒绝且不落盘", async t => {
  const { catalog, projectKey, root } = await copySnakeUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);

  const domain = await readDocument({ projectKey, kind: "domain", id: "snake-game-ui" });
  const bad = structuredClone(domain.content);
  bad.features = [{ id: "x", title: "x", sections: [{ title: "only-one", contentMarkdown: "no" }] }];
  const original = await readFile(path.join(root, ".Superwork/domains/snake-game-ui.json"), "utf8");
  await assert.rejects(
    () => updateDocument({
      projectKey,
      kind: "domain",
      id: "snake-game-ui",
      expectedRevision: domain.revision,
      content: bad,
    }),
    error => error instanceof DocumentValidationError,
  );
  assert.equal(await readFile(path.join(root, ".Superwork/domains/snake-game-ui.json"), "utf8"), original);

  await assert.rejects(
    () => readDocument({ projectKey, kind: "domain", id: "../project" }),
    error => error instanceof DocumentPathError,
  );
});

test("拒绝通过 Superwork 文档目录符号链接写到项目外", async t => {
  const { catalog, projectKey } = await copySnakeUnderCatalog();
  const outside = await mkdtemp(path.join(os.tmpdir(), "superwork-outside-"));
  t.after(async () => {
    setDocumentFsHooks(null);
    await rm(catalog, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  withProjectsRoot(t, catalog);

  let redirected = false;
  setDocumentFsHooks({
    realpath: async target => {
      const targetPath = String(target);
      if (!redirected && targetPath.includes("superwork-validate-") && targetPath.endsWith(path.join(".Superwork", "environments"))) {
        redirected = true;
        await fsRename(targetPath, `${targetPath}.saved`);
        await symlink(outside, targetPath, "dir");
      }
      return fsRealpath(target);
    },
  });

  const content = {
    id: "escaped",
    name: "Escaped",
    introduction: "Should not be written outside .Superwork.",
    domains: [],
  };
  await assert.rejects(
    () => updateDocument({ projectKey, kind: "environment", id: "escaped", expectedRevision: null, content }),
    error => error instanceof DocumentPathError || error instanceof DocumentValidationError,
  );
  assert.equal(redirected, true);
  await assert.rejects(readFile(path.join(outside, "escaped.json"), "utf8"), error => error.code === "ENOENT");
});

test("批量更新原子提交，并发写入不会互相覆盖", async t => {
  const { catalog, projectKey, root } = await copySnakeUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);

  const first = await readDocument({ projectKey, kind: "environment", id: "frontend" });
  const second = await readDocument({ projectKey, kind: "environment", id: "backend" });
  const firstNext = structuredClone(first.content);
  firstNext.introduction = `${firstNext.introduction}\nbatch-a`;
  const secondNext = structuredClone(second.content);
  secondNext.introduction = `${secondNext.introduction}\nbatch-b`;

  const [a, b] = await Promise.all([
    updateDocuments([{
      projectKey,
      kind: "environment",
      id: "frontend",
      expectedRevision: first.revision,
      content: firstNext,
    }]),
    updateDocuments([{
      projectKey,
      kind: "environment",
      id: "backend",
      expectedRevision: second.revision,
      content: secondNext,
    }]),
  ]);
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  const frontend = JSON.parse(await readFile(path.join(root, ".Superwork/environments/frontend.json"), "utf8"));
  const backend = JSON.parse(await readFile(path.join(root, ".Superwork/environments/backend.json"), "utf8"));
  assert.match(frontend.introduction, /batch-a/);
  assert.match(backend.introduction, /batch-b/);

  // Same-document stale parallel write: one wins, one conflicts.
  const again = await readDocument({ projectKey, kind: "environment", id: "frontend" });
  const contentA = structuredClone(again.content);
  contentA.introduction = `${contentA.introduction}\nwin`;
  const contentB = structuredClone(again.content);
  contentB.introduction = `${contentB.introduction}\nlose`;
  const results = await Promise.allSettled([
    updateDocument({ projectKey, kind: "environment", id: "frontend", expectedRevision: again.revision, content: contentA }),
    updateDocument({ projectKey, kind: "environment", id: "frontend", expectedRevision: again.revision, content: contentB }),
  ]);
  const fulfilled = results.filter(item => item.status === "fulfilled");
  const rejected = results.filter(item => item.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof DocumentConflictError);
  const finalText = await readFile(path.join(root, ".Superwork/environments/frontend.json"), "utf8");
  assert.match(finalText, /win|lose/);
  assert.equal(/win/.test(finalText) && /lose/.test(finalText), false);
});

test("B01 Superwork Frontend 文档可加载且 Environment 名为 Frontend", async t => {
  withProjectsRoot(t, projectsRoot);
  const snapshot = await loadSuperworkProject({ projectName: "B01-Superwork" });
  assert.equal(snapshot.project.name, "B01 Superwork");
  const frontend = snapshot.environments.find(environment => environment.id === "frontend");
  assert.equal(frontend?.name, "Frontend");
  assert.ok(frontend?.domains.some(domain => domain.name === "ProjectExplorer"));
  assert.deepEqual(snapshot.rootWarnings, []);
  assert.equal(
    snapshot.rootWarnings.some(warning => warning.includes("README.md")),
    false,
  );
});

test("MCP 文档补丁可创建 Environment、迁移 Domain 并移除空 Environment", async t => {
  const { catalog, projectKey, root } = await copySuperworkUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);
  await mkdir(path.join(root, "ValidationSandbox", "src"), { recursive: true });

  const added = await applyProjectPatch(projectKey, [
    { op: "add_environment", environment: { id: "validation-sandbox", name: "ValidationSandbox", introduction: "仅用于验证 Environment 重组补丁。", deploymentConfigs: [] } },
    { op: "move_domain", domainId: "project-test-view", environmentId: "validation-sandbox" },
  ]);
  assert.equal(added.diagnostics.errors.length, 0);
  const moved = await loadSuperworkProject({ projectName: projectKey });
  assert.ok(moved.environments.find(environment => environment.id === "validation-sandbox")?.domains.some(domain => domain.id === "project-test-view"));
  const deployment = { id: "linux-x64", name: "Linux x64", platform: "Linux", architecture: "x64", runtimeRequirements: ["Node.js 20"], setupMarkdown: "npm install", launchMarkdown: "npm run dev" };
  await applyProjectPatch(projectKey, [{ op: "set_field", target: { kind: "environment", id: "validation-sandbox" }, field: "deploymentConfigs", value: [deployment] }]);
  assert.deepEqual((await loadSuperworkProject({ projectName: projectKey })).environments.find(environment => environment.id === "validation-sandbox")?.deploymentConfigs, [deployment]);

  const removed = await applyProjectPatch(projectKey, [
    { op: "move_domain", domainId: "project-test-view", environmentId: "frontend" },
    { op: "remove_environment", environmentId: "validation-sandbox" },
  ]);
  assert.equal(removed.diagnostics.errors.length, 0);
  await rmdir(path.join(root, "ValidationSandbox", "src"));
  await rmdir(path.join(root, "ValidationSandbox"));
  const final = await loadSuperworkProject({ projectName: projectKey });
  assert.ok(!final.environments.some(environment => environment.id === "validation-sandbox"));
  assert.ok(final.environments.find(environment => environment.id === "frontend")?.domains.some(domain => domain.id === "project-test-view"));
  assert.deepEqual(final.rootWarnings, []);
});

test("项目地图默认省略全局关系图，且可按 Environment 或 Domain 收窄", async t => {
  withProjectsRoot(t, projectsRoot);
  const project = await readProjectMap("B01-Superwork");
  assert.equal("graph" in project, false);
  assert.equal(project.environments.length, 3);
  assert.ok(Array.isArray(project.environments[0].domains[0].features));
  assert.equal("testCatalog" in project, false);

  const environment = await readProjectMap("B01-Superwork", { scope: { kind: "environment", id: "backend" } });
  assert.deepEqual(environment.environments.map(item => item.id), ["backend"]);

  const domain = await readProjectMap("B01-Superwork", { scope: { kind: "domain", id: "project-data" }, includeGraph: true });
  assert.deepEqual(domain.environments.map(item => ({ id: item.id, domains: item.domains.map(domainItem => domainItem.id) })), [
    { id: "backend", domains: ["project-data"] },
  ]);
  assert.ok(domain.graph.functions.length > 0);
});

test("项目地图公开 Environment 源码目录和 Component 源码目录", async t => {
  const { catalog, projectKey } = await copySnakeUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);
  const updated = await applyProjectPatch(projectKey, [
    { op: "set_field", target: { kind: "environment", id: "frontend" }, field: "sourceDirectory", value: "Frontend" },
  ]);
  assert.ok(!updated.diagnostics.errors.some(message => message.includes("sourceDirectory")));
  assert.ok(!updated.diagnostics.warnings.some(message => message.includes("Frontend") || message.includes("SnakeGameUI")));
  const map = await readProjectMap(projectKey, { scope: { kind: "domain", id: "snake-game-ui" } });
  assert.equal(map.environments[0].sourceDirectory, "Frontend");
  assert.equal(map.environments[0].domains[0].components[0].sourceDirectory, "Frontend/src/SnakeGameUI");
});

test("单项数组补丁只更新选中的 Interface operation", async t => {
  const { catalog, projectKey } = await copySnakeUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);

  const domainPath = path.join(catalog, projectKey, ".Superwork/domains/snake-game-service.json");
  const fixture = JSON.parse(await readFile(domainPath, "utf8"));
  const interfaceId = "snake-game-http-api";
  const fixtureContract = fixture.interfaces.find(item => item.id === interfaceId);
  assert.ok(fixtureContract, "Test Snake fixture must expose the documented game HTTP contract");
  fixtureContract.operations = [{
    name: "createGame",
    input: "POST /api/games",
    output: "HTTP 201 GameSnapshot",
    description: "创建一局游戏并返回初始状态。",
    inputExample: "POST /api/games {}",
    outputExample: "{ id: 'game-1', status: 'active' }",
  }, {
    name: "getGame",
    input: "GET /api/games/{id}",
    output: "HTTP 200 GameSnapshot",
    description: "读取指定游戏状态。",
    inputExample: "GET /api/games/game-1",
    outputExample: "{ id: 'game-1', status: 'active' }",
  }];
  await writeFile(domainPath, JSON.stringify(fixture, null, 2));
  const baseline = await loadSuperworkProject({ projectName: projectKey });

  const before = await loadSuperworkProject({ projectName: projectKey });
  const domain = before.environments.flatMap(item => item.domains).find(item => item.id === "snake-game-service");
  const contract = domain.components.flatMap(item => item.functions).find(item => item.id === interfaceId);
  const operation = contract.operations[0];
  const originalDescription = operation.description;
  const updatedDescription = `${originalDescription} 单项补丁。`;
  const result = await applyProjectPatch(projectKey, [{
    op: "set_entity_item_fields",
    domainId: "snake-game-service",
    entityKind: "function",
    componentId: "snake-game-service-component",
    entityId: interfaceId,
    collection: "operations",
    itemKey: operation.name,
    changes: { description: updatedDescription },
  }]);
  assert.deepEqual(result.diagnostics, {
    errors: [".Superwork/domains/snake-game-service.json:components[0]:functions[0]: Interface「Snake game HTTP API」(snake-game-http-api)名称为 11 个计量字符，超过上限 6"],
    warnings: baseline.rootWarnings,
  });

  const after = await readDocument({ projectKey, kind: "domain", id: "snake-game-service" });
  const savedContract = after.content.components.flatMap(item => item.functions).find(item => item.id === interfaceId);
  assert.equal(savedContract.operations[0].description, updatedDescription);
  assert.deepEqual(savedContract.operations.slice(1), contract.operations.slice(1));
});

test("项目图将跨 Domain 回调保存为无方向语义的双向关系，且拒绝悬空端点", async t => {
  const { catalog, projectKey } = await copySuperworkUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);
  const relation = {
    id: "workspace-layout-project-explorer-callbacks",
    domainIds: ["workspace-layout", "project-explorer"],
    callbacks: ["onDocsFocus", "onSelectFeature"],
  };

  const result = await applyProjectPatch(projectKey, [
    { op: "set_callback_relations", callbackRelations: [relation] },
  ]);
  assert.deepEqual(result.diagnostics, { errors: [], warnings: [] });
  const snapshot = await loadSuperworkProject({ projectName: projectKey });
  assert.deepEqual(snapshot.project.projectGraph.callbackRelations, [relation]);

  await assert.rejects(
    () => applyProjectPatch(projectKey, [
      { op: "set_callback_relations", callbackRelations: [{ ...relation, domainIds: ["workspace-layout", "agent-skills"] }] },
    ]),
    error => error instanceof DocumentValidationError && /同一个 Environment/u.test(error.message),
  );
});

test("批量提交中途 rename 失败时回滚已替换文件", async t => {
  const { catalog, projectKey, root } = await copySnakeUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  t.after(() => setDocumentFsHooks(null));
  withProjectsRoot(t, catalog);

  const frontend = await readDocument({ projectKey, kind: "environment", id: "frontend" });
  const backend = await readDocument({ projectKey, kind: "environment", id: "backend" });
  const frontendOriginal = await readFile(path.join(root, ".Superwork/environments/frontend.json"), "utf8");
  const backendOriginal = await readFile(path.join(root, ".Superwork/environments/backend.json"), "utf8");
  const frontendNext = structuredClone(frontend.content);
  frontendNext.introduction = `${frontendNext.introduction}\nshould-rollback-a`;
  const backendNext = structuredClone(backend.content);
  backendNext.introduction = `${backendNext.introduction}\nshould-rollback-b`;

  let commitRenames = 0;
  setDocumentFsHooks({
    rename: async (from, to) => {
      const target = String(to);
      const source = String(from);
      if (target.startsWith(root) && source.endsWith(".tmp")) {
        commitRenames += 1;
        if (commitRenames >= 2) throw new Error("injected rename failure");
      }
      return fsRename(from, to);
    },
  });

  await assert.rejects(
    () => updateDocuments([
      {
        projectKey,
        kind: "environment",
        id: "frontend",
        expectedRevision: frontend.revision,
        content: frontendNext,
      },
      {
        projectKey,
        kind: "environment",
        id: "backend",
        expectedRevision: backend.revision,
        content: backendNext,
      },
    ]),
    error => error instanceof DocumentCommitError && error.code === "COMMIT_FAILED" && /回滚/.test(error.message),
  );

  assert.equal(await readFile(path.join(root, ".Superwork/environments/frontend.json"), "utf8"), frontendOriginal);
  assert.equal(await readFile(path.join(root, ".Superwork/environments/backend.json"), "utf8"), backendOriginal);
  assert.match(frontendOriginal, /./);
  assert.doesNotMatch(await readFile(path.join(root, ".Superwork/environments/frontend.json"), "utf8"), /should-rollback/);
  assert.doesNotMatch(await readFile(path.join(root, ".Superwork/environments/backend.json"), "utf8"), /should-rollback/);
});

test("项目队列使 MCP 读与 UI queued reader / GET /api/project 看不到批量提交中间态", async t => {
  const { catalog, projectKey, root } = await copySnakeUnderCatalog();
  t.after(() => rm(catalog, { recursive: true, force: true }));
  t.after(() => setDocumentFsHooks(null));
  withProjectsRoot(t, catalog);

  const frontend = await readDocument({ projectKey, kind: "environment", id: "frontend" });
  const backend = await readDocument({ projectKey, kind: "environment", id: "backend" });
  const frontendNext = structuredClone(frontend.content);
  frontendNext.introduction = `${frontendNext.introduction}\nqueue-visible-a`;
  const backendNext = structuredClone(backend.content);
  backendNext.introduction = `${backendNext.introduction}\nqueue-visible-b`;

  const midCommit = deferred();
  const continueCommit = deferred();
  let commitRenames = 0;
  setDocumentFsHooks({
    rename: async (from, to) => {
      const target = String(to);
      const source = String(from);
      if (target.startsWith(root) && source.endsWith(".tmp")) {
        commitRenames += 1;
        await fsRename(from, to);
        if (commitRenames === 1) {
          midCommit.resolve();
          await continueCommit.promise;
        }
        return;
      }
      return fsRename(from, to);
    },
  });

  const writePromise = updateDocuments([
    {
      projectKey,
      kind: "environment",
      id: "frontend",
      expectedRevision: frontend.revision,
      content: frontendNext,
    },
    {
      projectKey,
      kind: "environment",
      id: "backend",
      expectedRevision: backend.revision,
      content: backendNext,
    },
  ]);

  await midCommit.promise;

  let mcpReadFinished = false;
  let queuedReadFinished = false;
  let routeReadFinished = false;
  const mcpReadPromise = readDocument({ projectKey, kind: "environment", id: "frontend" }).then(result => {
    mcpReadFinished = true;
    return result;
  });
  const queuedReadPromise = loadQueuedSuperworkProject(projectKey).then(result => {
    queuedReadFinished = true;
    return result;
  });
  const routeReadPromise = getProjectRoute(
    new Request(`http://127.0.0.1:9664/api/project?${new URLSearchParams({ name: projectKey })}`),
  ).then(async response => {
    routeReadFinished = true;
    assert.equal(response.status, 200);
    return response.json();
  });

  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(mcpReadFinished, false, "MCP 读应阻塞在同一项目队列上");
  assert.equal(queuedReadFinished, false, "UI queued reader 应阻塞在同一项目队列上");
  assert.equal(routeReadFinished, false, "GET /api/project 应阻塞在同一项目队列上");

  // Disk may already show the first file replaced, but queued readers must wait for the full batch.
  const diskDuring = await readFile(path.join(root, ".Superwork/environments/frontend.json"), "utf8");
  assert.match(diskDuring, /queue-visible-a/);

  continueCommit.resolve();
  await writePromise;
  const [mcpReadResult, queuedSnapshot, routeSnapshot] = await Promise.all([
    mcpReadPromise,
    queuedReadPromise,
    routeReadPromise,
  ]);
  assert.equal(mcpReadFinished && queuedReadFinished && routeReadFinished, true);
  assert.match(mcpReadResult.content.introduction, /queue-visible-a/);
  assert.match(
    queuedSnapshot.environments.find(env => env.id === "frontend").introduction,
    /queue-visible-a/,
  );
  assert.match(
    queuedSnapshot.environments.find(env => env.id === "backend").introduction,
    /queue-visible-b/,
  );
  assert.equal("documents" in queuedSnapshot, false);
  assert.match(
    routeSnapshot.environments.find(env => env.id === "frontend").introduction,
    /queue-visible-a/,
  );
  assert.match(
    routeSnapshot.environments.find(env => env.id === "backend").introduction,
    /queue-visible-b/,
  );
  assert.equal("documents" in routeSnapshot, false);
  const backendDisk = JSON.parse(await readFile(path.join(root, ".Superwork/environments/backend.json"), "utf8"));
  assert.match(backendDisk.introduction, /queue-visible-b/);
});

test("项目初始化和文档补丁可在没有 AGENTS.md 的目录中完成", async t => {
  const catalog = await mkdtemp(path.join(os.tmpdir(), "superwork-init-"));
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);
  const projectKey = "099-document-only";
  const root = path.join(catalog, projectKey);
  await mkdir(root, { recursive: true });

  const initialized = await initializeProjectDocuments({
    projectKey, name: "Document-only project", purposeMarkdown: "Project model.",
    startupInstructionsMarkdown: "No startup required.",
    environments: [{ id: "runtime", name: "Runtime", introduction: "Project runtime.", deploymentConfigs: [], domains: [] }],
  });
  assert.deepEqual(initialized.diagnostics, { errors: 0, warnings: 0 });
  const patch = await applyProjectPatch(projectKey, [{
    op: "set_field", target: { kind: "project", id: "project" }, field: "purposeMarkdown", value: "Updated model.",
  }, {
    op: "set_field", target: { kind: "project", id: "project" }, field: "workflows", value: [
      { id: "start-here", title: "Quick start", descriptionMarkdown: "Connect the local workbench." },
    ],
  }]);
  assert.deepEqual(patch.diagnostics, { errors: [], warnings: [] });
  const updatedProject = (await loadSuperworkProject({ root })).project;
  assert.equal(updatedProject.purposeMarkdown, "Updated model.");
  assert.deepEqual(updatedProject.workflows, [{ id: "start-here", title: "Quick start", descriptionMarkdown: "Connect the local workbench." }]);
  await assert.rejects(readFile(path.join(root, "AGENTS.md")), { code: "ENOENT" });
});

test("项目文档补丁接受 I 系列编号并发现两层项目目录", async t => {
  const catalog = await mkdtemp(path.join(os.tmpdir(), "superwork-i-series-"));
  t.after(() => rm(catalog, { recursive: true, force: true }));
  withProjectsRoot(t, catalog);
  const projectKey = "I01-USB-IP-Linker";
  const root = path.join(catalog, "I", projectKey);
  await createTestSnakeProject(root);
  const serviceDomainPath = path.join(root, ".Superwork/domains/snake-game-service.json");
  const serviceDomain = JSON.parse(await readFile(serviceDomainPath, "utf8"));
  serviceDomain.interfaces[0].title = "Snake API";
  await writeFile(serviceDomainPath, `${JSON.stringify(serviceDomain, null, 2)}\n`);

  const patch = await applyProjectPatch(projectKey, [
    { op: "set_field", target: { kind: "project", id: "project" }, field: "id", value: "I01-USB-IP-Linker" },
    { op: "set_field", target: { kind: "project", id: "project" }, field: "name", value: "I01 USB/IP Linker" },
  ]);
  assert.deepEqual(patch.diagnostics.errors, []);
  const map = await readProjectMap(projectKey, { includeDiagnostics: true });
  assert.equal(map.project.id, "I01-USB-IP-Linker");
  assert.equal(map.project.name, "I01 USB/IP Linker");
  assert.deepEqual(map.diagnostics.errors, []);
});

test("只发现两层目录，项目内停止，隔离同名项目和链接", async t => {
  const { listLocalProjects, resolveProjectDirectory } = await import("../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceData.ts");
  const root = await mkdtemp(path.join(os.tmpdir(), "superwork-groups-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["004-sample", "B/B01-Superwork", "B/other", "B/other/inside", "研发 组/deep", "研发 组/子组/third", "A/demo", "B/demo", ".hidden/h", "node_modules/n"]) {
    const metadata = path.join(root, name, ".Superwork");
    await mkdir(metadata, { recursive: true });
    await writeFile(path.join(metadata, "project.json"), JSON.stringify({ name }));
  }
  let symlinksSupported = true;
  try { await symlink(root, path.join(root, "B/loop"), "dir"); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && ["EPERM", "EACCES"].includes(String(error.code))) symlinksSupported = false;
    else throw error;
  }
  await mkdir(path.join(root, "linked"));
  if (symlinksSupported) await symlink(path.join(root, "004-sample/.Superwork"), path.join(root, "linked/.Superwork"), "dir");
  const projects = await listLocalProjects(root);
  assert.deepEqual(projects.map(item => item.id).sort(), ["004-sample", "A/demo", "B/demo", "B01-Superwork", "deep", "other"]);
  assert.deepEqual(projects.find(p => p.id === "deep").folders, ["研发 组"]);
  for (const item of projects) assert.equal(await resolveProjectDirectory(item.id, root), path.join(root, item.name));
  await mkdir(path.join(root, "uninitialized"));
  assert.equal(await resolveProjectDirectory("uninitialized", root), path.join(root, "uninitialized"));
  const invalidIds = ["A", "B", "../004-sample", "B/B01-Superwork", "demo", "inside", "third", "研发 组/子组/third", "A/../B/demo"];
  if (symlinksSupported) invalidIds.push("linked");
  for (const id of invalidIds) {
    await assert.rejects(resolveProjectDirectory(id, root));
  }
});

test("目录监听跟随第二层项目创建、文件夹改名和删除", async t => {
  const { createProjectsCatalogWatcher, listLocalProjects } = await import("../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceData.ts");
  const root = await mkdtemp(path.join(os.tmpdir(), "superwork-watch-"));
  const group = path.join(root, "客户端");
  await mkdir(group, { recursive: true });
  let changes = 0;
  let ready;
  const started = new Promise(resolve => { ready = resolve; });
  const close = createProjectsCatalogWatcher(() => { changes++; }, root, ready);
  t.after(async () => { close(); await rm(root, { recursive: true, force: true }); });
  await started;
  async function afterChange(action) {
    const before = changes;
    await action();
    for (let i = 0; i < 100 && changes === before; i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(changes > before);
    return listLocalProjects(root);
  }
  const created = await afterChange(async () => {
    const meta = path.join(group, "demo", ".Superwork");
    await mkdir(meta, { recursive: true });
    await writeFile(path.join(meta, "project.json"), JSON.stringify({ name: "Demo" }));
  });
  assert.deepEqual(created[0].folders, ["客户端"]);
  const moved = path.join(root, "新组");
  const renamed = await afterChange(() => fsRename(group, moved));
  assert.deepEqual(renamed[0].folders, ["新组"]);
  assert.deepEqual(await afterChange(() => rm(moved, { recursive: true })), []);
});
