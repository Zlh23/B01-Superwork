import type { TestOwner } from "../../../../Backend/src/ProjectData/ProjectStorage/acceptanceContract";
import type { ProjectGraphExternalEnvironment, SuperworkDomain, SuperworkEnvironment } from "../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import type { TestCaseResult, TestCaseState } from "../../../../Backend/src/ProjectValidation/TestRunner/testRunContract";
import type { TestStatusBadgeValue, TestStatusIndicatorMaps } from "../../shared/testStatusIndicator";

export type TestTreeNode = {
  id: string;
  kind: "project" | "environment" | "domain" | "function" | "feature";
  title: string;
  cases: TestCaseResult[];
  children: TestTreeNode[];
  coverageIds: string[];
};

export type TestStatusCounts = { passed: number; failed: number; review: number; untested: number };

export function testCaseState(item: TestCaseResult): TestCaseState {
  if (item.state === "failed" || item.review.state === "rejected") return "failed";
  if (item.state === "untested") return "untested";
  if (item.state === "review" || (item.requiresReview && item.review.state !== "accepted")) return "review";
  return "passed";
}

function domainForEntity(domains: SuperworkDomain[]): Map<string, string> {
  const owners = new Map<string, string>();
  for (const domain of domains) {
    for (const entity of [...domain.data, ...domain.features]) owners.set(entity.id, domain.id);
    for (const component of domain.components) for (const fn of component.functions) owners.set(fn.id, domain.id);
  }
  return owners;
}

function coverageTargetIds(item: TestCaseResult, functionIds: Set<string>, domainIds: Set<string>, environmentIds: Set<string>, projectId: string, entityOwners: Map<string, string>): string[] {
  return item.targetIds.flatMap(id => {
    if (id === projectId || environmentIds.has(id) || domainIds.has(id) || functionIds.has(id)) return [id];
    const owner = entityOwners.get(id);
    return owner ? [owner] : [];
  });
}

function primaryTargetId(item: TestCaseResult, functionIds: Set<string>, domainIds: Set<string>, environmentIds: Set<string>, projectId: string, entityOwners: Map<string, string>) {
  const targets = coverageTargetIds(item, functionIds, domainIds, environmentIds, projectId, entityOwners);
  return targets.find(id => functionIds.has(id))
    || targets.find(id => domainIds.has(id))
    || targets.find(id => environmentIds.has(id))
    || targets.find(id => id === projectId);
}

export function buildTestTree(
  projectId: string,
  projectName: string,
  environments: Array<Pick<SuperworkEnvironment, "id" | "name">>,
  domains: SuperworkDomain[],
  cases: TestCaseResult[],
  owners: ReadonlyMap<string, TestOwner> = new Map(),
  externalEnvironments: ProjectGraphExternalEnvironment[] = [],
): TestTreeNode {
  const functionIds = new Set([...domains.flatMap(domain => domain.components.flatMap(component => component.functions.map(item => item.id))), ...externalEnvironments.flatMap(environment => (environment.functions ?? []).map(item => item.id))]);
  const domainIds = new Set(domains.map(domain => domain.id));
  const environmentIds = new Set(environments.map(environment => environment.id));
  const entityOwners = domainForEntity(domains);
  function ownerKey(owner: TestOwner) {
    return JSON.stringify(["externalEnvironmentId" in owner ? owner.externalEnvironmentId : owner.domainId, owner.kind, owner.id]);
  }
  const casesByTarget = new Map<string, TestCaseResult[]>();

  for (const item of cases) {
    const targetId = primaryTargetId(item, functionIds, domainIds, environmentIds, projectId, entityOwners);

    const assigned = owners.get(item.testId);
    const owner = assigned ? ownerKey(assigned) : targetId ?? projectId;
    casesByTarget.set(owner, [...(casesByTarget.get(owner) || []), item]);
  }

  const sorted = <T extends { name: string }>(items: T[]) => [...items].sort((a, b) => a.name.localeCompare(b.name));
  const sortedEntities = <T extends { id: string; title: string }>(items: T[]) => [...items].sort((a, b) => a.title.localeCompare(b.title));
  const domainNodes = (environmentId: string): TestTreeNode[] => sorted(domains.filter(domain => domain.environmentId === environmentId)).map(domain => ({
    id: domain.id,
    kind: "domain",
    title: domain.name,
    cases: casesByTarget.get(domain.id) || [],
    coverageIds: [domain.id, ...domain.data.map(item => item.id), ...domain.features.map(item => item.id), ...domain.components.flatMap(component => component.functions.map(fn => fn.id))],
    children: (["feature", "function"] as const).flatMap(kind => {
      const entries: Array<{ id: string; title: string; componentId?: string }> = kind === "feature"
        ? domain.features
        : domain.components.flatMap(component => component.functions);
      return sortedEntities(entries).map(entry => {
        const item = { id: entry.id, name: entry.title };
        const componentId = kind === "function" ? (entry as SuperworkDomain["components"][number]["functions"][number]).componentId || "" : "";
        const owned = kind === "feature"
          ? casesByTarget.get(ownerKey({ kind: "feature", domainId: domain.id, id: item.id }))
          : casesByTarget.get(ownerKey({ kind: "function", domainId: domain.id, componentId, id: item.id }));
        return {
          id: item.id, kind, title: item.name,
          cases: owned ?? (kind === "function" ? casesByTarget.get(item.id) ?? [] : []),
          coverageIds: [item.id], children: [],
        };
      });
    }),
  }));

  return {
    id: projectId,
    kind: "project",
    title: projectName,
    cases: casesByTarget.get(projectId) || [],
    coverageIds: [projectId],
    children: [...sorted(environments.map(item => ({ ...item, name: item.name }))).map(environment => ({
      id: environment.id,
      kind: "environment" as const,
      title: environment.name,
      cases: casesByTarget.get(environment.id) || [],
      coverageIds: [environment.id],
      children: domainNodes(environment.id),
    })), ...sorted(externalEnvironments).map(environment => ({
      id: environment.id,
      kind: "environment" as const,
      title: environment.name,
      cases: casesByTarget.get(environment.id) || [],
      coverageIds: [environment.id, ...(environment.functions ?? []).map(item => item.id)],
      children: sorted((environment.functions ?? []).map(item => ({ id: item.id, name: item.title }))).map(item => ({
        id: item.id,
        kind: "function" as const,
        title: item.name,
        cases: casesByTarget.get(ownerKey({ kind: "function", externalEnvironmentId: environment.id, id: item.id })) || casesByTarget.get(item.id) || [],
        coverageIds: [item.id],
        children: [],
      })),
    }))],
  };
}

