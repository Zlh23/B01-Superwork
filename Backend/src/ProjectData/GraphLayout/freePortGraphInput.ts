import {
  measureFreePortNodeSize,
  type FreePortGraph,
  type FreePortNode,
  type FreePortNodeEdge,
  type FreePortPortEdge,
} from "../../../../Frontend/vendor/a04/src/Algorithms/graph/freePortLayout.ts";
import type { ProjectGraph, ProjectGraphFunction } from "../ProjectStorage/localWorkspaceContract";

const fallbackColor = "#8290a0";
const externalColor = "#a95ab8";
const palette = Array.from({ length: 12 }, (_, index) => `var(--color-distribution-${index + 1})`);
const idPart = (value: string) => encodeURIComponent(value);
const nameCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const sortByName = <T extends { name: string }>(items: T[]) => [...items].sort((left, right) => nameCollator.compare(left.name, right.name));

function peerColor(graph: ProjectGraph, environmentId: string, external: boolean): string {
  if (external) return externalColor;
  const index = sortByName(graph.environments).findIndex(item => item.id === environmentId);
  return index < 0 ? fallbackColor : palette[index % palette.length];
}

/** Build exactly the FreePort Environment input that ProjectExplorer renders. */
export function environmentFreePortGraph(graph: ProjectGraph, environmentId: string): FreePortGraph {
  const environment = graph.environments.find(item => item.id === environmentId);
  if (!environment) return { nodes: [], edges: [] };
  const localDomains = sortByName(graph.domains.filter(domain => domain.environmentId === environmentId));
  const localIds = new Set(localDomains.map(domain => domain.id));
  const nodes = new Map<string, FreePortNode>();
  const relations = new Map<string, FreePortNodeEdge>();
  const addNode = (id: string, label: string, color: string, containerGroupId?: string) => {
    if (!nodes.has(id)) {
      const size = measureFreePortNodeSize(label, []);
      nodes.set(id, { id, label, color, width: size.width, height: size.height, groups: [], ...(containerGroupId ? { containerGroupId } : {}) });
    }
    return id;
  };
  for (const domain of localDomains) addNode(`domain:${domain.id}`, domain.name, domain.accent || fallbackColor, environmentId);
  const endpointForDomain = (domainId: string) => {
    const domain = graph.domains.find(item => item.id === domainId);
    if (!domain) return undefined;
    if (localIds.has(domain.id)) return `domain:${domain.id}`;
    const peer = graph.environments.find(item => item.id === domain.environmentId);
    return peer ? addNode(`peer-environment:${peer.id}`, peer.name, peerColor(graph, peer.id, false)) : undefined;
  };
  const endpointForExternal = (externalId: string) => {
    const peer = graph.externalEnvironments.find(item => item.id === externalId);
    return addNode(`peer-external-environment:${externalId}`, peer?.name || externalId, peerColor(graph, externalId, true));
  };
  const addRelation = (sourceNodeId: string | undefined, targetNodeId: string | undefined, id: string, bidirectional = false) => {
    if (!sourceNodeId || !targetNodeId || sourceNodeId === targetNodeId) return;
    if (!sourceNodeId.startsWith("domain:") && !targetNodeId.startsWith("domain:")) return;
    const key = [sourceNodeId, targetNodeId].sort().join("\u0000");
    const current = relations.get(key);
    if (!current) {
      relations.set(key, { id, sourceNodeId, targetNodeId, ...(bidirectional ? { bidirectional: true } : {}) });
      return;
    }
    if (current.sourceNodeId !== sourceNodeId || current.targetNodeId !== targetNodeId || bidirectional) {
      relations.set(key, { ...current, bidirectional: true });
    }
  };
  const components = new Map((graph.components || []).map(component => [component.id, component]));
  for (const call of graph.functionCalls || []) {
    const callerComponent = call.callerComponentId ? components.get(call.callerComponentId) : undefined;
    const providerComponent = call.providerComponentId ? components.get(call.providerComponentId) : undefined;
    const callerDomainId = callerComponent?.domainId;
    const providerDomainId = providerComponent?.domainId;
    const caller = callerDomainId ? endpointForDomain(callerDomainId) : call.callerExternalEnvironmentId ? endpointForExternal(call.callerExternalEnvironmentId) : undefined;
    const provider = providerDomainId ? endpointForDomain(providerDomainId) : call.providerExternalEnvironmentId ? endpointForExternal(call.providerExternalEnvironmentId) : undefined;
    if (callerDomainId && providerDomainId && callerDomainId === providerDomainId) continue;
    addRelation(provider, caller, `function-call:${call.id}`, Boolean(call.bidirectional));
  }
  for (const relation of graph.callbackRelations || []) {
    const [fromId, toId] = relation.domainIds;
    if (fromId !== toId) addRelation(endpointForDomain(fromId), endpointForDomain(toId), `callback:${relation.id}`, true);
  }
  return { nodes: [...nodes.values()], edges: [...relations.values()], containerGroups: [{ id: environmentId, label: environment.name }] };
}

