import { measureFreePortNodeSize, type FreePortGraph, type FreePortNode, type FreePortPortEdge } from "@a04/algorithm";
import type { ProjectGraph, ProjectGraphFunction } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import { DISTRIBUTION_PALETTE, sortByName } from "../../shared/displayModel";

const fallbackColor = "#8290a0";
const externalColor = "#a95ab8";
const idPart = (value: string) => encodeURIComponent(value);

function peerColor(graph: ProjectGraph, environmentId: string, external: boolean): string {
  if (external) return externalColor;
  const index = sortByName(graph.environments).findIndex(item => item.id === environmentId);
  return index < 0 ? fallbackColor : DISTRIBUTION_PALETTE[index % DISTRIBUTION_PALETTE.length] || fallbackColor;
}

function mergeFanout(edgesBySource: Map<string, FreePortPortEdge[]>) {
  return [...edgesBySource.values()].flatMap(sourceEdges => {
    const uniqueTargets = [...new Map(sourceEdges.map(edge => [edge.targetPortId!, edge])).values()];
    if (uniqueTargets.length <= 1) return uniqueTargets;
    const first = uniqueTargets[0];
    return [{ id: `fanout:${first.id}`, ...(first.label ? { label: first.label } : {}), ...(first.bidirectional ? { bidirectional: true } : {}), sourcePortId: first.sourcePortId, targetPortIds: uniqueTargets.map(edge => edge.targetPortId!) }];
  });
}

export function componentColor(project: ProjectGraph, id: string): string {
  const index = (project.components ?? []).findIndex(item => item.id === id);
  return index < 0 ? fallbackColor : DISTRIBUTION_PALETTE[index % DISTRIBUTION_PALETTE.length] || fallbackColor;
}

export function componentEndpoint(project: ProjectGraph, domainId: string, id: string) {
  const component = project.components?.find(item => item.id === id);
  const owner = project.domains.find(item => item.id === component?.domainId);
  const current = project.domains.find(item => item.id === domainId);
  if (!component || !owner || !current) return undefined;
  if (owner.id === domainId) return { id: `component:${id}`, label: component.title, color: componentColor(project, id) };
  if (owner.environmentId === current.environmentId) return { id: `domain:${owner.id}`, label: owner.name, color: owner.accent || fallbackColor };
  const environment = project.environments.find(item => item.id === owner.environmentId);
  if (environment) return { id: `environment:${environment.id}`, label: environment.name, color: peerColor(project, environment.id, false) };
  return undefined;
}

/** Build the Domain Component graph from the canonical Component/Function project graph. */
export function componentFreePortGraph(project: ProjectGraph, domainId: string): FreePortGraph {
  const components = project.components || [];
  const functions = project.functions || [];
  const calls = project.functionCalls || [];
  const local = new Set(components.filter(item => item.domainId === domainId).map(item => item.id));
  const includes = (id?: string) => Boolean(id && local.has(id));
  type Draft = { id: string; label: string; color: string; outputs: Array<{ id: string; label: string }>; inputs: string[] };
  const drafts = new Map<string, Draft>();
  const edgesBySource = new Map<string, FreePortPortEdge[]>();
  const usedInputs = new Set<string>();
  const addComponent = (id: string) => {
    const endpoint = componentEndpoint(project, domainId, id);
    if (!endpoint) return undefined;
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
    if (!includes(call.callerComponentId) && !includes(call.providerComponentId)) continue;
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
    return { id: draft.id, label: draft.label, color: draft.color, width: size.width, height: size.height, groups, ...(draft.id.startsWith("component:") && local.has(draft.id.slice("component:".length)) ? { containerGroupId: domainId } : {}) };
  });
  return { nodes, edges: mergeFanout(edgesBySource), containerGroups: [{ id: domainId, label: project.domains.find(item => item.id === domainId)?.name ?? domainId }] };
}
