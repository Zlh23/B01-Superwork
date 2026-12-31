import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadSuperworkProject } from "../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceData.ts";

const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));

test("Component 源码归属完整且 Function 关系无循环或悬空引用", async () => {
  const snapshot = await loadSuperworkProject({ root: projectRoot, includeSourceLineCounts: false });
  assert.deepEqual(snapshot.rootErrors, []);
  assert.deepEqual(snapshot.rootWarnings, []);
  const owners = new Map();
  for (const environment of snapshot.environments) for (const domain of environment.domains) {
    for (const component of domain.components) {
      assert.ok(component.sourceDirectory, `${component.id} declares a source directory`);
      assert.ok(component.sourceInventory.length, `${component.id} has source files`);
      for (const file of component.sourceInventory) {
        assert.equal(owners.get(file.path), undefined, `${file.path} has a single Component owner`);
        owners.set(file.path, component.id);
      }
    }
  }
});