/** A focused Component relationship view derived from the project's canonical Component/Function graph. */
function mergeFanout(edgesBySource: Map<string, FreePortPortEdge[]>) {
  return [...edgesBySource.values()].flatMap(sourceEdges => {
    const uniqueTargets = [...new Map(sourceEdges.map(edge => [edge.targetPortId!, edge])).values()];
    if (uniqueTargets.length <= 1) return uniqueTargets;
    const first = uniqueTargets[0];
    return [{ id: `fanout:${first.id}`, ...(first.label ? { label: first.label } : {}), ...(first.bidirectional ? { bidirectional: true } : {}), sourcePortId: first.sourcePortId, targetPortIds: uniqueTargets.map(edge => edge.targetPortId!) }];
  });
}

export function componentColor(project: ProjectGraph, id: string) {
  const index = (project.components ?? []).findIndex(item => item.id === id);
  return index < 0 ? fallbackColor : palette[index % palette.length];
}

export function componentEndpoint(project: ProjectGraph, domainId: string, id: string) {
  const component = project.components?.find(item => item.id === id);
  const owner = project.domains.find(item => item.id === component?.domainId);
  const current = project.domains.find(item => item.id === domainId);
  if (!component || !owner || !current) return;
  if (owner.id === domainId) return { id: "component:" + id, label: component.title, color: componentColor(project, id) };
  if (owner.environmentId === current.environmentId) return { id: "domain:" + owner.id, label: owner.name, color: owner.accent || fallbackColor };
  const env = project.environments.find(item => item.id === owner.environmentId);
  if (env) return { id: "environment:" + env.id, label: env.name, color: peerColor(project, env.id, false) };
}

export function componentFreePortGraph(project: ProjectGraph, domainId: string): FreePortGraph {
  const components = project.components || [];
  const functions = project.functions || [];
  const calls = project.functionCalls || [];

  const local = new Set(components.filter(item => item.domainId === domainId).map(item => item.id));
  const includes = (id?: string) => !!id && local.has(id);
  type Draft = { id: string; label: string; color: string; outputs: Array<{ id: string; label: string }>; inputs: string[] };
  const drafts = new Map<string, Draft>();
  const edgesBySource = new Map<string, FreePortPortEdge[]>();
  const usedInputs = new Set<string>();
  const addComponent = (id: string) => {
    const endpoint = componentEndpoint(project, domainId, id);
    if (!endpoint) return;
    if (!drafts.has(endpoint.id)) drafts.set(endpoint.id, { ...endpoint, outputs: [], inputs: [] });
    return drafts.get(endpoint.id)!;
  };
  const addExternal = (id: string) => {
    const external = project.externalEnvironments.find(item => item.id === id);
    const nodeId = `external:${id}`;
    if (!drafts.has(nodeId)) drafts.set(nodeId, { id: nodeId, label: external?.name || id, color: externalColor, outputs: [], inputs: [] });
    return drafts.get(nodeId)!;
  };
  const output = (node: Draft, fn: ProjectGraphFunction) => {
    const id = `out:${idPart(node.id)}:${idPart(fn.functionId)}`;
    if (!node.outputs.some(item => item.id === id)) node.outputs.push({ id, label: fn.title });
    return id;
  };
  const input = (node: Draft, key: string) => {
    const id = `in:${idPart(node.id)}:${idPart(key)}`;
    if (!usedInputs.has(id)) { usedInputs.add(id); node.inputs.push(id); }
    return id;
  };
  for (const id of local) addComponent(id);
  for (const fn of functions) if (fn.providerComponentId && local.has(fn.providerComponentId)) {
    const owner = addComponent(fn.providerComponentId);
    if (owner) output(owner, fn);
  }
  for (const call of calls) {
    const isNearby = includes(call.callerComponentId) || includes(call.providerComponentId);
    if (!isNearby) continue;
    const fn = functions.find(item => item.functionId === call.functionId);
    if (!fn) continue;
    const provider = call.providerComponentId ? addComponent(call.providerComponentId) : call.providerExternalEnvironmentId ? addExternal(call.providerExternalEnvironmentId) : undefined;
    const caller = call.callerComponentId ? addComponent(call.callerComponentId) : call.callerExternalEnvironmentId ? addExternal(call.callerExternalEnvironmentId) : undefined;
    if (!provider || !caller) continue;
    const sourcePortId = output(provider, fn);
    const edges = edgesBySource.get(sourcePortId) ?? [];
    edgesBySource.set(sourcePortId, edges);
    edges.push({ id: call.id, label: fn.title, sourcePortId, targetPortId: input(caller, sourcePortId), ...(call.bidirectional ? { bidirectional: true } : {}) });
  }
  const nodes: FreePortNode[] = [...drafts.values()].map(draft => {
    const size = measureFreePortNodeSize(draft.label, draft.outputs.map(item => item.label), draft.inputs.length);
    const groups = [];
    if (draft.outputs.length) groups.push({ id: `outputs:${idPart(draft.id)}`, portIds: draft.outputs.map(item => item.id), portLabels: Object.fromEntries(draft.outputs.map(item => [item.id, item.label])), order: "variable" as const, direction: "output" as const });
    if (draft.inputs.length) groups.push({ id: `inputs:${idPart(draft.id)}`, portIds: draft.inputs, order: "variable" as const, direction: "input" as const });
    return { id: draft.id, label: draft.label, color: draft.color, width: size.width, height: size.height, groups, ...(draft.id.startsWith("component:") && local.has(draft.id.slice(10)) ? {containerGroupId: domainId} : {}) };
  });
  return { nodes, edges: mergeFanout(edgesBySource), containerGroups: [{ id: domainId, label: project.domains.find(d => d.id === domainId)?.name ?? domainId }] };
}

