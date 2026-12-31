import { loadSuperworkProject } from "../ProjectStorage/localWorkspaceData";
import { selectTaskTests } from "../ProjectStorage/testCatalogSelection";
import { readProjectRoadmap } from "./roadmapService";

export type RoadmapTestScope = { kind: "task" | "milestone"; id: string };

export async function resolveRoadmapTestIds(projectKey: string, scope: RoadmapTestScope): Promise<string[]> {
  const { document } = await readProjectRoadmap(projectKey, { localOnly: true });
  const snapshot = await loadSuperworkProject({ projectName: projectKey, includeSourceLineCounts: false });
  if (scope.kind === "task") {
    const task = document.launchPlans.current.tasks.find(item => item.id === scope.id);
    if (!task) throw new Error("找不到当前任务");
    return selectTaskTests(snapshot, task, true).map(entry => entry.id);
  }
  if (!document.roadmap.milestones.some(item => item.id === scope.id)) throw new Error(`找不到里程碑：${scope.id}`);
  const tasks = document.launchPlans.current.tasks.filter(item => item.milestoneIds.includes(scope.id));
  return [...new Set(tasks.flatMap(task => selectTaskTests(snapshot, task).map(entry => entry.id)))];
}
