import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const { projectGraph } = JSON.parse(await readFile("../.Superwork/project.json", "utf8"));
const expected = {
  "a04-algorithm": {
    "free-port-graph-canvas": ["project-explorer"],
    "free-port-layout-engine": ["project-data"],
    "free-port-node-sizing": ["project-data", "project-explorer"],
  },
  "a02-filekit-node": {
    "filekit-api": ["project-data"],
  },
  "a03-workspace-ui": {
    "workspace-ui-api": ["project-explorer", "project-test-view", "workspace-layout"],
  },
};
const bindings = {};
const extra = [];
for (const [owner, records] of Object.entries(expected)) {
  const external = projectGraph.externalEnvironments.filter(env => env.id === owner);
  assert.equal(external.length, 1, owner);
  assert.ok(!projectGraph.environments.some(env => env.id === owner));
  const actual = {};
  for (const item of external[0].functions) {
    assert.ok(!bindings[item.id] && item.operations.length);
    const binding = projectGraph.functions.find(fn => fn.functionId === item.id && fn.providerExternalEnvironmentId === owner);
    assert.ok(binding, `${item.id} has a provider Function relation`);
    bindings[item.id] = actual[item.id] = binding.callers.map(caller => caller.componentId
      ? projectGraph.components.find(component => component.id === caller.componentId)?.domainId
      : caller.externalEnvironmentId).filter(Boolean).sort();
    if (!(item.id in records)) extra.push(owner + "/" + item.id);
  }
  for (const [id, callers] of Object.entries(records)) assert.deepEqual(actual[id], callers, id);
}
for (const id of new Set(Object.values(bindings).flat())) {
  const domain = JSON.parse(await readFile("../.Superwork/domains/" + id + ".json", "utf8"));
  assert.ok(!("moduleId" in domain || "moduleIds" in domain || "overlayTags" in domain));
  assert.ok(!domain.components.flatMap(component => component.functions).some(item => item.id in bindings));
}
console.log(JSON.stringify({
  state: extra.length ? "review" : "passed",
  reason: extra.length ? "请核对新增 Function 的调用方 " + extra.join(", ") : "A04、A02 和 A03 的外部 Function 与调用方符合定义",
  evidence: JSON.stringify(bindings),
}));