/** Derive the Project overview from all Environment FreePort relations. */
export function projectFreePortGraph(project: ProjectGraph): FreePortGraph {
  const environmentColors = new Map(sortByName(project.environments).map((environment, index) => [environment.id, palette[index % palette.length]]));
  const environmentNames = new Map(project.environments.map(environment => [environment.id, environment.name]));
  const externalNames = new Map(project.externalEnvironments.map(environment => [
    environment.id,
    environment.provider
      ? `${environment.name} (${environment.provider.projectKey}/${environment.provider.environmentId})`
      : environment.name,
  ]));
  const endpoints = new Map<string, { id: string; label: string; color: string }>();
  const relations = new Map<string, FreePortNodeEdge>();
  const addEnvironment = (id: string, label: string, external: boolean) => {
    const nodeId = `${external ? "external-environment" : "environment"}:${id}`;
    if (!endpoints.has(nodeId)) endpoints.set(nodeId, { id: nodeId, label, color: external ? externalColor : environmentColors.get(id) || fallbackColor });
    return nodeId;
  };
  const ownerEnvironment = (nodeId: string, localEnvironmentId: string): string | undefined => {
    if (nodeId.startsWith("domain:")) return `environment:${localEnvironmentId}`;
    if (nodeId.startsWith("peer-environment:")) {
      const id = nodeId.slice("peer-environment:".length);
      return environmentNames.has(id) ? `environment:${id}` : undefined;
    }
    if (nodeId.startsWith("peer-external-environment:")) {
      const id = nodeId.slice("peer-external-environment:".length);
      return externalNames.has(id) ? `external-environment:${id}` : undefined;
    }
    return undefined;
  };
  for (const environment of sortByName(project.environments)) {
    const graph = environmentFreePortGraph(project, environment.id);
    const group = graph.containerGroups?.find(item => item.id === environment.id);
    if (group) addEnvironment(group.id, group.label || environment.name, false);
    const ownerByNode = new Map<string, string>();
    for (const node of graph.nodes) {
      const endpointId = ownerEnvironment(node.id, environment.id);
      if (!endpointId) continue;
      const external = endpointId.startsWith("external-environment:");
      const ownerId = endpointId.slice(endpointId.indexOf(":") + 1);
      addEnvironment(ownerId, external ? externalNames.get(ownerId) || ownerId : environmentNames.get(ownerId) || ownerId, external);
      ownerByNode.set(node.id, endpointId);
    }
    for (const edge of graph.edges) {
      if (!("sourceNodeId" in edge)) continue;
      const sourceId = ownerByNode.get(edge.sourceNodeId);
      if (!sourceId) continue;
      for (const targetNodeId of edge.targetNodeIds ?? (edge.targetNodeId ? [edge.targetNodeId] : [])) {
        const targetId = ownerByNode.get(targetNodeId);
        if (!targetId || sourceId === targetId) continue;
        const key = `${sourceId}\u0000${targetId}`;
        if (!relations.has(key)) relations.set(key, { id: `project-relation:${encodeURIComponent(sourceId)}:${encodeURIComponent(targetId)}`, sourceNodeId: sourceId, targetNodeId: targetId });
        if (edge.bidirectional) {
          const reverseKey = `${targetId}\u0000${sourceId}`;
          if (!relations.has(reverseKey)) relations.set(reverseKey, { id: `project-relation:${encodeURIComponent(targetId)}:${encodeURIComponent(sourceId)}`, sourceNodeId: targetId, targetNodeId: sourceId });
        }
      }
    }
  }
  const nodes: FreePortNode[] = [...endpoints.values()].map(endpoint => {
    const size = measureFreePortNodeSize(endpoint.label, []);
    return { ...endpoint, width: size.width, height: size.height, groups: [] };
  });
  return { nodes, edges: [...relations.values()], containerGroups: [] };
}
