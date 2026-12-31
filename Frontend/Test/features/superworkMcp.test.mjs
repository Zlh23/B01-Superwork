import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { POST } from "../../../Backend/src/http/routes/mcp/route.ts";
import { createMcpHandler } from "mcp-handler";
import { registerSuperworkMcpTools } from "../../../Backend/src/ProjectData/ProjectService/superworkMcp.ts";
import { registerProjectValidationTestTools } from "../../../Backend/src/ProjectValidation/TestRunner/testMcp.ts";
import { assertLocalhostMcpRequest } from "../../../Backend/src/ProjectData/ProjectService/localhostGuard.ts";
import { createTestSnakeProject } from "../support/test-snake-project.mjs";

const projectRoot = path.resolve("..");
process.env.SUPERWORK_PROJECTS_ROOT = path.dirname(projectRoot);

function mcpPost(handler, body) {
  return handler(new Request("http://127.0.0.1:9664/api/mcp", {
    method: "POST",
    headers: {
      host: "127.0.0.1:9664",
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  }));
}

async function readJsonRpc(response) {
  const contentType = response.headers.get("content-type") || "";
  const text = await response.text();
  if (contentType.includes("text/event-stream")) {
    const dataLine = text.split("\n").find(line => line.startsWith("data: "));
    assert.ok(dataLine, `缺少 SSE data: ${text}`);
    return JSON.parse(dataLine.slice(6));
  }
  return JSON.parse(text);
}

test("MCP Streamable HTTP initialize 与 tools/list 可用", async () => {
  const handler = createMcpHandler(server => { registerSuperworkMcpTools(server); registerProjectValidationTestTools(server); }, {
    serverInfo: { name: "B01-Superwork-core-test", version: "0.0.0" },
  });

  const initResponse = await mcpPost(handler, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "0.0.0" },
    },
  });
  assert.equal(initResponse.status, 200);
  const initPayload = await readJsonRpc(initResponse);
  assert.equal(initPayload.id, 1);
  assert.ok(initPayload.result?.serverInfo?.name || initPayload.result?.capabilities);

  const listResponse = await mcpPost(handler, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });
  assert.equal(listResponse.status, 200);
  const listPayload = await readJsonRpc(listResponse);
  const names = (listPayload.result?.tools || []).map(tool => tool.name).sort();
  assert.deepEqual(names, [
    "apply_project_patch",
    "discover_test_suites",
    "initialize_project_documents",
    "list_projects",
    "query_decision_sources",
    "query_tasks",
    "query_test_results",
    "read_document_relations",
    "read_entity",
    "read_project_map",
    "read_project_tests",
    "resolve_test_review",
    "run_project_tests",
    "search_project",
  ]);

  const previousEmbeddingUrl = process.env.SUPERWORK_EMBEDDING_BASE_URL;
  delete process.env.SUPERWORK_EMBEDDING_BASE_URL;
  try {
    const searchResponse = await mcpPost(handler, {
      jsonrpc: "2.0", id: 10, method: "tools/call",
      params: { name: "search_project", arguments: { projectKey: "B01-Superwork", query: "search_project", types: ["operation"], limit: 3 } },
    });
    const searchPayload = await readJsonRpc(searchResponse);
    assert.notEqual(searchPayload.result?.isError, true);
    const search = JSON.parse(searchPayload.result?.content?.[0]?.text || "{}");
    assert.equal(search.retrievalMode, "keyword");
    assert.ok(search.results.some(result => result.id === "search_project"));
  } finally {
    if (previousEmbeddingUrl === undefined) delete process.env.SUPERWORK_EMBEDDING_BASE_URL;
    else process.env.SUPERWORK_EMBEDDING_BASE_URL = previousEmbeddingUrl;
  }

  const compactMapResponse = await mcpPost(handler, {
    jsonrpc: "2.0", id: 5, method: "tools/call",
    params: { name: "read_project_map", arguments: { projectKey: "B01-Superwork" } },
  });
  const compactMap = JSON.parse((await readJsonRpc(compactMapResponse)).result.content[0].text);
  assert.equal("graph" in compactMap, false);
  assert.ok(Array.isArray(compactMap.environments[0].domains[0].components));
  assert.ok(compactMap.environments[0].domains[0].components.every(component => Array.isArray(component.functions)));
  assert.equal("testCatalog" in compactMap, false);

  const scopedMapResponse = await mcpPost(handler, {
    jsonrpc: "2.0", id: 6, method: "tools/call",
    params: { name: "read_project_map", arguments: { projectKey: "B01-Superwork", scope: { kind: "domain", id: "project-data" } } },
  });
  const scopedMap = JSON.parse((await readJsonRpc(scopedMapResponse)).result.content[0].text);
  assert.deepEqual(scopedMap.environments.map(environment => environment.domains.map(domain => domain.id)), [["project-data"]]);
  assert.equal("graph" in scopedMap, false);

  const graphMapResponse = await mcpPost(handler, {
    jsonrpc: "2.0", id: 7, method: "tools/call",
    params: { name: "read_project_map", arguments: { projectKey: "B01-Superwork", includeGraph: true } },
  });
  const graphMap = JSON.parse((await readJsonRpc(graphMapResponse)).result.content[0].text);
  assert.ok(Array.isArray(graphMap.graph.functions));

  const reportResponse = await mcpPost(handler, {
    jsonrpc: "2.0",
    id: 8,
    method: "tools/call",
    params: { name: "query_test_results", arguments: { mode: "list", projectKey: "B01-Superwork", limit: 1 } },
  });
  assert.equal(reportResponse.status, 200);
  const reportPayload = await readJsonRpc(reportResponse);
  assert.notEqual(reportPayload.result?.isError, true);
  const reportResult = JSON.parse(reportPayload.result?.content?.[0]?.text || "{}");
  assert.ok(Array.isArray(reportResult.runs));
  assert.ok(!("cases" in (reportResult.runs[0] || {})), "run listing returns summaries, not raw case events");

  const invalidTargetResponse = await mcpPost(handler, {
    jsonrpc: "2.0",
    id: 9,
    method: "tools/call",
    params: { name: "run_project_tests", arguments: { projectKey: "B01-Superwork", target: { kind: "function", id: "missing-function" } } },
  });
  const invalidTargetPayload = await readJsonRpc(invalidTargetResponse);
  assert.equal(invalidTargetPayload.result?.isError, true);
  assert.match(invalidTargetPayload.result?.content?.[0]?.text || "", /找不到 Function/u);
});

