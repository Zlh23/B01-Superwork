import { measureFreePortNodeSize, type FreePortGraph, type FreePortNode, type FreePortNodeEdge } from "@a04/algorithm";
import type { ProjectGraph } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import { DISTRIBUTION_PALETTE, sortByName } from "../../shared/displayModel";

export type EnvironmentGraphModel = {
  graph: FreePortGraph;
  nodeSelections: Map<string, { kind: "domain" | "environment"; id: string; name?: string }>;
};

const fallbackColor = "#8290a0";
const externalColor = "#a95ab8";

function peerColor(graph: ProjectGraph, environmentId: string, external: boolean) {
  if (external) return externalColor;
  const index = sortByName(graph.environments).findIndex(item => item.id === environmentId);
  return index < 0 ? fallbackColor : DISTRIBUTION_PALETTE[index % DISTRIBUTION_PALETTE.length];
}

export function environmentGroupLabelColor(graph: ProjectGraph, environmentId: string) {
  return peerColor(graph, environmentId, false);
}

/** Environment overview: collapse all Function calls to Domain/Environment NodeEdges. */
export function environmentFreePortGraph(graph: ProjectGraph, environmentId: string): EnvironmentGraphModel {
  const environment = graph.environments.find(item => item.id === environmentId);
  if (!environment) return { graph: { nodes: [], edges: [] }, nodeSelections: new Map() };

  const localDomains = sortByName(graph.domains.filter(domain => domain.environmentId === environmentId));
  const localIds = new Set(localDomains.map(domain => domain.id));
  const nodes = new Map<string, FreePortNode>();
  const nodeSelections = new Map<string, EnvironmentGraphModel["nodeSelections"] extends Map<string, infer T> ? T : never>();
  const relations = new Map<string, FreePortNodeEdge>();

  const addNode = (id: string, label: string, color: string, containerGroupId?: string) => {
    if (!nodes.has(id)) {
      const size = measureFreePortNodeSize(label, []);
      nodes.set(id, { id, label, color, width: size.width, height: size.height, groups: [], ...(containerGroupId ? { containerGroupId } : {}) });
    }
    return id;
  };
  for (const domain of localDomains) {
    const id = addNode(`domain:${domain.id}`, domain.name, domain.accent || fallbackColor, environmentId);
    nodeSelections.set(id, { kind: "domain", id: domain.id });
  }
  const endpointForDomain = (domainId: string) => {
    const domain = graph.domains.find(item => item.id === domainId);
    if (!domain) return undefined;
    if (localIds.has(domain.id)) return `domain:${domain.id}`;
    const peer = graph.environments.find(item => item.id === domain.environmentId);
    if (!peer) return undefined;
    const id = addNode(`peer-environment:${peer.id}`, peer.name, peerColor(graph, peer.id, false));
    nodeSelections.set(id, { kind: "environment", id: peer.id, name: peer.name });
    return id;
  };
  const endpointForExternal = (externalId: string) => {
    const peer = graph.externalEnvironments.find(item => item.id === externalId);
    return addNode(`peer-external-environment:${externalId}`, peer?.name || externalId, peerColor(graph, externalId, true));
  };
  const addRelation = (sourceNodeId: string | undefined, targetNodeId: string | undefined, id: string, bidirectional = false) => {
    if (!sourceNodeId || !targetNodeId || sourceNodeId === targetNodeId) return;
    const sourceIsLocal = sourceNodeId.startsWith("domain:");
    const targetIsLocal = targetNodeId.startsWith("domain:");
    if (!sourceIsLocal && !targetIsLocal) return;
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
    if (fromId === toId) continue;
    addRelation(endpointForDomain(fromId), endpointForDomain(toId), `callback:${relation.id}`, true);
  }

  return {
    graph: { nodes: [...nodes.values()], edges: [...relations.values()], containerGroups: [{ id: environmentId, label: environment.name }] },
    nodeSelections,
  };
}
