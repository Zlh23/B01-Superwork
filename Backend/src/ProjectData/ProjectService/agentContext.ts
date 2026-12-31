import type { SuperworkProjectData } from "../ProjectStorage/localWorkspaceContract";
import { loadSuperworkProject } from "../ProjectStorage/localWorkspaceData";
import type { CurrentVersionDocumentReference, RoadmapDocument } from "../VersionManagement/roadmapContract";
import { readProjectRoadmap, RoadmapError } from "../VersionManagement/roadmapService";
import { selectTaskTests } from "../ProjectStorage/testCatalogSelection";

type Reference = CurrentVersionDocumentReference
  | { kind: "function"; externalEnvironmentId: string; id: string }
  | { kind: "function" | "feature"; domainId: string; componentId?: string; id: string };

function resolveDocument(snapshot: SuperworkProjectData, ref: Reference) {
  if ("externalEnvironmentId" in ref) return snapshot.project.projectGraph.externalEnvironments
    .find(e => e.id === ref.externalEnvironmentId)?.functions.find(i => i.id === ref.id);
  if (ref.kind === "environment") return snapshot.environments.find(e => e.id === ref.id);
  const domainId = ref.kind === "domain" ? ref.id : ref.domainId;
  const domain = snapshot.environments.flatMap(e => e.domains).find(d => d.id === domainId);
  if (!domain || ref.kind === "domain") return domain;
  const componentId = "componentId" in ref ? ref.componentId : undefined;
  if (ref.kind === "component") return domain.components.find(item => item.id === ref.id);
  if (ref.kind === "function") return domain.components.find(item => item.id === componentId)?.functions.find(item => item.id === ref.id);
  const items = ref.kind === "feature" ? domain.features : ref.kind === "data" ? domain.data : domain.components.flatMap(component => component.functions);
  return items.find(i => i.id === ref.id);
}

function preview(value: string, size = 600) {
  return { text: value.slice(0, size), truncated: value.length > size };
}

export async function readTaskContext(projectKey: string, taskId: string, include: readonly ("documents" | "tests" | "evidence")[] = [], evidenceOffset = 0, evidenceLimit = 3) {
  const { document } = await readProjectRoadmap(projectKey, { localOnly: true });
  const plan = document.launchPlans.current;
  const record = plan.tasks.find(t => t.id === taskId);
  if (!record) throw new RoadmapError(`找不到当前任务: ${taskId}`, "NOT_FOUND");
  const { acceptanceEvidence, ...task } = record;
  const base = {
    projectKey, task,
    milestones: document.roadmap.milestones.filter(m => task.milestoneIds.includes(m.id)).map(({ id, title, status }) => ({ id, title, status })),
    evidenceCount: acceptanceEvidence.length,
  };
  const snapshot = include.includes("documents") || include.includes("tests")
    ? await loadSuperworkProject({ projectName: projectKey, includeSourceLineCounts: false })
    : undefined;
  const documents = snapshot && include.includes("documents") ? task.relatedDocuments.map(target => {
    const item = resolveDocument(snapshot, target);
    if (!item) return { target, missing: true };
    const description = "sections" in item ? item.sections.map(s => s.title + "\n" + s.contentMarkdown).join("\n")
      : "intro" in item ? item.intro ?? "" : "introduction" in item ? item.introduction : "descriptionMarkdown" in item ? item.descriptionMarkdown : "";
    return { target, title: "title" in item ? item.title : item.name, ...preview(description) };
  }) : undefined;
  const tests = snapshot && include.includes("tests") ? selectTaskTests(snapshot, record) : undefined;
  return {
    ...base,
    ...(documents && { documents }),
    ...(tests && {
      selectedTests: tests.map(({ id, title, owner, judge }) => ({ id, title, owner, judge })),
      testStatusHint: "这里只解析测试项归属；当前通过状态与源码有效性请使用 query_test_results 按测试 ID 查询。",
    }),
    ...(include.includes("evidence") && { historicalEvidence: { total: acceptanceEvidence.length, offset: evidenceOffset,
      nextOffset: evidenceOffset + evidenceLimit < acceptanceEvidence.length ? evidenceOffset + evidenceLimit : null,
      items: [...acceptanceEvidence].reverse().slice(evidenceOffset, evidenceOffset + evidenceLimit) } }),
  };
}

export function recordedRelations(snapshot: SuperworkProjectData, document: RoadmapDocument, target: Reference, depth: number) {
  if (!resolveDocument(snapshot, target)) throw new RoadmapError("找不到指定文档", "NOT_FOUND");
  const graph = snapshot.project.projectGraph;
  const domainByComponent = new Map(snapshot.environments.flatMap(environment => (environment.domains ?? []).flatMap(domain => (domain.components ?? []).map(component => [component.id, domain.id] as const))));
  const isComponentTarget = target.kind === "component" || target.kind === "function";
  const functionOwner = target.kind === "function"
    ? graph.functions?.find(fn => fn.functionId === target.id)?.providerComponentId
    : target.kind === "component" ? target.id : undefined;
  const owner = "externalEnvironmentId" in target ? "external:" + target.externalEnvironmentId
    : isComponentTarget ? `component:${functionOwner ?? ("componentId" in target ? target.componentId : target.id)}`
      : "domain:" + ("domainId" in target ? target.domainId : target.id);
  const functionBindings = (graph.functionCalls ?? []).map(call => ({
    from: call.callerComponentId ? (isComponentTarget ? `component:${call.callerComponentId}` : `domain:${domainByComponent.get(call.callerComponentId)}`) : `external:${call.callerExternalEnvironmentId}`,
    to: call.providerComponentId ? (isComponentTarget ? `component:${call.providerComponentId}` : `domain:${domainByComponent.get(call.providerComponentId)}`) : `external:${call.providerExternalEnvironmentId}`,
    functionId: call.functionId, bidirectional: !!call.bidirectional, source: "projectGraph.functionCalls",
  }));
  const bindings = functionBindings;
  const tasks = document.launchPlans.current.tasks.filter(t => t.relatedDocuments.some(r =>
    r.kind === target.kind && r.id === target.id && ("domainId" in r ? "domain:" + r.domainId === owner : true)
  )).map(t => ({ taskId: t.id, source: "relatedDocuments" }));
  const seen = new Set<string>();
  const visited = new Set([owner]);
  const edges = [];
  let frontier = new Set([owner]);
  for (let hop = 1; hop <= depth && frontier.size; hop++) {
    const next = new Set<string>();
    for (const edge of bindings) {
      if (hop === 1 && target.kind === "function" && (!("functionId" in edge) || edge.functionId !== target.id)) continue;
      if (hop === 1 && target.kind === "component" && "functionId" in edge
        && edge.from !== owner && edge.to !== owner) continue;
      if (!frontier.has(edge.from) && !frontier.has(edge.to)) continue;
      if (!isComponentTarget && "functionId" in edge && edge.from === edge.to) continue;
      const key = JSON.stringify(edge);
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ ...edge, hop });
      for (const id of [edge.from, edge.to]) if (!visited.has(id)) { visited.add(id); next.add(id); }
    }
    frontier = next;
  }
  return { target, owner, tasks, depth, edges, scope: target.kind === "feature" ? "所属 Domain 的绑定，不代表 Feature 直接调用" : "Component Function 调用方指向提供方",
    ...(!edges.length ? { notice: "未找到已登记的接口绑定，不能据此断言没有影响。" } : {}) };
}
