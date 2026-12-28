import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const { projectGraph } = JSON.parse(await readFile("../.Superwork/project.json", "utf8"));
const expected = {
  "a04-algorithm": {
    "free-port-graph-canvas": ["project-explorer"],
    "free-port-layout-engine": ["project-data"],
    "free-port-node-sizing": ["project-data", "project-explorer"],
  },
  "a02-filekit": {
    "filekit-batch": ["project-data"],
  },
  "a03-workspace-ui": {
    "select-menu": ["project-explorer"],
    "scroll-fade-viewport": ["workspace-layout"],
    "transparent-scrollbars": ["workspace-layout"],
    "workspace-ui": ["project-explorer", "project-test-view", "workspace-layout"],
  },
};
const bindings = {};
const extra = [];
for (const [owner, records] of Object.entries(expected)) {
  const external = projectGraph.externalEnvironments.filter(env => env.id === owner);
  assert.equal(external.length, 1, owner);
  assert.ok(!projectGraph.environments.some(env => env.id === owner));
  const actual = {};
  for (const item of external[0].interfaces) {
    assert.equal(item.scope, "external");
    assert.ok(!bindings[item.id] && item.operations.length);
    bindings[item.id] = actual[item.id] = item.callers.map(c => c.domainId).sort();
    if (!(item.id in records)) extra.push(owner + "/" + item.id);
  }
  for (const [id, callers] of Object.entries(records)) assert.deepEqual(actual[id], callers, id);
}
for (const id of new Set(Object.values(bindings).flat())) {
  const domain = JSON.parse(await readFile("../.Superwork/domains/" + id + ".json", "utf8"));
  assert.ok(!("moduleId" in domain || "moduleIds" in domain || "overlayTags" in domain));
  assert.ok(!domain.interfaces.some(item => item.id in bindings));
}
console.log(JSON.stringify({
  state: extra.length ? "review" : "passed",
  reason: extra.length ? "请核对新增接口的调用方 " + extra.join(", ") : "A04、A02 和 A03 的外部接口与调用方符合定义",
  evidence: JSON.stringify(bindings),
}));
