import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { FREE_PORT_LAYOUT_ALGORITHM, freePortLayoutCacheKey, freePortLayoutSnapshotKey } from "@a04/algorithm";
import { superworkTest } from "../testKit.mjs";
import { environmentFreePortGraph } from "../../src/ProjectExplorer/RelationshipGraphs/graphAdapters/environmentFreePortGraph.ts";
import { projectFreePortGraph } from "../../src/ProjectExplorer/RelationshipGraphs/graphAdapters/projectFreePortGraph.ts";
import { componentFreePortGraph } from "../../src/ProjectExplorer/RelationshipGraphs/graphAdapters/componentFreePortGraph.ts";
import { loadSuperworkProject } from "../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceData.ts";
import {
  componentFreePortGraph as backendComponentFreePortGraph,
  environmentFreePortGraph as backendEnvironmentFreePortGraph,
  projectFreePortGraph as backendProjectFreePortGraph,
} from "../../../Backend/src/ProjectData/GraphLayout/freePortGraphInput.ts";
import { fileURLToPath } from "node:url";

const fixture = JSON.parse(await readFile(new URL("../fixtures/environment-component-function-graph.json", import.meta.url), "utf8"));
const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));

superworkTest(
  {
    testId: "test-domain-project-explorer",
    targetIds: ["project-explorer"],
    requiresReview: false,
      expectedOutput: "B01 将 Environment 内的 Domain 关系聚合为 A04 NodeEdge 图，不在 Environment 概览展示 Function Port。",
  },
  import.meta.url,
  "Environment 图适配从 Component Function 图生成 Domain 投影",
  async () => {
    const project = structuredClone(fixture);
    const model = environmentFreePortGraph(project, "frontend");
    assert.deepEqual(model.graph.containerGroups, [{ id: "frontend", label: "Frontend" }]);
    assert.deepEqual(model.graph.nodes.filter(node => node.containerGroupId === "frontend").map(node => node.id), [
      "domain:project-explorer",
      "domain:project-test-view",
      "domain:workspace-layout",
    ]);

    assert.ok(model.graph.nodes.every(node => node.groups.length === 0), "Environment nodes do not expose Function Ports");
    assert.ok(model.graph.edges.every(edge => "sourceNodeId" in edge), "Environment relations connect Domain/peer nodes directly");
    const backendRelation = model.graph.edges.find(edge => edge.sourceNodeId === "domain:project-explorer"
      && edge.targetNodeId === "domain:workspace-layout");
    assert.ok(backendRelation, "the actual cross-Domain dependency remains visible after aggregation");
    assert.deepEqual(model.nodeSelections.get("domain:workspace-layout"), { kind: "domain", id: "workspace-layout" });
  },
);

test("Component 前端适配与 Backend 布局输入保持一致", async () => {
  const snapshot = await loadSuperworkProject({ root: projectRoot, includeSourceLineCounts: false });
  for (const domain of snapshot.environments.flatMap(environment => environment.domains)) {
    assert.deepEqual(
      componentFreePortGraph(snapshot.project.projectGraph, domain.id),
      backendComponentFreePortGraph(snapshot.project.projectGraph, domain.id),
      domain.id,
    );
  }
  for (const environment of snapshot.environments) {
    assert.deepEqual(
      environmentFreePortGraph(snapshot.project.projectGraph, environment.id).graph,
      backendEnvironmentFreePortGraph(snapshot.project.projectGraph, environment.id),
      `environment:${environment.id}`,
    );
  }
  assert.deepEqual(
    projectFreePortGraph(snapshot.project.projectGraph).graph,
    backendProjectFreePortGraph(snapshot.project.projectGraph),
    "project",
  );
});

superworkTest(
  {
    testId: "test-project-explorer-external-interface-adapter",
    targetIds: ["project-explorer"],
    requiresReview: false,
  expectedOutput: "Environment 图将外部 Function 调用折叠为 peer Environment 与 Domain 之间的 NodeEdge。",
  },
  import.meta.url,
  "外部服务以聚合关系接入 Environment 图",
  async () => {
    const model = environmentFreePortGraph(fixture, "agent");
    const peer = model.graph.nodes.find(node => node.id === "peer-external-environment:codex-cli-app-server");
    assert.equal(peer?.label, "Codex CLI app-server");
    assert.equal(peer.containerGroupId, undefined, "external peers remain outside the current Environment Group");
    assert.deepEqual(peer.groups, [], "external Environment nodes do not expose Function Ports");
    assert.equal(model.nodeSelections.has(peer.id), false, "an external Environment is not mapped to an internal Environment selector");
    assert.ok(model.graph.edges.some(edge => edge.sourceNodeId === peer.id), "the declared external Function is represented by an aggregated NodeEdge");
  },
);

