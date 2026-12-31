import assert from "node:assert/strict";
import test from "node:test";
import { testScopeIds } from "../../../Backend/src/ProjectData/ProjectStorage/testCatalogSelection.ts";

test("Function 测试范围只包含被请求的 Function", () => {
  const snapshot = {
    environments: [{ domains: [{ components: [
      { id: "relationship-graphs", functions: [{ id: "graph-view" }, { id: "layout-snapshot" }] },
    ] }] }],
    project: { projectGraph: { externalEnvironments: [] } },
  };
  assert.deepEqual(testScopeIds(snapshot, { kind: "function", id: "graph-view" }), ["graph-view"]);
  assert.throws(() => testScopeIds(snapshot, { kind: "function", id: "missing-function" }), /找不到 Function/u);
});
