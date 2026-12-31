import { findGitHubLaunchVersion, findPreviousGitHubLaunchVersion } from "./roadmapService";
import { resolveProjectDirectory } from "../ProjectStorage/localWorkspaceData";
import type { ProjectGraph, SuperworkEnvironment, SuperworkProjectData } from "../ProjectStorage/localWorkspaceContract";
import { runGit } from "../ProjectStorage/gitRunner";

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;

export type ProjectDocumentComparisonSnapshot = {
  tag: string;
  commit: string;
  project: Omit<SuperworkProjectData["project"], "workflows">;
  environments: SuperworkEnvironment[];
};

async function readHistoricalDocument(projectDirectory: string, repository: string, commit: string, relativePath: string, optional = false): Promise<unknown | null> {
  let existsLocally = false;
  try {
    await runGit(projectDirectory, ["cat-file", "-e", `${commit}^{commit}`]);
    existsLocally = true;
  } catch { /* Fetch the immutable tag blob from GitHub below. */ }

  let raw: string;
  if (existsLocally) {
    try { await runGit(projectDirectory, ["cat-file", "-e", `${commit}:${relativePath}`]); }
    catch (error) {
      if (optional) return null;
      throw new Error(`历史 Tag 缺少 ${relativePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const result = await runGit(projectDirectory, ["show", `${commit}:${relativePath}`], { maxBuffer: MAX_DOCUMENT_BYTES });
    raw = result.stdout;
  } else {
    const repositoryPath = repository.replace(/^github\.com\//u, "");
    const response = await fetch(`https://raw.githubusercontent.com/${repositoryPath}/${commit}/${relativePath}`, { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) {
      if (optional && response.status === 404) return null;
      throw new Error(`读取历史 ${relativePath} 失败：HTTP ${response.status}`);
    }
    raw = await response.text();
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_DOCUMENT_BYTES) throw new Error(`历史文档 ${relativePath} 超过读取限制`);
  try { return JSON.parse(raw) as unknown; }
  catch (error) { throw new Error(`历史文档 ${relativePath} 不是有效 JSON：${error instanceof Error ? error.message : String(error)}`); }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} 格式无效`);
  return value as Record<string, unknown>;
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item)) throw new Error(`${label} 格式无效`);
  return value as string[];
}

async function readProjectDocumentSnapshot(projectKey: string, version: { tag: string; commit: string; url: string }, repository: string): Promise<ProjectDocumentComparisonSnapshot> {
  const projectDirectory = await resolveProjectDirectory(projectKey);
  const projectPath = ".Superwork/project.json";
  const projectDoc = record(await readHistoricalDocument(projectDirectory, repository, version.commit, projectPath), projectPath);
  let testCatalog: SuperworkProjectData["testCatalog"];
  const testDocument = await readHistoricalDocument(projectDirectory, repository, version.commit, ".Superwork/test.json", true);
  if (testDocument) {
    const testDoc = record(testDocument, ".Superwork/test.json");
    testCatalog = testDoc.testCatalog as SuperworkProjectData["testCatalog"];
  }
  const environmentIds = stringArray(projectDoc.environmentIds, `${projectPath}:environmentIds`);
  const projectGraph = record(projectDoc.projectGraph, `${projectPath}:projectGraph`) as unknown as ProjectGraph;

  const environments = await Promise.all(environmentIds.map(async environmentId => {
    const environmentPath = `.Superwork/environments/${environmentId}.json`;
    const environmentDoc = record(await readHistoricalDocument(projectDirectory, repository, version.commit, environmentPath), environmentPath);
    const domainIds = stringArray(environmentDoc.domainIds, `${environmentPath}:domainIds`);
    const domains = await Promise.all(domainIds.map(async domainId => {
      const domainPath = `.Superwork/domains/${domainId}.json`;
      const domainDoc = record(await readHistoricalDocument(projectDirectory, repository, version.commit, domainPath), domainPath);
      const graphInterfaces = (projectGraph.interfaces ?? []).filter(item => item.definitionDomainId === domainId);
      const externalInterfaceIds = new Set(graphInterfaces.filter(item => item.callers.some(caller => caller.externalEnvironmentId)).map(item => item.interfaceId));
      if (!Array.isArray(domainDoc.components) && (!Array.isArray(domainDoc.interfaces) || !Array.isArray(domainDoc.data) || !Array.isArray(domainDoc.features))) throw new Error(`${domainPath}: 缺少文档条目数组`);
      const legacyData = Array.isArray(domainDoc.data) ? domainDoc.data as SuperworkEnvironment["domains"][number]["data"] : [];
      const legacyFeatures = Array.isArray(domainDoc.features) ? domainDoc.features as SuperworkEnvironment["domains"][number]["features"] : [];
      const legacyFunctions = Array.isArray(domainDoc.interfaces) ? domainDoc.interfaces as SuperworkEnvironment["domains"][number]["components"][number]["functions"] : [];
      const oldSourceDirectory = typeof domainDoc.sourceDirectory === "string" ? domainDoc.sourceDirectory : `${String(environmentDoc.name)}/src/${String(domainDoc.name)}`;
      const defaultComponentId = `${domainId}-component`;
      const components = Array.isArray(domainDoc.components) ? domainDoc.components as SuperworkEnvironment["domains"][number]["components"] : [{
        id: defaultComponentId, domainId, title: String(domainDoc.name) + "Core", intro: String(domainDoc.intro ?? ""), sourceDirectory: oldSourceDirectory, sourceInventory: [],
        data: legacyData.map(item => ({ ...item, componentId: defaultComponentId })),
        features: legacyFeatures.map(item => ({ ...item, componentId: defaultComponentId })),
        functions: legacyFunctions.map(item => ({ ...item, componentId: defaultComponentId })),
      }];
      return {
        id: String(domainDoc.id),
        environmentId: String(domainDoc.environmentId),
        name: String(domainDoc.name),
        intro: String(domainDoc.intro ?? ""),
        sourceInventory: [],
        components,
        data: components.flatMap(component => component.data),
        features: components.flatMap(component => component.features),
        functions: components.flatMap(component => component.functions).map(item => ({
          ...item,
          scope: externalInterfaceIds.has(item.id) ? "external" as const : "internal" as const,
        })),
      };
    }));
    return {
      id: String(environmentDoc.id),
      name: String(environmentDoc.name),
      ...(typeof environmentDoc.sourceDirectory === "string" ? { sourceDirectory: environmentDoc.sourceDirectory } : {}),
      file: String(environmentDoc.file),
      introduction: String(environmentDoc.introduction ?? ""),
      deploymentConfigs: environmentDoc.deploymentConfigs as SuperworkEnvironment["deploymentConfigs"],
      domains,
    };
  }));

  return {
    tag: version.tag,
    commit: version.commit,
    project: {
      id: String(projectDoc.id),
      name: String(projectDoc.name),
      purposeMarkdown: String(projectDoc.purposeMarkdown ?? ""),
      startupInstructionsMarkdown: String(projectDoc.startupInstructionsMarkdown ?? ""),
      testExecution: projectDoc.testExecution && typeof projectDoc.testExecution === "object" ? projectDoc.testExecution as import("../ProjectStorage/localWorkspaceContract").TestExecutionSettings : { maxParallelTests: 1, timeoutMs: 900_000 },
      projectGraph,
    },
    environments,
    ...(testCatalog ? { testCatalog } : {}),
  };
}

export async function readProjectDocumentSnapshotAtTag(projectKey: string, tag: string): Promise<ProjectDocumentComparisonSnapshot> {
  const { repository, version } = await findGitHubLaunchVersion(projectKey, tag);
  return readProjectDocumentSnapshot(projectKey, version, repository);
}

export async function readPreviousProjectDocumentSnapshot(projectKey: string, currentTag = ""): Promise<ProjectDocumentComparisonSnapshot> {
  const previous = await findPreviousGitHubLaunchVersion(projectKey, currentTag);
  const version = previous.version;
  if (!version) throw new Error("项目尚无已发布的上一版本，暂时无法比较文档");
  return readProjectDocumentSnapshot(projectKey, version, previous.repository);
}
