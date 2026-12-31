import assert from "node:assert/strict";
import { hasFreePortLayoutGeometry } from "../../vendor/a04/src/Algorithms/graph/freePortLayout.ts";
import { layoutFreePortGraphGpu } from "../../vendor/a04/src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";
import { superworkTest } from "../testKit.mjs";

superworkTest(
  {
    testId: "test-free-port-layout-snapshot-geometry-guard",
    targetIds: ["project-explorer"],
    requiresReview: false,
    expectedOutput: "含有缺失 Port 坐标或节点边界的持久快照会被拒绝，画布不会解引用 undefined 几何数据。",
  },
  import.meta.url,
  "布局画布拒绝缺失 Port 坐标的快照",
  async () => {
    const graph = { nodes: [{ id: "node", width: 120, height: 72, groups: [{ id: "outputs", portIds: ["out:missing"], order: "fixed" }] }], edges: [] };
    const base = { graphBounds: { x: 0, y: 0, width: 120, height: 72 }, bounds: { node: { x: 0, y: 0, width: 120, height: 72 } }, portSides: { "out:missing": "east" } };
    assert.equal(hasFreePortLayoutGeometry(graph, { ...base, ports: {} }), false, "missing Port coordinates are invalid");
    assert.equal(hasFreePortLayoutGeometry(graph, { ...base, ports: { "out:missing": { x: 120, y: 36 } } }), true, "complete geometry remains renderable");
    assert.equal(hasFreePortLayoutGeometry(graph, { ...base, bounds: {}, ports: { "out:missing": { x: 120, y: 36 } } }), false, "missing Node bounds are invalid");
  },
);

superworkTest(
  {
    testId: "test-free-port-layout-fanout-tree-early-acceptance",
    targetIds: ["project-explorer"],
    requiresReview: false,
    expectedOutput: "扇出布局一旦找到零交叉且满足硬几何约束的分叉树，就结束该扇出树搜索并保留有效布局。",
  },
  import.meta.url,
  "零交叉有效扇出树提前结束精确搜索",
  async () => {
    const targets = ["target-a", "target-b", "target-c"];
    const graph = {
      nodes: [
        { id: "source", label: "Source", color: "#345", width: 120, height: 72, groups: [{ id: "source-out", portIds: ["source-port"], order: "fixed", direction: "output" }] },
        ...targets.map((id, index) => ({
          id,
          label: `Target ${index + 1}`,
          color: "#456",
          width: 120,
          height: 72,
          groups: [{ id: `${id}-in`, portIds: [`${id}-port`], order: "fixed", direction: "input" }],
        })),
      ],
      edges: [{ id: "fanout", sourcePortId: "source-port", targetPortIds: targets.map(id => `${id}-port`) }],
    };
    const result = await layoutFreePortGraphGpu(graph, {
      maxTopologyPlacements: 0,
      maxRuntimeMs: 5000,
      generations: 1,
      population: 64,
      candidateScorer: () => ({ scores: new Float32Array(64), valid: new Uint8Array(64).fill(1), renderer: "test scorer", elapsedMs: 0 }),
    });
    assert.equal(result.hardValid, true);
    assert.equal(result.result.optimized.crossings, 0);
  },
);

superworkTest(
  {
    testId: "test-free-port-layout-baseline-checkpoint",
    targetIds: ["project-explorer"],
    requiresReview: false,
    expectedOutput: "Algorithm B 尽早发布通过硬几何校验的基础布局，并按 Backend 配置限制拓扑候选枚举。",
  },
  import.meta.url,
  "Algorithm B 在拓扑搜索前发布有效基础布局",
  async () => {
    const graph = {
      nodes: [
        { id: "source", label: "Source", color: "#345", width: 120, height: 72, groups: [{ id: "source-out", portIds: ["source-port"], order: "fixed", direction: "output" }] },
        { id: "target", label: "Target", color: "#456", width: 120, height: 72, groups: [{ id: "target-in", portIds: ["target-port"], order: "fixed", direction: "input" }] },
      ],
      edges: [{ id: "call", sourcePortId: "source-port", targetPortId: "target-port" }],
    };
    const incumbentStages = [];
    const progressStages = [];
    const result = await layoutFreePortGraphGpu(graph, {
      maxTopologyPlacements: 0,
      maxRuntimeMs: 5000,
      generations: 1,
      population: 64,
      candidateScorer: () => ({ scores: new Float32Array(64), valid: new Uint8Array(64).fill(1), renderer: "test scorer", elapsedMs: 0 }),
      onIncumbent: incumbent => incumbentStages.push(incumbent.stage),
      onProgress: progress => progressStages.push(progress.stage),
    });
    assert.ok(incumbentStages.includes("基础布局"), "the verified baseline is available before topology search");
    assert.ok(progressStages.includes("基础布局精确路由"), "the UI can report the initial exact-routing stage");
    assert.ok(result.hardValid, "baseline publication still requires all hard geometry checks");
  },
);
