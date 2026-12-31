import { layoutFreePortGraphGpu, type AlgorithmGpuResult, type GpuLayoutProgress, type Options } from "../../../../Frontend/vendor/a04/src/Algorithms/graph/algorithmGpu/freePortLayoutGpu";
import { scoreFreePortCandidatesOnNode } from "../../../../Frontend/vendor/a04/src/Algorithms/graph/algorithmGpu/freePortLayoutNodeScorer";
import type { FreePortGraph } from "../../../../Frontend/vendor/a04/src/Algorithms/graph/freePortLayout";

export type NodeAlgorithmBResponse = AlgorithmGpuResult & { algorithm: "B" };

/** Execute the shared A04 Algorithm B in the Node.js backend without a native addon. */
export async function layoutFreePortGraphOnBackend(
  graph: FreePortGraph,
  onProgress?: (progress: GpuLayoutProgress) => void,
  onIncumbent?: Options["onIncumbent"],
): Promise<NodeAlgorithmBResponse> {
  const result = await layoutFreePortGraphGpu(graph, {
    spacing: 18,
    seed: 90_210,
    population: 512,
    generations: 6,
    finalists: 4,
    // The CPU exact-router can spend over a minute on one topology permutation
    // for high-fan-out Environment graphs. Let the candidate scorer explore
    // placements first; the later local search still performs exact refinement.
    maxTopologyPlacements: 0,
    maxRuntimeMs: 600_000,
    candidateScorer: scoreFreePortCandidatesOnNode,
    onProgress,
    onIncumbent,
  });
  return { ...result, algorithm: "B" };
}
