"use client";

import { useMemo } from "react";
import type { ProjectGraph } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import { componentEndpoint, componentFreePortGraph } from "../graphAdapters/componentFreePortGraph";
import { PersistentFreePortGraphCanvas } from "./PersistentFreePortGraphCanvas";


export function ComponentGraphCanvas(props: Parameters<typeof FullGraph>[0]) {
  return <FullGraph {...props} />;
}
function FullGraph({ projectKey, graph, domainId, onSelectBoundary, onSelectComponent, onSelectFunction }: {
  projectKey: string;
  graph: ProjectGraph;
  domainId: string;
  onSelectBoundary: (environmentId: string, domainId?: string) => void;
  onSelectComponent?: (id: string) => void;
  onSelectFunction?: (id: string) => void;
}) {
  const model = useMemo(() => componentFreePortGraph(graph, domainId), [graph, domainId]);
  const functionByPort = useMemo<Map<string, string>>(() => new Map((graph.functions || []).map(fn => {
    const ownerId = fn.providerComponentId ? componentEndpoint(graph, domainId, fn.providerComponentId)?.id ?? "" : `external:${fn.providerExternalEnvironmentId || ""}`;
    return [`out:${encodeURIComponent(ownerId)}:${encodeURIComponent(fn.functionId)}`, fn.functionId] as const;
  })), [graph, domainId]);
  return <div className="project-graph__canvas project-graph__canvas--environment-engine">
    <PersistentFreePortGraphCanvas projectKey={projectKey} scope={`domain:${domainId}`} graph={model} ariaLabel="Domain 内的 Component 关系图" onSelect={selection => {
      if (selection.kind === "node" && selection.id.startsWith("component:")) onSelectComponent?.(selection.id.slice("component:".length));
      if (selection.kind === "node" && selection.id.startsWith("environment:")) onSelectBoundary(selection.id.slice(12));
      if (selection.kind === "node" && selection.id.startsWith("domain:")) {
        const target = graph.domains.find(d => d.id === selection.id.slice(7));
        if (target) onSelectBoundary(target.environmentId, target.id);
      }
      if (selection.kind === "port") {
        const functionId = functionByPort.get(selection.id);
        if (functionId) onSelectFunction?.(functionId);
      }
    }}/>
  </div>;
}