test("MCP 拒绝越界和绝对测试路径并保持原文档不变", async t => {
  const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-test-catalog-paths-"));
  const projectKey = "B01-Superwork";
  const destination = path.join(projectsRoot, "B", projectKey);
  const sourceRoot = projectRoot;
  const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
    else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
    await rm(projectsRoot, { recursive: true, force: true });
  });
  await cp(path.join(sourceRoot, ".Superwork"), path.join(destination, ".Superwork"), { recursive: true });
  for (const environment of ["Frontend", "Backend", "Agent"]) {
    await cp(path.join(sourceRoot, environment), path.join(destination, environment), {
      recursive: true,
      filter: source => !["node_modules", "vendor", ".next", "test-results", ".git"].some(segment => source.split(path.sep).includes(segment)),
    });
  }
  process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;

  const projectDocumentPath = path.join(destination, ".Superwork/test.json");
  const originalText = await readFile(projectDocumentPath, "utf8");
  const originalCatalog = JSON.parse(originalText).testCatalog;
  const fullCatalogRead = (await readJsonRpc(await mcpPost(createMcpHandler(server => { registerSuperworkMcpTools(server); }, {
    serverInfo: { name: "B01-Superwork-test-entity-read", version: "0.0.0" },
  }), {
    jsonrpc: "2.0", id: 39, method: "tools/call",
    params: { name: "read_project_map", arguments: { projectKey, includeTestCatalog: true } },
  }))).result;
  assert.equal(fullCatalogRead.isError, false);
  assert.deepEqual(JSON.parse(fullCatalogRead.content[0].text).testCatalog, originalCatalog);
  const handler = createMcpHandler(server => { registerSuperworkMcpTools(server); registerProjectValidationTestTools(server); }, {
    serverInfo: { name: "B01-Superwork-catalog-path-test", version: "0.0.0" },
  });
  const callPatch = async (id, catalog) => {
    const response = await mcpPost(handler, {
      jsonrpc: "2.0", id, method: "tools/call",
      params: { name: "apply_project_patch", arguments: { projectKey, changes: [{ op: "replace_test_catalog", testCatalog: catalog }] } },
    });
    return (await readJsonRpc(response)).result;
  };
  const firstEntry = Object.values(originalCatalog).flat()
    .find(entry => entry.judge === "exit-code");
  assert.ok(firstEntry?.files.length);
  for (const [index, invalidPath] of [
    "../outside.mjs", "/tmp/external.mjs",
  ].entries()) {
    const invalidCatalog = structuredClone(originalCatalog);
    const entry = Object.values(invalidCatalog).flat()
      .find(candidate => candidate.id === firstEntry.id);
    entry.files[0] = invalidPath;
    const result = await callPatch(40 + index, invalidCatalog);
    assert.equal(result?.isError, true);
    assert.match(result.content[0].text, /相对路径/u);
    assert.equal(await readFile(projectDocumentPath, "utf8"), originalText);
  }
  const domainCatalogResult = (await readJsonRpc(await mcpPost(handler, {
    jsonrpc: "2.0", id: 50, method: "tools/call",
    params: { name: "apply_project_patch", arguments: { projectKey, changes: [{
      op: "set_field", target: { kind: "domain", id: "project-validation" }, field: "testCatalog", value: originalCatalog,
    }] } },
  }))).result;
  assert.equal(domainCatalogResult?.isError, true);
  assert.match(domainCatalogResult.content[0].text, /不允许修改 domain 的字段 testCatalog/u);
  assert.equal(await readFile(projectDocumentPath, "utf8"), originalText);
});

