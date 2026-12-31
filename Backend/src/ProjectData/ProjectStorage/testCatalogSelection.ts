import type { SuperworkProjectData, TestCatalogEntry } from "./localWorkspaceContract";

export type TestTargetScope =
  | { kind: "project" }
  | { kind: "environment" | "domain" | "component" | "function"; id: string };

export function testCatalogEntries(snapshot: SuperworkProjectData): TestCatalogEntry[] {
  if (snapshot.testCatalogError) throw new Error(snapshot.testCatalogError);
  return snapshot.testCatalog ? Object.values(snapshot.testCatalog).flat() : [];
}

export function selectTaskTests(
  snapshot: SuperworkProjectData,
  task: { testTargets: Array<{ kind: "domain" | "component" | "function" | "environment" | "interface"; id: string } | { kind: "project" }> },
  strict = false,
): TestCatalogEntry[] {
  const validDomains = new Set(snapshot.environments.flatMap(environment => environment.domains.map(domain => domain.id)));
  const components = snapshot.environments.flatMap(environment => environment.domains.flatMap(domain => domain.components));
  const validComponents = new Set(components.map(component => component.id));
  const validFunctions = new Set([
    ...components.flatMap(component => component.functions.map(item => item.id)),
    ...snapshot.project.projectGraph.externalEnvironments.flatMap(environment => environment.functions.map(item => item.id)),
  ]);
  if (strict) for (const target of task.testTargets) {
    if (target.kind === "domain" && !validDomains.has(target.id)) throw new Error("任务复测范围必须是有效的 Domain");
    if (target.kind === "component" && !validComponents.has(target.id)) throw new Error("任务复测范围必须是有效的 Component");
    if ((target.kind === "function" || target.kind === "interface") && !validFunctions.has(target.id)) throw new Error("任务复测范围必须是有效的 Function");
    if (target.kind !== "domain" && target.kind !== "component" && target.kind !== "function" && target.kind !== "interface") throw new Error("任务复测范围必须是有效的 Domain、Component 或 Function");
  }
  const functionIds = new Set(task.testTargets.flatMap(target => (target.kind === "function" || target.kind === "interface") && validFunctions.has(target.id) ? [target.id] : []));
  const domainIds = new Set(task.testTargets.flatMap(target => target.kind === "domain" && validDomains.has(target.id) ? [target.id] : []));
  const componentIds = new Set(task.testTargets.flatMap(target => target.kind === "component" && validComponents.has(target.id) ? [target.id] : []));
  const componentFeatureIds = new Set(components
    .filter(component => componentIds.has(component.id))
    .flatMap(component => component.features.map(feature => feature.id)));
  for (const component of components) {
    if (componentIds.has(component.id)) for (const item of component.functions) functionIds.add(item.id);
  }
  return testCatalogEntries(snapshot).filter(entry => {
    if (!entry.owner) return false;
    const owner = entry.owner;
    if ("externalEnvironmentId" in owner) {
      if (functionIds.has(owner.id)) return true;
      const external = snapshot.project.projectGraph.externalEnvironments.find(item => item.id === owner.externalEnvironmentId);
      const contract = external?.functions.find(item => item.id === owner.id);
      return Boolean(contract?.callers.some(caller => domainIds.has(caller.domainId)));
    }
    return domainIds.has(owner.domainId)
      || (owner.kind === "component" && componentIds.has(owner.id))
      || (owner.kind === "feature" && componentFeatureIds.has(owner.id))
      || (owner.kind === "function" && functionIds.has(owner.id));
  });
}

export function testScopeIds(snapshot: SuperworkProjectData, target: TestTargetScope): string[] | undefined {
  if (target.kind === "project") return undefined;
  if (target.kind === "environment") {
    const environment = snapshot.environments.find(item => item.id === target.id);
    if (!environment) throw new Error(`找不到 Environment：${target.id}`);
    return [environment.id, ...environment.domains.flatMap(domain => [domain.id, ...domain.components.flatMap(component => component.functions.map(item => item.id))])];
  }
  if (target.kind === "domain") {
    const domain = snapshot.environments.flatMap(item => item.domains).find(item => item.id === target.id);
    if (!domain) throw new Error(`找不到 Domain：${target.id}`);
    return [domain.id, ...domain.components.flatMap(component => component.functions.map(item => item.id))];
  }
  if (target.kind === "component") {
    const component = snapshot.environments.flatMap(environment => environment.domains.flatMap(domain => domain.components)).find(item => item.id === target.id);
    if (!component) throw new Error(`找不到 Component：${target.id}`);
    return [component.id, ...component.functions.map(item => item.id)];
  }
  if (target.kind === "function") {
    const found = snapshot.environments.some(environment => environment.domains.some(domain => domain.components.some(component => component.functions.some(item => item.id === target.id))));
    if (!found) throw new Error(`找不到 Function：${target.id}`);
    return [target.id];
  }
  const found = snapshot.environments.some(environment => environment.domains.some(domain => domain.components.some(component => component.functions.some(item => item.id === target.id))))
    || snapshot.project.projectGraph.externalEnvironments.some(environment => environment.functions.some(item => item.id === target.id));
  if (!found) throw new Error(`找不到 Function：${target.id}`);
  return [target.id];
}
