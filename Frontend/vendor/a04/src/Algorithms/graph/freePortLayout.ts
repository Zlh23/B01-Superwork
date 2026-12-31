/** FreePort graph contract and versioned cache identity for Algorithm B. */
export * from "./freePortCore/freePortGraph.ts";
export * from "./freePortCore/freePortTypes.ts";
export { countOrthogonalRouteCrossings } from "./freePortCore/routeGeometry.ts";
export type { PortPoint, PortRoute, PortRouteSection } from "./freePortCore/routeGeometry.ts";

import {
  DEFAULT_FREE_PORT_SPACING,
  freePortEdgeTargets,
  resolveFreePortGraph,
} from "./freePortCore/freePortGraph.ts";
import type { FreePortBounds, FreePortGraph, FreePortLayout, FreePortSide } from "./freePortCore/freePortTypes.ts";

export const FREE_PORT_LAYOUT_ALGORITHM = "a04-algorithm-b-gpu-v11" as const;
export type FreePortLayoutSnapshot = {
  key: string;
  result: import("./freePortCore/freePortTypes.ts").FreePortLayoutResult;
};

function stableLayoutJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableLayoutJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableLayoutJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Cache identity changes whenever Algorithm B's fixed search contract changes. */
export function freePortLayoutSnapshotKey(graph: FreePortGraph): string {
  const routedGraph = resolveFreePortGraph(graph);
  const spacing = DEFAULT_FREE_PORT_SPACING;
  // The fan-out routing fix changes only snapshots whose graph actually has
  // shared target branches. Keep unrelated single-target snapshots reusable.
  const algorithm = routedGraph.edges.some(edge => freePortEdgeTargets(edge).length > 1)
    ? FREE_PORT_LAYOUT_ALGORITHM
    : "a04-algorithm-b-gpu-v6";
  const source = stableLayoutJson({ algorithm, graph: routedGraph, spacing, seed: 90210, population: 512, generations: 6, finalists: 8 });
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return `${algorithm}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

/** Reject persisted or computed layouts that cannot safely render this graph. */
export function hasFreePortLayoutGeometry(
  graph: FreePortGraph,
  layout: Pick<FreePortLayout, "bounds" | "ports" | "portSides" | "graphBounds"> | undefined,
): boolean {
  if (!layout || !layout.bounds || !layout.ports || !layout.portSides || !layout.graphBounds) return false;
  const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
  const validBounds = (value: FreePortBounds | undefined) => Boolean(value
    && finite(value.x) && finite(value.y) && finite(value.width) && finite(value.height));
  if (!validBounds(layout.graphBounds)) return false;
  for (const node of graph.nodes) {
    if (!validBounds(layout.bounds[node.id])) return false;
    for (const group of node.groups) for (const portId of group.portIds) {
      const point = layout.ports[portId], side: FreePortSide | undefined = layout.portSides[portId];
      if (!point || !finite(point.x) || !finite(point.y)
        || side !== "north" && side !== "east" && side !== "south" && side !== "west") return false;
    }
  }
  return true;
}