test("无 ProjectValidation Domain 的项目可通过 MCP 登记、读取和查询 Test JSON", async t => {
  const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-mcp-project-test-json-"));
  const projectKey = "test-snake-" + randomUUID();
  const projectRoot = path.join(projectsRoot, projectKey);
  const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
    else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
    await rm(projectsRoot, { recursive: true, force: true });
  });
  await createTestSnakeProject(projectRoot);
  process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
  const handler = createMcpHandler(server => { registerSuperworkMcpTools(server); registerProjectValidationTestTools(server); }, {
    serverInfo: { name: "superwork-project-test-json", version: "0.0.0" },
  });
  const call = async (id, name, args) => (await readJsonRpc(await mcpPost(handler, {
    jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args },
  }))).result;
  const catalog = { interfaces: [], domains: [], environments: [], project: [{
    id: "project-check", title: "Project check", targets: [{ kind: "project", id: "test-snake-fixture" }],
    verification: "Run the project check.", expectedOutput: "The project behavior matches its acceptance criteria.", files: [], judge: "exit-code", workingDirectory: ".", command: ["node", "-e", "process.exit(0)"],
  }] };
  const patchResult = await call(1, "apply_project_patch", { projectKey, changes: [
    { op: "replace_test_catalog", testCatalog: catalog },
  ] });
  assert.equal(patchResult.isError, false);
  const statusResult = await call(2, "query_test_results", { projectKey });
  const status = JSON.parse(statusResult.content[0].text);
  assert.equal(status.state, "untested");
  assert.deepEqual(status.summary, { total: 1, passed: 0, failed: 0, review: 0, untested: 1 });
  assert.equal(status.cases[0].testId, "project-check");
  const runResult = await call(3, "run_project_tests", { projectKey, selection: "unfinished" });
  assert.equal(runResult.isError, false);
  const result = JSON.parse(runResult.content[0].text);
  assert.equal(result.summary.passed, 1);
  assert.deepEqual(result.exceptions, []);
  const completed = JSON.parse((await call(4, "query_test_results", { projectKey })).content[0].text);
  assert.equal(completed.summary.passed, 1);
  assert.deepEqual(completed.cases, []);
  assert.deepEqual(completed.runIds, [result.runId]);
  const query = async args => {
    const response = await call(5, "query_test_results", { projectKey, ...args });
    assert.equal(response.isError, false, JSON.stringify(response));
    return JSON.parse(response.content[0].text);
  };
  assert.equal((await query({ includePassed: true })).cases[0].latestRunId, result.runId);
  assert.deepEqual((await query({ mode: "list", offset: 99 })).runs, []);
  const detail = await query({ mode: "run", runId: result.runId, testId: "project-check", includeRaw: true, limit: 1 });
  assert.ok(detail.cases[0].events.length <= 1);
  assert.ok((await call(6, "query_test_results", { projectKey, mode: "run", runId: result.runId, testId: "missing" })).isError);
  await call(7, "run_project_tests", { projectKey, selection: "all" });
  const first = await query({ mode: "list", limit: 1 });
  assert.equal(first.nextOffset, 1);
  assert.equal((await query({ mode: "list", offset: 1 })).runs[0].runId, result.runId);
});

test("MCP 路由护栏在跨源时先于 handler 拒绝", async () => {
  const blocked = assertLocalhostMcpRequest(new Request("http://127.0.0.1:9664/api/mcp", {
    method: "POST",
    headers: { host: "127.0.0.1:9664", origin: "https://attacker.test" },
  }));
  assert.equal(blocked?.status, 403);
});

test("MCP selectors reject ambiguity and arbitrary writes before dispatch", async () => {
  for (const [name, args] of [
    ["query_tasks", { query: "x", taskId: "y" }], ["query_tasks", { query: "x", milestoneId: "y" }],
    ["query_tasks", { evidenceLimit: 1 }], ["query_tasks", { include: ["tests"] }],
    ["read_entity", { target: { kind: "project", id: "project" }, workflowIds: ["x"], includeFull: true }],
    ["read_roadmap", { milestoneId: "x", includeFull: true }],
    ["read_versions", { tag: "x", currentTag: "y" }], ["read_versions", { tag: "x", refresh: true }],
    ["update_roadmap", { changes: [] }], ["update_roadmap", { changes: [{ op: "replace", path: "", value: {} }] }],
    ["update_roadmap", { changes: [{ op: "update_plan", fields: { tasks: [] } }] }],
    ["query_test_results", { mode: "run" }], ["query_test_results", { mode: "list", target: { kind: "project" } }],
    ["query_test_results", { mode: "current", testId: "x" }],
  ]) {
    const rpc = await readJsonRpc(await mcpPost(POST, { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name, arguments: { projectKey: "fixture", ...args } } }));
    assert.ok(rpc.result?.isError || rpc.error, JSON.stringify({ name, args, rpc }));
  }
});