superworkTest(
  {
    testId: "test-project-explorer-project-graph-derivation",
    targetIds: ["project-explorer"],
    requiresReview: false,
    expectedOutput: "项目图由 Environment 图适配结果推导为 Environment 间 Node-to-Node 关系。",
  },
  import.meta.url,
  "项目图从 Environment 图派生环境节点与关系",
  async () => {
    const model = projectFreePortGraph(fixture);
    assert.ok(model.graph.nodes.length > 0);
    assert.equal(model.graph.containerGroups.length, 0, "the project overview has no nested Environment Group");
    assert.ok(model.graph.nodes.every(node => node.groups.length === 0), "project nodes do not expose Environment-level Interface Ports");
    assert.ok(model.graph.nodes.every(node => node.id.startsWith("environment:") || node.id.startsWith("external-environment:")));
    assert.ok(model.graph.edges.every(edge => edge.sourceNodeId.startsWith("environment:")
      || edge.sourceNodeId.startsWith("external-environment:")));
    assert.ok(model.graph.edges.every(edge => edge.targetNodeId.startsWith("environment:")
      || edge.targetNodeId.startsWith("external-environment:")));
  },
);

superworkTest(
  {
    testId: "test-environment-algorithm-b-layout-cache-contract",
    targetIds: ["B01-Superwork", "frontend", "backend", "agent"],
    requiresReview: false,
    expectedOutput: "Backend 启动与图文档变化时自动排队计算 A04 Algorithm B，并持久化通过几何硬约束的结果；Frontend 只轮询状态并读取布局快照。",
  },
  import.meta.url,
  "Project 与 Environment 使用 Algorithm B 输入指纹和持久缓存",
  async () => {
    assert.match(FREE_PORT_LAYOUT_ALGORITHM, /^a04-algorithm-b-gpu-v[0-9]+$/u);
    const snapshot = await loadSuperworkProject({ projectName: "B01-Superwork", includeSourceLineCounts: false });
    assert.ok(snapshot.environments.length > 0, "The project must expose Environment graphs for regression acceptance");
    const assertLayoutCache = async (scope, graph, label) => {
      const snapshotKey = freePortLayoutSnapshotKey(graph);
      const cacheKey = freePortLayoutCacheKey(graph);
      const response = await fetch("http://127.0.0.1:9666/api/rpc/project/layoutCache", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({json:{projectKey:"B01-Superwork",scope,cacheKey,snapshotKey}}) });
      assert.equal(response.ok, true, `${label} oRPC layout query returned HTTP ${response.status}`);
      const envelope = await response.json();
      const body = envelope.json;
      assert.ok(["idle", "queued", "running", "ready", "stopped", "failed"].includes(body.status?.status), `${label} cache status must be a Backend job state`);
      // A running optimizer may already have saved a matching, valid incumbent.
      if (body.status.status === "ready") assert.equal(body.status.snapshotAvailable, true);
      if (!body.status.snapshotAvailable) {
        assert.equal(body.snapshot, null, `${label} cache miss must not expose a stale Algorithm A snapshot`);
        return;
      }
      assert.equal(body.snapshot?.key, snapshotKey, `${label} persisted snapshot must match the Algorithm B graph input`);
      assert.equal(body.status?.key, cacheKey, `${label} cache state must match the shared versioned cache identity`);
      for (const node of graph.nodes) for (const group of node.groups) for (const portId of group.portIds) {
        const point = body.snapshot?.result?.optimized?.ports?.[portId];
        assert.ok(point && Number.isFinite(point.x) && Number.isFinite(point.y), `${label} layout must include finite geometry for Port ${portId}`);
      }
      const geometry = body.snapshot?.result?.optimized?.geometryChecks;

      assert.ok(geometry, `${label} Algorithm B must return hard-geometry diagnostics`);
      assert.equal(geometry.ok, true, `${label} failed hard geometry acceptance: ${JSON.stringify(geometry)}`);
      assert.equal(geometry.pairwiseClear, true, `${label} Nodes must preserve their required clearance`);
      assert.equal(geometry.laneClean, true, `${label} distinct routes must preserve their required lane spacing`);
      assert.equal(geometry.portLabelsClean, true, `${label} output Port labels must remain clear`);
      assert.equal(geometry.orthogonal, true, `${label} every emitted route must remain orthogonal`);
      assert.equal(geometry.groupBoundaryClean, true, `${label} routes must preserve Environment Group boundary clearance`);
    };
    await assertLayoutCache("project", projectFreePortGraph(snapshot.project.projectGraph).graph, "Project");
    for (const environment of snapshot.environments) {
      await assertLayoutCache(
        `environment:${environment.id}`,
        environmentFreePortGraph(snapshot.project.projectGraph, environment.id).graph,
        environment.name,
      );
    }
  },
);
