import assert from "node:assert/strict";
import test from "node:test";
import { testScopeIds } from "../../../Backend/src/ProjectData/ProjectStorage/testCatalogSelection.ts";

test("Component 测试范围包含该 Component 与其 Function", () => {
  const snapshot = {
    environments: [{ domains: [{ components: [
      { id: "relationship-graphs", functions: [{ id: "graph-view" }, { id: "layout-snapshot" }] },
      { id: "project-browser", functions: [{ id: "browser-view" }] },
    ] }] }],
    project: { projectGraph: { externalEnvironments: [] } },
  };
  assert.deepEqual(testScopeIds(snapshot, { kind: "component", id: "relationship-graphs" }), [
    "relationship-graphs", "graph-view", "layout-snapshot",
  ]);
});
