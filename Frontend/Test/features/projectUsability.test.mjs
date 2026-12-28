import assert from "node:assert/strict";
import { superworkTest } from "../testKit.mjs";

const projectKey = "B01-Superwork";
const coreUrl = process.env.SUPERWORK_CORE_URL || "http://127.0.0.1:9664";
const backendUrl = process.env.SUPERWORK_BACKEND_URL || "http://127.0.0.1:9666";
const endpoint = new URL("/api/mcp", coreUrl);

async function callMcp(id, method, params = {}, expectMissing = false) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 200, `${method} 应返回 HTTP 200`);
  const eventStream = await response.text();
  const message = eventStream.split(/\r?\n/u).find(line => line.startsWith("data: "));
  assert.ok(message, `${method} 应返回 MCP 消息`);
  const result = JSON.parse(message.slice("data: ".length));
  if (expectMissing) {
    assert.match(result.error?.message ?? result.result?.content?.[0]?.text ?? "", /not found|unknown tool|unrecognized tool/i, params.name);
    return;
  }
  assert.equal(result.error, undefined, `${method} 不应返回 JSON-RPC 错误`);
  return result.result;
}

superworkTest(
  {
    testId: "test-project-runtime-usability",
    targetIds: [projectKey],
    requiresReview: false,
    expectedOutput: "工作台首页可访问；MCP 可初始化并读取 B01-Superwork 项目索引；项目结构诊断无错误。",
  },
  import.meta.url,
  "Frontend workbench and Backend MCP are usable over HTTP",
  async () => {
    const backendHealth = await fetch(new URL("/health", backendUrl), { signal: AbortSignal.timeout(5_000) });
    assert.equal(backendHealth.status, 200, "Backend 应作为独立 HTTP 服务运行");
    assert.deepEqual(await backendHealth.json(), { service: "b01-superwork-backend", status: "ready" });

    const readProjects = async base => {
      const response = await fetch(new URL("/api/rpc/projects/list", base), { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({json:{}}), signal:AbortSignal.timeout(5_000) });
      assert.equal(response.status, 200, "Backend oRPC 项目目录查询应成功");
      return (await response.json()).json;
    };
    const backendProjectList = await readProjects(backendUrl);
    assert.ok(backendProjectList.projects.some(project => project.id === projectKey), "Backend 项目查询应包含当前项目");

    const frontendProjectList = await readProjects(coreUrl);
    assert.deepEqual(frontendProjectList, backendProjectList, "Frontend 同源代理应保留 Backend oRPC 项目响应");

    const page = await fetch(new URL("/", coreUrl), { signal: AbortSignal.timeout(5_000) });
    assert.equal(page.status, 200, "工作台首页应返回 HTTP 200");
    assert.match(page.headers.get("content-type") || "", /text\/html/u, "工作台首页应返回 HTML");
    assert.match(await page.text(), /B01 Superwork/u, "首页应呈现工作台内容而非空响应");

    const initialized = await callMcp(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "019-project-usability-test", version: "1.0" },
    });
    assert.equal(initialized.serverInfo?.name, "b01-superwork-backend", "MCP 应标识为 Backend 服务");

    const toolList = await callMcp(2, "tools/list");
    const expected = [
      "apply_project_patch", "complete_project_milestone", "complete_project_task", "discover_test_suites",
      "initialize_project_documents", "list_projects", "publish_project_release", "query_decision_sources",
      "query_diagnostics", "query_tasks", "query_test_results", "read_document_relations", "read_entity",
      "read_project_map", "read_project_tests", "read_roadmap", "read_versions",
      "resolve_test_review", "run_project_tests", "search_project", "update_roadmap",
    ];
    assert.deepEqual(toolList.tools.map(tool => tool.name).sort(), expected);
    const removed = [
      "read_private_project_registry", "write_private_project_registry",
      "find_project_work", "list_project_tasks", "read_project_task", "read_task_context",
      "read_project_milestone", "read_project_roadmap", "list_project_launch_versions", "read_project_launch_plan",
      "apply_project_roadmap_changes", "apply_project_roadmap_patch", "list_project_test_runs",
      "read_current_project_test_status", "read_project_test_run", "projects_list", "roadmap_read", "roadmap_versions",
      "testRuns_current", "testRuns_list", "testRuns_read", "project_archivePreview", "project_documentComparison",
      "project_layoutCache", "project_read", "project_source", "testRuns_ingest",
    ];
    for (const [i, name] of removed.entries()) await callMcp(100 + i, "tools/call", { name, arguments: {} }, true);

    const readResult = await callMcp(3, "tools/call", {
      name: "read_project_map",
      arguments: { projectKey, includeDiagnostics: true },
    });
    assert.equal(readResult.isError, false, "项目索引读取不应报错");
    const map = JSON.parse(readResult.content?.find(item => item.type === "text")?.text || "null");
    assert.equal(map.project?.id, projectKey, "MCP 应返回当前项目索引");
    assert.ok(map.environments?.length, "项目索引应包含 Environment");
    assert.deepEqual(map.diagnostics?.errors, [], "当前项目索引不应有结构错误");
  },
);