export function testTreeNodeCounts(node: TestTreeNode, allCases: TestCaseResult[]): TestStatusCounts {
  const cases = new Map<string, TestCaseResult>();
  function collect(parent: TestTreeNode) {
    parent.cases.forEach(item => cases.set(item.testId, item));
    parent.children.forEach(collect);
  }
  collect(node);
  return countCases(node.kind === "project" ? allCases : [...cases.values()]);
}

function countCases(cases: TestCaseResult[]) {
  const counts = { passed: 0, failed: 0, review: 0, untested: 0 };
  for (const item of cases) counts[testCaseState(item)] += 1;
  return counts;
}

export function testStatusCounts(
  projectId: string,
  environments: Array<Pick<SuperworkEnvironment, "id" | "name">>,
  domains: SuperworkDomain[],
  cases: TestCaseResult[],
): TestStatusCounts {
  return countCases(cases);
}

type IndicatorCounts = { failed: number; untested: number };

function indicatorState(item: TestCaseResult): "failed" | "untested" | undefined {
  if (item.state === "failed" || item.review.state === "rejected") return "failed";
  if (item.freshness !== "current" || item.state === "untested" || item.state === "review") return "untested";
  return undefined;
}

function indicatorMap(countsById: Map<string, IndicatorCounts>): Map<string, TestStatusBadgeValue> {
  const result = new Map<string, TestStatusBadgeValue>();
  for (const [id, counts] of countsById) {
    const state = counts.failed > 0 ? "failed" : counts.untested > 0 ? "untested" : undefined;
    if (state) result.set(id, { state, count: state === "failed" ? counts.failed : counts.untested, ...counts });
  }
  return result;
}

export function deriveTestStatusIndicators(
  ownedTests: Array<{ id: string; owner: TestOwner }>,
  cases: TestCaseResult[],
  environments: SuperworkEnvironment[],
): TestStatusIndicatorMaps {
  const featureCounts = new Map<string, IndicatorCounts>();
  const domainCounts = new Map<string, IndicatorCounts>();
  const environmentCounts = new Map<string, IndicatorCounts>();
  const environmentByDomainId = new Map(environments.flatMap(environment => environment.domains.map(domain => [domain.id, environment.id] as const)));
  const add = (countsById: Map<string, IndicatorCounts>, id: string, state: "failed" | "untested") => {
    const counts = countsById.get(id) ?? { failed: 0, untested: 0 };
    counts[state] += 1;
    countsById.set(id, counts);
  };

  for (const entry of ownedTests) {
    if (entry.owner.kind !== "feature") continue;
    const item = cases.find(test => test.testId === entry.id);
    if (!item) continue;
    const state = indicatorState(item);
    if (!state) continue;
    const domainId = entry.owner.domainId;
    const environmentId = environmentByDomainId.get(domainId);
    add(featureCounts, entry.owner.id, state);
    add(domainCounts, domainId, state);
    if (environmentId) add(environmentCounts, environmentId, state);
  }

  return {
    features: indicatorMap(featureCounts),
    domains: indicatorMap(domainCounts),
    environments: indicatorMap(environmentCounts),
  };
}
