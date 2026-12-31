import path from "node:path";
import { lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  cleanupStagedDocumentWrite,
  commitStagedDocumentWrites,
  documentContentRevision,
  documentRelativePath,
  prepareStagedDocumentDelete,
  prepareStagedDocumentWrite,
  readRawDocument,
  readRawDocumentIfExists,
  type StagedDocumentWrite,
} from "../ProjectStorage/documentStorage";
import {
  DocumentCommitError,
  DocumentConflictError,
  DocumentPathError,
  DocumentValidationError,
} from "../ProjectStorage/documentWriteErrors";
export { DocumentCommitError, DocumentConflictError, DocumentPathError, DocumentValidationError } from "../ProjectStorage/documentWriteErrors";
export { setDocumentFsHooks } from "../ProjectStorage/documentStorage";
export type { DocumentFsHooks } from "../ProjectStorage/documentStorage";
import {
  listLocalProjects,
  loadSuperworkProject,
  resolveInitializationDirectory,
  resolveProjectDirectory,
  resolveProjectDirectoryForRead,
} from "../ProjectStorage/localWorkspaceData";
import { discoverGitHubProjects, localGitHubOrigin, projectFolders } from "../ProjectStorage/githubProjects";
import type { SuperworkEnvironment, SuperworkProjectData } from "../ProjectStorage/localWorkspaceContract";
import { emptyRoadmapDocument } from "../VersionManagement/roadmapContract";

export type DocumentKind = "project" | "environment" | "domain" | "test";

export type DocumentRevision = {
  projectKey: string;
  kind: DocumentKind;
  id: string;
  relativePath: string;
  revision: string;
  content: unknown;
};

export type DocumentUpdate = {
  projectKey: string;
  kind: DocumentKind;
  id: string;
  /** A revision for replacement, or null to create a document that does not exist yet. */
  expectedRevision: string | null;
  content: unknown;
  remove?: boolean;
};

export type DocumentUpdateResult = {
  projectKey: string;
  kind: DocumentKind;
  id: string;
  relativePath: string;
  revision: string;
};

export type EntityTarget =
  | { kind: "project"; id: "project" }
  | { kind: "test"; id: string }
  | { kind: "environment"; id: string }
  | { kind: "domain"; id: string }
  | { kind: "component"; domainId: string; id: string }
  | { kind: "data" | "feature"; domainId: string; componentId: string; id: string }
  | { kind: "function"; domainId: string; componentId: string; id: string }
  | { kind: "function"; externalEnvironmentId: string; id: string };

export type ProjectPatch =
  | { op: "upsert_workflow"; workflow: import("../ProjectStorage/localWorkspaceContract").ProjectWorkflowGuide }
  | { op: "set_field"; target: EntityTarget; field: string; value: unknown }
  | { op: "set_test_resource_tags"; testId: string; resourceTags: string[]; expectedRevision: string }
  | { op: "update_test_execution_settings"; testExecution: import("../ProjectStorage/localWorkspaceContract").TestExecutionSettings; expectedRevision: string }
  | { op: "replace_test_catalog"; testCatalog: { components?: unknown[]; functions: unknown[]; features?: unknown[]; domains: unknown[]; environments: unknown[]; project: unknown[] } }
  | {
      op: "set_entity_item_fields";
      domainId: string;
      entityKind: "data" | "feature" | "function";
      componentId?: string;
      entityId: string;
      collection: "fields" | "sections" | "operations";
      itemKey: string;
      changes: Record<string, unknown>;
    }
  | { op: "set_external_environments"; externalEnvironments: Array<{ id: string; name: string; functions: unknown[]; provider?: { projectKey: string; environmentId: string } }> }
  | { op: "set_callback_relations"; callbackRelations: Array<{ id: string; domainIds: [string, string]; callbacks: string[] }> }
  | { op: "add_environment"; environment: { id: string; name: string; introduction: string; deploymentConfigs: SuperworkEnvironment["deploymentConfigs"] } }
  | { op: "remove_environment"; environmentId: string }
  | { op: "move_domain"; domainId: string; environmentId: string }
  | { op: "add_domain"; environmentId: string; domain: unknown; accent: string }
  | { op: "remove_domain"; domainId: string }
  | { op: "upsert_component"; domainId: string; component: { id: string; title: string; sourceDirectory: string; intro: string } }
  | { op: "remove_component"; domainId: string; componentId: string }
  | { op: "upsert_component_entity"; domainId: string; componentId: string; entityKind: "data" | "feature" | "function"; entity: unknown; functionBinding?: { callers: Array<{ componentId?: string; externalEnvironmentId?: string }>; bidirectional?: boolean } }
  | { op: "remove_component_entity"; domainId: string; componentId: string; entityKind: "data" | "feature" | "function"; entityId: string }
  | {
      op: "upsert_entity";
      domainId: string;
      entityKind: "data" | "feature";
      entity: unknown;
    }
  | { op: "remove_entity"; domainId: string; entityKind: "data" | "feature"; entityId: string };

export type ProjectInitialization = {
  projectKey: string;
  name: string;
  purposeMarkdown: string;
  startupInstructionsMarkdown: string;
  environments: Array<{
    id: string;
    name: string;
    introduction: string;
    deploymentConfigs: SuperworkEnvironment["deploymentConfigs"];
    domains: Array<{ id: string; name: string; intro: string; accent: string }>;
  }>;
  externalEnvironments?: Array<{ id: string; name: string }>;
};

/** Project-level serial queue for MCP/document reads and writes (prevents observing mid-commit state). */
const projectQueues = new Map<string, Promise<unknown>>();

function enqueueProjectOp<T>(projectKey: string, task: () => Promise<T>): Promise<T> {
  const previous = projectQueues.get(projectKey) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  projectQueues.set(
    projectKey,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function migrateDomainToComponents(domain: Record<string, unknown>, environmentName: string): Record<string, unknown>[] {
  if (Array.isArray(domain.components)) {
    delete domain.sourceDirectory;
    return domain.components.filter(isRecord);
  }
  const domainId = typeof domain.id === "string" ? domain.id : "";
  const domainName = typeof domain.name === "string" ? domain.name : domainId;
  const componentId = `${domainId}-component`;
  const sourceDirectory = typeof domain.sourceDirectory === "string" && domain.sourceDirectory.trim()
    ? domain.sourceDirectory
    : `${environmentName}/src/${domainName}`;
  const component = {
    id: componentId,
    title: domainName + "Core", intro: domain.intro,
    sourceDirectory,
    data: Array.isArray(domain.data) ? domain.data : [],
    features: Array.isArray(domain.features) ? domain.features : [],
    functions: Array.isArray(domain.interfaces) ? domain.interfaces : [],
  };
  domain.components = [component];
  delete domain.sourceDirectory;
  delete domain.data;
  delete domain.features;
  delete domain.interfaces;
  return [component];
}

function validateComponentSourceDirectory(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\\") || value.includes("\0") || path.isAbsolute(value)
    || /^[A-Za-z]:/u.test(value) || value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new DocumentValidationError("Component sourceDirectory 必须是项目内的正斜杠相对目录");
  }
  return value;
}

function assertDocumentIdentity(kind: DocumentKind, id: string, content: unknown): void {
  if (!isRecord(content)) throw new DocumentValidationError(`${kind} 文档必须是 JSON 对象`);
  if (kind === "project") {
    if (typeof content.id !== "string" || !content.id.trim()) {
      throw new DocumentValidationError("project.json 缺少 id");
    }
    return;
  }
  if (kind === "test" && id !== "test") throw new DocumentValidationError("Test 文档 ID 必须为 test");
  if (content.id !== id) {
    throw new DocumentValidationError(`${kind} 文档 id「${String(content.id)}」与目标 id「${id}」不一致`);
  }
}

async function validateUpdatedProject(projectKey: string, updates: DocumentUpdate[]): Promise<SuperworkProjectData> {
  const { cp, mkdir: fsMkdir, mkdtemp, readFile: readText, readdir, rename: fsRename, rm, stat, writeFile: writeText } = await import("node:fs/promises");
  const os = await import("node:os");
  const projectDir = await resolveProjectDirectory(projectKey);
  const stagingRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-validate-"));
  const stagingProject = path.join(stagingRoot, projectKey);
  try {
    await cp(path.join(projectDir, ".Superwork"), path.join(stagingProject, ".Superwork"), { recursive: true });
    for (const update of updates) {
      const relativePath = documentRelativePath(update.kind, update.id);
      if (update.remove) {
        await rm(path.join(stagingProject, ".Superwork", relativePath), { force: true });
        continue;
      }
      assertDocumentIdentity(update.kind, update.id, update.content);
      const staged = await prepareStagedDocumentWrite(stagingProject, relativePath, update.content);
      if (staged.temp) await fsRename(staged.temp, staged.target);
    }
    const stagedProjectDocument = JSON.parse(await readText(path.join(stagingProject, ".Superwork", "project.json"), "utf8")) as unknown;
    const graph = isRecord(stagedProjectDocument) && isRecord(stagedProjectDocument.projectGraph) ? stagedProjectDocument.projectGraph : undefined;
    const environments = new Map((Array.isArray(graph?.environments) ? graph.environments : []).flatMap(item =>
      isRecord(item) && typeof item.id === "string" && typeof item.name === "string" ? [[item.id, item.name] as const] : [],
    ));
    const domains = Array.isArray(graph?.domains) ? graph.domains : [];
    for (const item of domains) {
      if (!isRecord(item) || typeof item.environmentId !== "string" || typeof item.name !== "string") continue;
      const environmentName = environments.get(item.environmentId);
      if (!environmentName) continue;
      const relative = path.join(environmentName, "src", item.name);
      const stagingDomainDir = path.join(stagingProject, relative);
      await fsMkdir(stagingDomainDir, { recursive: true });
      try {
        const sourceDir = path.join(projectDir, relative);
        const entries = await readdir(sourceDir, { withFileTypes: true });
        const firstFile = entries.find(entry => entry.isFile() && !entry.name.startsWith("."));
        if (firstFile) await cp(path.join(sourceDir, firstFile.name), path.join(stagingDomainDir, firstFile.name));
        else await writeText(path.join(stagingDomainDir, ".keep"), "");
      } catch {
        await writeText(path.join(stagingDomainDir, ".keep"), "");
      }
    }
    const stagedSnapshot = await loadSuperworkProject({ root: stagingProject, projectName: projectKey, strictTestCatalog: updates.some(update => update.kind === "test") });
    for (const environment of stagedSnapshot.environments) {
      for (const domain of environment.domains) {
        const directory = path.join(stagingProject, environment.name, "src", domain.name);
        await fsMkdir(directory, { recursive: true });
        if ((await readdir(directory)).length === 0) await writeText(path.join(directory, ".keep"), "");
      }
    }
    return await loadSuperworkProject({ root: stagingProject, projectName: projectKey, strictTestCatalog: updates.some(update => update.kind === "test") });
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

async function readDocumentUnlocked(options: {
  projectKey: string;
  kind: DocumentKind;
  id: string;
}): Promise<DocumentRevision> {
  const projectDir = await resolveProjectDirectoryForRead(options.projectKey);
  const relativePath = documentRelativePath(options.kind, options.id);
  const content = await readRawDocument(projectDir, relativePath);
  if (options.kind !== "project") {
    const snapshot = await loadSuperworkProject({ projectName: options.projectKey });
    if (options.kind === "environment" && !snapshot.environments.some(env => env.id === options.id)) {
      throw new DocumentPathError(`Environment 不在项目文档中: ${options.id}`);
    }
    if (options.kind === "domain" && !snapshot.environments.some(env => env.domains.some(domain => domain.id === options.id))) {
      throw new DocumentPathError(`Domain 不在项目文档中: ${options.id}`);
    }
  } else {
    await loadSuperworkProject({ projectName: options.projectKey });
  }
  return {
    projectKey: options.projectKey,
    kind: options.kind,
    id: options.id,
    relativePath: `.Superwork/${relativePath}`,
    revision: documentContentRevision(content),
    content,
  };
}

async function readProjectSnapshotUnlocked(
  projectKey: string,
): Promise<SuperworkProjectData & { documents: DocumentRevision[] }> {
  const snapshot = await loadSuperworkProject({ projectName: projectKey });
  const documents: DocumentRevision[] = [
    await readDocumentUnlocked({ projectKey, kind: "project", id: "project" }),
  ];
  if (snapshot.testCatalog) documents.push(await readDocumentUnlocked({ projectKey, kind: "test", id: "test" }));
  for (const environment of snapshot.environments) {
    documents.push(await readDocumentUnlocked({ projectKey, kind: "environment", id: environment.id }));
    for (const domain of environment.domains) {
      documents.push(await readDocumentUnlocked({ projectKey, kind: "domain", id: domain.id }));
    }
  }
  return { ...snapshot, documents };
}

function documentRefForTarget(target: EntityTarget): { kind: DocumentKind; id: string } {
  if (target.kind === "project") return { kind: "project", id: "project" };
  if (target.kind === "test") return { kind: "test", id: "test" };
  if (target.kind === "environment") return { kind: "environment", id: target.id };
  if (target.kind === "domain") return { kind: "domain", id: target.id };
  if (target.kind === "function" && "externalEnvironmentId" in target) return { kind: "project", id: "project" };
  if (target.kind === "component" || target.kind === "data" || target.kind === "feature" || target.kind === "function") {
    return { kind: "domain", id: target.domainId };
  }
  throw new DocumentPathError("不支持的文档实体类型");
}

function targetRecord(document: unknown, target: EntityTarget): Record<string, unknown> {
  if (!isRecord(document)) throw new DocumentValidationError("目标文档必须是 JSON 对象");
  if (target.kind === "project") return document;
  if (target.kind === "test") {
    const catalog = document.testCatalog;
    if (!isRecord(catalog)) throw new DocumentValidationError("Test 文档缺少 testCatalog");
    for (const group of ["components", "functions", "interfaces", "features", "domains", "environments", "project"]) {
      const entries = catalog[group];
      if (Array.isArray(entries)) {
        const entry = entries.find(item => isRecord(item) && item.id === target.id);
        if (isRecord(entry)) return entry;
      }
    }
    throw new DocumentPathError(`找不到 Test 条目: ${target.id}`);
  }
  if (target.kind === "environment") return document;
  if (target.kind === "domain") return document;
  if ((target.kind === "component" || target.kind === "function" || target.kind === "data" || target.kind === "feature") && !("externalEnvironmentId" in target)) {
    const components = document.components;
    if (!Array.isArray(components)) throw new DocumentValidationError("Domain 文档缺少 components 列表；请先写入 Component");
    const componentId = target.kind === "component" ? target.id : target.componentId;
    const component = components.find(item => isRecord(item) && item.id === componentId);
    if (!isRecord(component)) throw new DocumentPathError(`找不到 Component: ${componentId}`);
    if (target.kind === "component") return component;
    const collectionName = target.kind === "data" ? "data" : target.kind === "feature" ? "features" : "functions";
    const collection = component[collectionName];
    if (!Array.isArray(collection)) throw new DocumentValidationError(`Component「${componentId}」缺少 ${collectionName} 列表`);
    const entity = collection.find(item => isRecord(item) && item.id === target.id);
    if (!isRecord(entity)) throw new DocumentPathError(`找不到 ${target.kind} 实体: ${target.id}`);
    return entity;
  }
  if (target.kind === "function" && "externalEnvironmentId" in target) {
    const projectGraph = document.projectGraph;
    if (!isRecord(projectGraph) || !Array.isArray(projectGraph.externalEnvironments)) throw new DocumentValidationError("项目文档缺少外部 Environment 列表");
    const environment = projectGraph.externalEnvironments.find(item => isRecord(item) && item.id === target.externalEnvironmentId);
    if (!isRecord(environment) || !Array.isArray(environment.functions)) throw new DocumentPathError(`找不到外部 Environment: ${target.externalEnvironmentId}`);
    const entity = environment.functions.find(item => isRecord(item) && item.id === target.id);
    if (!isRecord(entity)) throw new DocumentPathError(`找不到外部 Function: ${target.id}`);
    return entity;
  }
  throw new DocumentPathError("不支持的文档实体类型");
}

function allowedFields(target: EntityTarget): Set<string> {
  switch (target.kind) {
    case "project": return new Set(["schemaVersion", "id", "name", "purposeMarkdown", "startupInstructionsMarkdown", "workflows", "testExecution"]);
    case "test": return new Set(["title", "owner", "targets", "verification", "expectedOutput", "resourceTags", "files", "command", "workingDirectory", "judge"]);
    case "environment": return new Set(["name", "sourceDirectory", "introduction", "deploymentConfigs"]);
    case "domain": return new Set(["name", "intro"]);
    case "component": return new Set(["title", "sourceDirectory", "intro"]);
    case "data": return new Set(["title", "subtitle", "fields", "descriptionMarkdown"]);
    case "feature": return new Set(["title", "sections", "prototype"]);
    case "function": return new Set(["title", "subtitle", "descriptionMarkdown", "operations"]);
  }
}

function conciseEntity(target: EntityTarget, document: unknown): unknown {
  const record = targetRecord(document, target);
  if (target.kind === "project") {
    return {
      id: record.id,
      name: record.name,
      purposeMarkdown: record.purposeMarkdown,
      testExecution: record.testExecution ?? { maxParallelTests: 1, timeoutMs: 900_000 },
      startupInstructionsMarkdown: record.startupInstructionsMarkdown,
      workflows: record.workflows,
    };
  }
  if (target.kind === "test") {
    const catalog = isRecord(record.testCatalog) ? record.testCatalog : {};
    for (const group of ["components", "functions", "interfaces", "domains", "environments", "project"]) {
      const entries = catalog[group];
      if (Array.isArray(entries)) {
        const entry = entries.find(item => isRecord(item) && item.id === target.id);
        if (isRecord(entry)) return entry;
      }
    }
    throw new DocumentPathError(`找不到 Test 条目: ${target.id}`);
  }
  if (target.kind === "environment") {
    return { id: record.id, name: record.name, ...(typeof record.sourceDirectory === "string" ? { sourceDirectory: record.sourceDirectory } : {}), introduction: record.introduction, deploymentConfigs: record.deploymentConfigs, domainIds: record.domainIds };
  }
  if (target.kind === "domain") {
    return {
      id: record.id,
      environmentId: record.environmentId,
      name: record.name,
      intro: record.intro,
      components: Array.isArray(record.components) ? record.components.filter(isRecord).map(component => ({ id: component.id, title: component.title, sourceDirectory: component.sourceDirectory })) : [],
      data: Array.isArray(record.data) ? record.data.filter(isRecord).map(item => ({ id: item.id, title: item.title })) : [],
      features: Array.isArray(record.features) ? record.features.filter(isRecord).map(item => ({ id: item.id, title: item.title })) : [],
    };
  }
  return record;
}

export type ProjectMapScope = { kind: "environment" | "domain" | "component"; id: string };

async function readProjectMapUnlocked(
  projectKey: string,
  options: { scope?: ProjectMapScope; includeGraph?: boolean; includeDiagnostics?: boolean; includeTestCatalog?: boolean } = {},
) {
  const snapshot = await readProjectSnapshotUnlocked(projectKey);
  const includeEntityIndex = true;
  let environments = snapshot.environments;
  if (options.scope?.kind === "environment") {
    environments = snapshot.environments.filter(environment => environment.id === options.scope?.id);
    if (!environments.length) throw new DocumentPathError(`找不到 Environment: ${options.scope.id}`);
  } else if (options.scope?.kind === "domain") {
    const owner = snapshot.environments.find(environment => environment.domains.some(domain => domain.id === options.scope?.id));
    if (!owner) throw new DocumentPathError(`找不到 Domain: ${options.scope.id}`);
    environments = [{ ...owner, domains: owner.domains.filter(domain => domain.id === options.scope?.id) }];
  } else if (options.scope?.kind === "component") {
    const owner = snapshot.environments.find(environment => environment.domains.some(domain => domain.components.some(component => component.id === options.scope?.id)));
    if (!owner) throw new DocumentPathError(`找不到 Component: ${options.scope.id}`);
    environments = [{ ...owner, domains: owner.domains.map(domain => {
      const components = domain.components.filter(component => component.id === options.scope?.id);
      return { ...domain, components, data: components.flatMap(component => component.data), features: components.flatMap(component => component.features) };
    }).filter(domain => domain.components.length) }];
  }
  const scopedTerms = options.scope ? new Set([
    options.scope.id,
    ...environments.flatMap(environment => [environment.name, ...environment.domains.flatMap(domain => [domain.id, domain.name])]),
  ]) : undefined;
  const scopedDiagnostics = (items: string[]) => scopedTerms
    ? items.filter(message => [...scopedTerms].some(term => term && message.includes(term)))
    : items;
  const errors = scopedDiagnostics(snapshot.rootErrors);
  const warnings = scopedDiagnostics(snapshot.rootWarnings);
  return {
    project: {
      id: snapshot.project.id,
      name: snapshot.project.name,
      environmentIds: environments.map(environment => environment.id),
    },
    ...(options.includeTestCatalog && snapshot.testCatalog ? { testCatalog: snapshot.testCatalog } : {}),
    environments: environments.map(environment => ({
      id: environment.id,
      name: environment.name,
      ...(environment.sourceDirectory ? { sourceDirectory: environment.sourceDirectory } : {}),
      domains: environment.domains.map(domain => ({
        id: domain.id,
        name: domain.name,
        ...(includeEntityIndex ? {
          components: domain.components.map(component => ({ id: component.id, title: component.title, sourceDirectory: component.sourceDirectory, data: component.data.map(item => ({ id: item.id, title: item.title })), features: component.features.map(item => ({ id: item.id, title: item.title })), functions: component.functions.map(item => ({ id: item.id, title: item.title, subtitle: item.subtitle })) })),
          data: domain.data.map(item => ({ id: item.id, title: item.title })),
          features: domain.features.map(item => ({ id: item.id, title: item.title })),
          functions: domain.components.flatMap(component => component.functions).map(item => ({ id: item.id, title: item.title, subtitle: item.subtitle })),
        } : {}),
      })),
    })),
    ...(options.includeGraph ? { graph: {
      externalEnvironments: snapshot.project.projectGraph.externalEnvironments,
      callbackRelations: snapshot.project.projectGraph.callbackRelations,
      components: snapshot.project.projectGraph.components || [],
      functions: snapshot.project.projectGraph.functions || [],
      functionCalls: snapshot.project.projectGraph.functionCalls || [],
    } } : {}),
    diagnostics: options.includeDiagnostics
      ? { errors, warnings }
      : { errors: errors.length, warnings: warnings.length },
  };
}

async function readEntityUnlocked(projectKey: string, target: EntityTarget) {
  const ref = documentRefForTarget(target);
  const document = await readDocumentUnlocked({ projectKey, ...ref });
  let source = document.content;
  if (target.kind === "test" || target.kind === "domain" || target.kind === "component"
    || target.kind === "data" || target.kind === "feature" || target.kind === "function") {
    const snapshot = await loadSuperworkProject({ projectName: projectKey });
    if (target.kind === "test") {
      const entry = Object.values(snapshot.testCatalog ?? {}).flat().find(item => item.id === target.id);
      if (!entry) throw new DocumentPathError(`找不到 Test 条目: ${target.id}`);
      source = entry;
    } else if (target.kind === "function" && "externalEnvironmentId" in target) {
      const contract = snapshot.project.projectGraph.externalEnvironments.find(item => item.id === target.externalEnvironmentId)?.functions.find(item => item.id === target.id);
      if (!contract) throw new DocumentPathError(`找不到外部 Function: ${target.id}`);
      source = contract;
    } else {
      const domainId = target.kind === "domain" ? target.id : target.domainId;
      const domain = snapshot.environments.flatMap(environment => environment.domains).find(item => item.id === domainId);
      if (!domain) throw new DocumentPathError(`找不到 Domain: ${domainId}`);
      if (target.kind === "domain") {
        source = { id: domain.id, environmentId: domain.environmentId, name: domain.name, intro: domain.intro, components: domain.components };
      } else {
        const componentId = target.kind === "component" ? target.id : target.componentId;
        const component = domain.components.find(item => item.id === componentId);
        if (!component) throw new DocumentPathError(`找不到 Component: ${componentId}`);
        if (target.kind === "component") source = component;
        else {
          const collection = target.kind === "data" ? component.data : target.kind === "feature" ? component.features : component.functions;
          const entity = collection.find(item => item.id === target.id);
          if (!entity) throw new DocumentPathError(`找不到 ${target.kind} 实体: ${target.id}`);
          source = entity;
        }
      }
    }
  } else if (target.kind === "environment" || target.kind === "project") {
    source = conciseEntity(target, document.content);
  }
  return {
    target,
    entity: target.kind === "project" || target.kind === "component" || target.kind === "data" || target.kind === "feature" || target.kind === "test" || (target.kind === "function" && ("componentId" in target || "externalEnvironmentId" in target))
      ? source
      : conciseEntity(target, source),
  };
}

async function readEntityContextUnlocked(projectKey: string, target: EntityTarget) {
  const snapshot = await loadSuperworkProject({ projectName: projectKey });
  const allDomains = snapshot.environments.flatMap(environment => environment.domains);
  let entity: unknown;
  let domainIds: Set<string>;
  if (target.kind === "project") {
    entity = (await readDocumentUnlocked({ projectKey, kind: "project", id: "project" })).content;
    domainIds = new Set(allDomains.map(domain => domain.id));
  } else if (target.kind === "test") {
    const entry = Object.values(snapshot.testCatalog ?? {}).flat().find(item => item.id === target.id);
    if (!entry) throw new DocumentPathError(`找不到 Test 条目: ${target.id}`);
    entity = entry;
    domainIds = new Set(allDomains.map(domain => domain.id));
  } else if (target.kind === "environment") {
    const environment = snapshot.environments.find(item => item.id === target.id);
    if (!environment) throw new DocumentPathError(`找不到 Environment: ${target.id}`);
    entity = conciseEntity(target, environment);
    domainIds = new Set(environment.domains.map(domain => domain.id));
  } else {
    if (target.kind === "function" && "externalEnvironmentId" in target) {
      const external = snapshot.project.projectGraph.externalEnvironments.find(item => item.id === target.externalEnvironmentId);
      const contract = external?.functions.find(item => item.id === target.id);
      if (!contract) throw new DocumentPathError(`找不到外部 Function: ${target.id}`);
      entity = contract;
      domainIds = new Set(contract.callers.map(caller => caller.domainId));
    } else {
    const domainId = target.kind === "domain" ? target.id : target.domainId;
    const domain = allDomains.find(item => item.id === domainId);
    if (!domain) throw new DocumentPathError(`找不到 Domain: ${domainId}`);
    if (target.kind === "domain") entity = conciseEntity(target, domain);
    else if (target.kind === "component") {
      entity = domain.components.find(item => item.id === target.id);
      if (!entity) throw new DocumentPathError(`找不到 Component: ${target.id}`);
    }
    else {
      const component = "componentId" in target ? domain.components.find(item => item.id === target.componentId) : undefined;
      if (!component) throw new DocumentPathError(`找不到 Component: ${"componentId" in target ? target.componentId : ""}`);
      const collection = target.kind === "data" ? component.data : target.kind === "feature" ? component.features : component.functions;
      entity = collection.find(item => item.id === target.id);
      if (!entity) throw new DocumentPathError(`找不到 ${target.kind} 实体: ${target.id}`);
    }
    domainIds = new Set([domain.id]);
    }
  }

  const functionBindings = (snapshot.project.projectGraph.functions || []).filter(binding => {
    if (target.kind === "function" && binding.functionId !== target.id) return false;
    if (target.kind === "component" && binding.providerComponentId !== target.id && !binding.callers.some(caller => caller.componentId === target.id)) return false;
    if (target.kind === "domain") {
      const components = snapshot.project.projectGraph.components || [];
      const ids = new Set(components.filter(component => component.domainId === target.id).map(component => component.id));
      return binding.providerComponentId ? ids.has(binding.providerComponentId) : binding.callers.some(caller => caller.componentId && ids.has(caller.componentId));
    }
    return true;
  });
  let matchTerms: Set<string>;
  if (target.kind === "function") {
    const fn = entity as { id: string; title?: string; subtitle?: string };
    matchTerms = new Set([fn.id, fn.title, fn.subtitle].filter((term): term is string => Boolean(term)));
  } else {
    matchTerms = new Set<string>(domainIds);
    for (const domain of allDomains) if (domainIds.has(domain.id)) matchTerms.add(domain.name);
  }
  const relevant = (message: string) => [...matchTerms].some(term => term && message.includes(`「${term}」`));
  return {
    entity,
    context: {
      functionBindings,
      diagnostics: {
        errors: snapshot.rootErrors.filter(relevant),
        warnings: snapshot.rootWarnings.filter(relevant),
      },
    },
  };
}

async function applyProjectPatchLocked(
  projectKey: string,
  changes: ProjectPatch[],
) {
  if (!changes.length) throw new DocumentValidationError("补丁 changes 不能为空");
  const documents = new Map<string, DocumentUpdate>();
  const touched: Array<Record<string, unknown>> = [];

  const loadForPatch = async (ref: { kind: DocumentKind; id: string }): Promise<Record<string, unknown>> => {
    const key = `${ref.kind}:${ref.id}`;
    const existing = documents.get(key);
    if (existing) return existing.content as Record<string, unknown>;
    const current = ref.kind === "test" || ref.kind === "environment"
      ? await (async () => {
        const projectDir = await resolveProjectDirectory(projectKey);
        const relativePath = documentRelativePath(ref.kind, ref.id);
        const content = await readRawDocumentIfExists(projectDir, relativePath);
        return content === undefined
          ? { revision: null, relativePath: `.Superwork/${relativePath}`, content: { schemaVersion: 1, id: "test" } }
          : { revision: documentContentRevision(content), relativePath: `.Superwork/${relativePath}`, content };
      })()
      : ref.kind === "project"
      ? await (async () => {
        const projectDir = await resolveProjectDirectory(projectKey);
        const relativePath = documentRelativePath(ref.kind, ref.id);
        const content = await readRawDocument(projectDir, relativePath);
        return { revision: documentContentRevision(content), relativePath: `.Superwork/${relativePath}`, content };
      })()
      : await readDocumentUnlocked({ projectKey, ...ref });
    const update: DocumentUpdate = { projectKey, ...ref, expectedRevision: current.revision, content: current.content };
    documents.set(key, update);
    if (!isRecord(update.content)) throw new DocumentValidationError(`${current.relativePath} 必须是 JSON 对象`);
    return update.content;
  };
  let componentGraphMigrated = false;
  const ensureComponentGraph = async () => {
    if (componentGraphMigrated) return;
    const projectDocument = await loadForPatch({ kind: "project", id: "project" });
    const projectGraph = projectDocument.projectGraph;
    if (!isRecord(projectGraph) || !Array.isArray(projectDocument.environmentIds) || !Array.isArray(projectGraph.domains)) {
      throw new DocumentValidationError("项目文档缺少 Environment、Domain 图索引");
    }
    if (Number(projectDocument.schemaVersion) >= 9 && Array.isArray(projectGraph.components) && Array.isArray(projectGraph.functions)) {
      componentGraphMigrated = true;
      return;
    }
    const domainRecords = new Map<string, Record<string, unknown>>();
    for (const environmentId of projectDocument.environmentIds) {
      if (typeof environmentId !== "string") continue;
      const environment = await loadForPatch({ kind: "environment", id: environmentId });
      const environmentName = typeof environment.name === "string" ? environment.name : environmentId;
      if (!Array.isArray(environment.domainIds)) continue;
      for (const domainId of environment.domainIds) {
        if (typeof domainId !== "string") continue;
        const domain = await loadForPatch({ kind: "domain", id: domainId });
        migrateDomainToComponents(domain, environmentName);
        domainRecords.set(domainId, domain);
      }
    }
    const components: Array<{ id: string; domainId: string; title: string }> = [];
    const functionLinks = new Map<string, { functionId: string; providerComponentId?: string; providerExternalEnvironmentId?: string; callers: Array<{ componentId?: string; externalEnvironmentId?: string }>; bidirectional?: boolean }>();
    for (const [domainId, domain] of domainRecords) {
      const items = Array.isArray(domain.components) ? domain.components.filter(isRecord) : [];
      for (const component of items) {
        const id = typeof component.id === "string" ? component.id : "";
        if (!id) continue;
        components.push({ id, domainId, title: typeof component.title === "string" ? component.title : id });
        for (const fn of Array.isArray(component.functions) ? component.functions.filter(isRecord) : []) {
          if (typeof fn.id !== "string" || !fn.id) continue;
          functionLinks.set(fn.id, { functionId: fn.id, providerComponentId: id, callers: [] });
        }
      }
    }
    for (const oldLink of Array.isArray(projectGraph.interfaces) ? projectGraph.interfaces.filter(isRecord) : []) {
      if (typeof oldLink.interfaceId !== "string") continue;
      const providerDomainId = typeof oldLink.definitionDomainId === "string" ? oldLink.definitionDomainId : "";
      const providerDomain = domainRecords.get(providerDomainId);
      const provider = Array.isArray(providerDomain?.components) ? providerDomain!.components.filter(isRecord).find(component => Array.isArray(component.functions) && component.functions.some(fn => isRecord(fn) && fn.id === oldLink.interfaceId)) : undefined;
      const link = functionLinks.get(oldLink.interfaceId);
      if (!link || !provider || typeof provider.id !== "string") continue;
      link.providerComponentId = provider.id;
      if (oldLink.bidirectional === true) link.bidirectional = true;
      link.callers = (Array.isArray(oldLink.callers) ? oldLink.callers : []).flatMap((caller): Array<{ componentId?: string; externalEnvironmentId?: string }> => {
        if (!isRecord(caller)) return [];
        if (typeof caller.domainId === "string") {
          const callerDomain = domainRecords.get(caller.domainId);
          const component = Array.isArray(callerDomain?.components) ? callerDomain!.components.filter(isRecord)[0] : undefined;
          return component && typeof component.id === "string" ? [{ componentId: component.id }] : [];
        }
        return typeof caller.externalEnvironmentId === "string" ? [{ externalEnvironmentId: caller.externalEnvironmentId }] : [];
      });
    }
    const externalEnvironments = Array.isArray(projectGraph.externalEnvironments) ? projectGraph.externalEnvironments.filter(isRecord) : [];
    for (const external of externalEnvironments) for (const iface of Array.isArray(external.functions) ? external.functions.filter(isRecord) : Array.isArray(external.interfaces) ? external.interfaces.filter(isRecord) : []) {
      if (typeof iface.id !== "string" || !iface.id) continue;
      functionLinks.set(iface.id, {
        functionId: iface.id,
        providerExternalEnvironmentId: String(external.id || ""),
        callers: (Array.isArray(iface.callers) ? iface.callers : []).flatMap(caller => {
          if (!isRecord(caller) || typeof caller.domainId !== "string") return [];
          const callerDomain = domainRecords.get(caller.domainId);
          const component = Array.isArray(callerDomain?.components) ? callerDomain!.components.filter(isRecord)[0] : undefined;
          return component && typeof component.id === "string" ? [{ componentId: component.id }] : [];
        }),
        ...(iface.bidirectional === true ? { bidirectional: true } : {}),
      });
    }
    projectGraph.components = components;
    projectGraph.functions = [...functionLinks.values()];
    delete projectGraph.interfaces;
    projectDocument.schemaVersion = Math.max(9, Number(projectDocument.schemaVersion) || 0);
    componentGraphMigrated = true;
  };

  for (const change of changes) {
    if (change.op === "replace_test_catalog") {
      const testDocument = await loadForPatch({ kind: "test", id: "test" });
      testDocument.testCatalog = structuredClone(change.testCatalog);
      touched.push({ op: change.op, testEntryCount: Object.values(change.testCatalog).reduce((total, entries) => total + (entries?.length ?? 0), 0) });
      continue;
    }

    if (change.op === "set_test_resource_tags") {
      const testDocument = await loadForPatch({ kind: "test", id: "test" });
      const update = documents.get("test:test")!;
      if (update.expectedRevision !== change.expectedRevision) throw new DocumentConflictError("测试目录已被其他操作修改，请刷新后重试", String(update.expectedRevision ?? ""));
      if (!isRecord(testDocument.testCatalog)) throw new DocumentValidationError("测试目录格式无效");
      const entry = Object.values(testDocument.testCatalog).flatMap(items => Array.isArray(items) ? items : []).find(item => isRecord(item) && item.id === change.testId);
      if (!isRecord(entry)) throw new DocumentPathError(`找不到 Test 条目: ${change.testId}`);
      entry.resourceTags = change.resourceTags;
      touched.push({ op: change.op, testId: change.testId, resourceTags: change.resourceTags });
      continue;
    }

    if (change.op === "update_test_execution_settings") {
      const projectDocument = await loadForPatch({ kind: "project", id: "project" });
      const update = documents.get("project:project")!;
      if (update.expectedRevision !== change.expectedRevision) throw new DocumentConflictError("项目设置已被其他操作修改，请刷新后重试", String(update.expectedRevision ?? ""));
      projectDocument.testExecution = change.testExecution;
      projectDocument.schemaVersion = 10;
      touched.push({ op: change.op, testExecution: change.testExecution });
      continue;
    }

    if (change.op === "add_environment") {
      const id = change.environment.id.trim();
      const name = change.environment.name.trim();
      if (!id || !name || /[\\/\0]/u.test(id) || /[\\/\0]/u.test(name) || id === "." || id === ".." || name === "." || name === "..") {
        throw new DocumentValidationError("新增 Environment 的 id 与 name 必须是安全的单层目录名");
      }
      const projectDocument = await loadForPatch({ kind: "project", id: "project" });
      if (!Array.isArray(projectDocument.environmentIds)) throw new DocumentValidationError("项目文档缺少 environmentIds 列表");
      const projectGraph = projectDocument.projectGraph;
      if (!isRecord(projectGraph) || !Array.isArray(projectGraph.environments)) throw new DocumentValidationError("项目文档缺少 projectGraph Environment 列表");
      if (projectDocument.environmentIds.includes(id) || projectGraph.environments.some(item => isRecord(item) && item.id === id)) {
        throw new DocumentValidationError(`Environment「${id}」已经存在`);
      }
      const documentKey = `environment:${id}`;
      if (documents.has(documentKey)) throw new DocumentValidationError(`本批补丁重复操作 Environment「${id}」`);
      projectDocument.environmentIds.push(id);
      projectGraph.environments.push({ id, name });
      documents.set(documentKey, {
        projectKey,
        kind: "environment",
        id,
        expectedRevision: null,
        content: {
          id,
          name,
          file: `environments/${id}.json`,
          introduction: change.environment.introduction,
          deploymentConfigs: change.environment.deploymentConfigs,
          domainIds: [],
        },
      });
      touched.push({ op: change.op, environmentId: id });
      continue;
    }

    if (change.op === "remove_environment") {
      const environment = await loadForPatch({ kind: "environment", id: change.environmentId });
      if (!Array.isArray(environment.domainIds) || environment.domainIds.length) {
        throw new DocumentValidationError(`Environment「${change.environmentId}」必须为空才能删除`);
      }
      const projectDocument = await loadForPatch({ kind: "project", id: "project" });
      const projectGraph = projectDocument.projectGraph;
      if (!Array.isArray(projectDocument.environmentIds) || !isRecord(projectGraph) || !Array.isArray(projectGraph.environments)) {
        throw new DocumentValidationError("项目文档缺少 Environment 索引");
      }
      if (!projectDocument.environmentIds.includes(change.environmentId)
        || !projectGraph.environments.some(item => isRecord(item) && item.id === change.environmentId)) {
        throw new DocumentValidationError(`Environment「${change.environmentId}」的项目索引关系不一致`);
      }
      projectDocument.environmentIds = projectDocument.environmentIds.filter(id => id !== change.environmentId);
      projectGraph.environments = projectGraph.environments.filter(item => !isRecord(item) || item.id !== change.environmentId);
      const update = documents.get(`environment:${change.environmentId}`);
      if (!update) throw new DocumentValidationError(`找不到 Environment 文档更新记录「${change.environmentId}」`);
      update.remove = true;
      update.content = null;
      touched.push({ op: change.op, environmentId: change.environmentId });
      continue;
    }

    if (change.op === "move_domain") {
      const domain = await loadForPatch({ kind: "domain", id: change.domainId });
      const oldEnvironmentId = typeof domain.environmentId === "string" ? domain.environmentId : "";
      if (!oldEnvironmentId || oldEnvironmentId === change.environmentId) throw new DocumentValidationError(`Domain「${change.domainId}」已在目标 Environment 或归属无效`);
      const oldEnvironment = await loadForPatch({ kind: "environment", id: oldEnvironmentId });
      const nextEnvironment = await loadForPatch({ kind: "environment", id: change.environmentId });
      const projectDocument = await loadForPatch({ kind: "project", id: "project" });
      const projectGraph = projectDocument.projectGraph;
      if (!Array.isArray(oldEnvironment.domainIds) || !Array.isArray(nextEnvironment.domainIds)) throw new DocumentValidationError("Environment 缺少 domainIds 列表");
      if (!projectGraph || !isRecord(projectGraph) || !Array.isArray(projectGraph.domains)) throw new DocumentValidationError("项目文档缺少 projectGraph Domain 列表");
      if (!oldEnvironment.domainIds.includes(change.domainId) || nextEnvironment.domainIds.includes(change.domainId)) throw new DocumentValidationError(`Domain「${change.domainId}」的 Environment 文档关系不一致`);
      oldEnvironment.domainIds = oldEnvironment.domainIds.filter(id => id !== change.domainId);
      nextEnvironment.domainIds.push(change.domainId);
      domain.environmentId = change.environmentId;
      const graphDomain = projectGraph.domains.find(item => isRecord(item) && item.id === change.domainId);
      if (!isRecord(graphDomain) || graphDomain.environmentId !== oldEnvironmentId) throw new DocumentValidationError(`Domain「${change.domainId}」的项目图归属不一致`);
      graphDomain.environmentId = change.environmentId;
      touched.push({ op: change.op, domainId: change.domainId, fromEnvironmentId: oldEnvironmentId, toEnvironmentId: change.environmentId });
      continue;
    }

    if (change.op === "set_external_environments") {
      const projectDocument = await loadForPatch({ kind: "project", id: "project" });
      const projectGraph = projectDocument.projectGraph;
      if (!isRecord(projectGraph) || !Array.isArray(projectGraph.environments)) {
        throw new DocumentValidationError("项目文档缺少 projectGraph Environment 列表");
      }
      const seen = new Set<string>();
      for (const external of change.externalEnvironments) {
        const id = external.id.trim();
        const name = external.name.trim();
        if (!id || !name || /[\\/\0]/u.test(id) || id === "." || id === "..") {
          throw new DocumentValidationError("外部 Environment 的 id 和 name 必须是非空的安全名称");
        }
        if (seen.has(id)) throw new DocumentValidationError(`外部 Environment ID「${id}」重复`);
        if ((projectGraph.environments as unknown[]).some(item => isRecord(item) && item.id === id)) {
          throw new DocumentValidationError(`外部 Environment ID「${id}」与项目内部 Environment 冲突`);
        }
        if (external.provider) {
          const projectKey = external.provider.projectKey.trim();
          const environmentId = external.provider.environmentId.trim();
          if (!projectKey || !environmentId || /[\\/\0]/u.test(projectKey) || projectKey === "." || projectKey === ".." || /[\\/\0]/u.test(environmentId) || environmentId === "." || environmentId === "..") {
            throw new DocumentValidationError(`外部 Environment「${id}」的 provider projectKey/environmentId 必须是非空安全引用`);
          }
        }
        seen.add(id);
      }
      projectGraph.externalEnvironments = change.externalEnvironments.map(item => ({
        id: item.id.trim(),
        name: item.name.trim(),
        functions: item.functions,
        ...(item.provider ? { provider: { projectKey: item.provider.projectKey.trim(), environmentId: item.provider.environmentId.trim() } } : {}),
      }));
      touched.push({ op: change.op, externalEnvironmentIds: [...seen] });
      continue;
    }

    if (change.op === "set_callback_relations") {
      const projectDocument = await loadForPatch({ kind: "project", id: "project" });
      const projectGraph = projectDocument.projectGraph;
      if (!isRecord(projectGraph) || !Array.isArray(projectGraph.domains)) throw new DocumentValidationError("项目文档缺少 projectGraph.domains 列表");
      const domains = new Map((projectGraph.domains as unknown[]).filter(isRecord).map(domain => [String(domain.id), domain]));
      const ids = new Set<string>();
      const domainPairs = new Set<string>();
      for (const relation of change.callbackRelations) {
        const id = relation.id.trim();
        const callbacks = relation.callbacks.map(callback => callback.trim());
        if (!id || ids.has(id)) throw new DocumentValidationError(`回调关系 ID「${id || "（空）"}」为空或重复`);
        ids.add(id);
        if (!callbacks.length || callbacks.some(callback => !callback)) throw new DocumentValidationError(`回调关系「${id}」必须列出实际回调名称`);
        const [firstDomainId, secondDomainId] = relation.domainIds;
        const from = domains.get(firstDomainId);
        const to = domains.get(secondDomainId);
        if (!from || !to) throw new DocumentValidationError(`回调关系「${id}」引用了不存在的 Domain`);
        if (firstDomainId === secondDomainId) throw new DocumentValidationError(`回调关系「${id}」不能连接 Domain 自身`);
        if (from.environmentId !== to.environmentId) throw new DocumentValidationError(`回调关系「${id}」必须位于同一个 Environment`);
        const pair = [firstDomainId, secondDomainId].sort().join("\0");
        if (domainPairs.has(pair)) throw new DocumentValidationError(`Domain「${firstDomainId}」与「${secondDomainId}」只能有一条回调关系，请合并其回调名称`);
        domainPairs.add(pair);
      }
      projectGraph.callbackRelations = change.callbackRelations.map(relation => ({
        id: relation.id.trim(),
        domainIds: [...relation.domainIds] as [string, string],
        callbacks: relation.callbacks.map(callback => callback.trim()),
      }));
      touched.push({ op: change.op, callbackRelationIds: [...ids] });
      continue;
    }

    if (change.op === "upsert_workflow") {
      const project = await loadForPatch({ kind: "project", id: "project" });
      const guides = project.workflows ??= [];
      if (!Array.isArray(guides)) throw new DocumentValidationError("workflows 必须是数组");
      const index = guides.findIndex(item => item.id === change.workflow.id);
      if (index < 0) guides.push(change.workflow);
      else guides[index] = change.workflow;
      touched.push({ op: change.op, workflowId: change.workflow.id });
      continue;
    }
    if (change.op === "set_field") {
      if (change.target.kind === "component" || change.target.kind === "data" || change.target.kind === "feature" || (change.target.kind === "function" && !("externalEnvironmentId" in change.target))) {
        await ensureComponentGraph();
      }
      const ref = documentRefForTarget(change.target);
      const content = await loadForPatch(ref);
      let entity: Record<string, unknown>;
      if (change.target.kind === "environment") entity = content;
      else if (change.target.kind === "domain") entity = content;
      else if (change.target.kind === "project") entity = content;
      else if (change.target.kind === "test") entity = targetRecord(content, change.target);
      else entity = targetRecord(content, change.target);
      if (!allowedFields(change.target).has(change.field)) {
        throw new DocumentValidationError(`不允许修改 ${change.target.kind} 的字段 ${change.field}`);
      }
      if (change.target.kind === "component" && change.field === "intro"
        && (typeof change.value !== "string" || !change.value.trim())) {
        throw new DocumentValidationError("Component 简介不能为空");
      }
      if (change.target.kind === "project" && change.field === "id"
        && (typeof change.value !== "string" || !/^(?:\d{3}-[a-z0-9][a-z0-9._-]*|[ABI]\d{2}-[A-Za-z0-9][A-Za-z0-9._-]*)$/u.test(change.value))) {
        throw new DocumentValidationError("项目 ID 必须符合编号项目目录名格式");
      }
      if (change.value === null) delete entity[change.field];
      else entity[change.field] = change.value;
      if (change.target.kind === "environment" && change.field === "deploymentConfigs") delete entity.dependencies;
      touched.push({ op: change.op, target: change.target, field: change.field });
      continue;
    }

    if (change.op === "set_entity_item_fields") {
      await ensureComponentGraph();
      const domain = await loadForPatch({ kind: "domain", id: change.domainId });
      if (domain.id !== change.domainId) throw new DocumentPathError(`Domain ID 不匹配: ${change.domainId}`);
      const collectionName = change.entityKind === "data" ? "data" : change.entityKind === "feature" ? "features" : "functions";
      const components = Array.isArray(domain.components) ? domain.components.filter(isRecord) : [];
      if (!components.length) throw new DocumentValidationError("Domain 缺少 components 列表");
      const candidateComponents = change.componentId ? components.filter(component => component.id === change.componentId) : components;
      const matches = candidateComponents.flatMap(component => Array.isArray(component[collectionName])
        ? (component[collectionName] as unknown[]).filter(item => isRecord(item) && item.id === change.entityId)
        : []);
      const entity = matches.length === 1 ? matches[0] : undefined;
      if (!isRecord(entity)) throw new DocumentPathError(`找不到 ${change.entityKind} 实体: ${change.entityId}`);
      const expectedCollection = change.entityKind === "data" ? "fields" : change.entityKind === "feature" ? "sections" : "operations";
      if (change.collection !== expectedCollection) {
        throw new DocumentValidationError(`${change.entityKind} 的子项集合必须为 ${expectedCollection}`);
      }
      const items = entity[change.collection];
      if (!Array.isArray(items)) throw new DocumentValidationError(`${change.entityKind}「${change.entityId}」缺少 ${change.collection} 列表`);
      const keyField = change.collection === "sections" ? "title" : "name";
      const childMatches = items.filter(item => isRecord(item) && item[keyField] === change.itemKey);
      if (childMatches.length !== 1) throw new DocumentPathError(`${change.collection} 子项「${change.itemKey}」必须唯一匹配，实际匹配 ${childMatches.length} 项`);
      const allowedItemFields = change.collection === "fields"
        ? new Set(["name", "type", "required", "description"])
        : change.collection === "sections"
          ? new Set(["title", "contentMarkdown"])
          : new Set(["name", "input", "output", "description", "inputExample", "outputExample"]);
      const changedFields = Object.keys(change.changes);
      if (!changedFields.length || changedFields.some(field => !allowedItemFields.has(field))) {
        throw new DocumentValidationError(`${change.collection} 子项补丁字段为空或不受支持`);
      }
      Object.assign(childMatches[0] as object, change.changes);
      touched.push({ op: change.op, entityKind: change.entityKind, domainId: change.domainId, entityId: change.entityId, collection: change.collection, itemKey: change.itemKey, fields: changedFields });
      continue;
    }

    if (change.op === "add_domain") {
      if (!isRecord(change.domain)) throw new DocumentValidationError("新增 Domain 必须包含 Domain 文档");
      const domainId = typeof change.domain.id === "string" ? change.domain.id.trim() : "";
      const domainName = typeof change.domain.name === "string" ? change.domain.name.trim() : "";
      if (!domainId || !domainName || /[\\/\0]/u.test(domainId) || /[\\/\0]/u.test(domainName) || domainId === "." || domainId === ".." || domainName === "." || domainName === "..") {
        throw new DocumentValidationError("新增 Domain 的 id 与 name 必须是安全的单层目录名");
      }
      if (change.domain.environmentId !== change.environmentId || !Array.isArray(change.domain.components)) {
        throw new DocumentValidationError("新增 Domain 必须指定正确的 environmentId，并包含 components 数组");
      }
      if (!/^#[0-9a-f]{6}$/i.test(change.accent)) throw new DocumentValidationError("Domain accent 必须是六位十六进制颜色");
      const domainKey = `domain:${domainId}`;
      if (documents.has(domainKey)) throw new DocumentValidationError(`本批补丁重复操作 Domain「${domainId}」`);
      const environment = await loadForPatch({ kind: "environment", id: change.environmentId });
      const projectDocument = await loadForPatch({ kind: "project", id: "project" });
      if (!Array.isArray(environment.domainIds)) throw new DocumentValidationError(`Environment「${change.environmentId}」缺少 domainIds 列表`);
      const projectGraph = projectDocument.projectGraph;
      if (!isRecord(projectGraph) || !Array.isArray(projectGraph.domains)) throw new DocumentValidationError("项目文档缺少 projectGraph.domains 列表");
      if (environment.domainIds.includes(domainId) || (projectGraph.domains as unknown[]).some(item => isRecord(item) && item.id === domainId)) {
        throw new DocumentValidationError(`Domain「${domainId}」已经存在`);
      }
      environment.domainIds.push(domainId);
      (projectGraph.domains as unknown[]).push({ id: domainId, environmentId: change.environmentId, name: domainName, accent: change.accent });
      if (Array.isArray(projectGraph.components)) for (const component of change.domain.components.filter(isRecord)) projectGraph.components.push({ id: component.id, domainId, title: component.title });
      documents.set(domainKey, { projectKey, kind: "domain", id: domainId, expectedRevision: null, content: change.domain });
      touched.push({ op: change.op, domainId, environmentId: change.environmentId });
      continue;
    }

    if (change.op === "remove_domain") {
      const domain = await loadForPatch({ kind: "domain", id: change.domainId });
      const environmentId = typeof domain.environmentId === "string" ? domain.environmentId : "";
      const environment = await loadForPatch({ kind: "environment", id: environmentId });
      migrateDomainToComponents(domain, typeof environment.name === "string" ? environment.name : environmentId);
      if (!Array.isArray(domain.components)) {
        throw new DocumentValidationError(`Domain「${change.domainId}」文档格式无效`);
      }
      if (domain.components.length) {
        throw new DocumentValidationError(`Domain「${change.domainId}」仍包含 Component；请先迁移或删除 Component`);
      }
      const projectDocument = await loadForPatch({ kind: "project", id: "project" });
      if (!Array.isArray(environment.domainIds)) throw new DocumentValidationError(`Environment「${environmentId}」缺少 domainIds 列表`);
      const projectGraph = projectDocument.projectGraph;
      if (!isRecord(projectGraph) || !Array.isArray(projectGraph.domains)) {
        throw new DocumentValidationError("项目文档缺少 Domain 图索引");
      }
      const callbackReferenced = Array.isArray(projectGraph.callbackRelations) && (projectGraph.callbackRelations as unknown[]).some(item => isRecord(item)
        && Array.isArray(item.domainIds) && item.domainIds.includes(change.domainId));
      if (callbackReferenced) throw new DocumentValidationError(`Domain「${change.domainId}」仍被项目图回调关系引用`);
      environment.domainIds = environment.domainIds.filter(id => id !== change.domainId);
      projectGraph.domains = (projectGraph.domains as unknown[]).filter(item => !isRecord(item) || item.id !== change.domainId);
      const update = documents.get(`domain:${change.domainId}`);
      if (!update) throw new DocumentValidationError(`找不到 Domain 文档更新记录「${change.domainId}」`);
      update.remove = true;
      update.content = null;
      touched.push({ op: change.op, domainId: change.domainId, environmentId });
      continue;
    }

    if (change.op === "upsert_component" || change.op === "remove_component" || change.op === "upsert_component_entity" || change.op === "remove_component_entity") {
      await ensureComponentGraph();
      const domain = await loadForPatch({ kind: "domain", id: change.domainId });
      const environment = await loadForPatch({ kind: "environment", id: String(domain.environmentId || "") });
      const components = migrateDomainToComponents(domain, typeof environment.name === "string" ? environment.name : String(domain.environmentId || ""));
      domain.components = components;
      const projectDocument = await loadForPatch({ kind: "project", id: "project" });
      const projectGraph = projectDocument.projectGraph;
      if (!isRecord(projectGraph) || !Array.isArray(projectGraph.components) || !Array.isArray(projectGraph.functions)) throw new DocumentValidationError("项目图缺少 Component 或 Function 关系集合");
      if (change.op === "upsert_component") {
        const componentId = change.component.id.trim();
        const title = change.component.title.trim();
        if (!componentId || !title || /[\\/\0]/u.test(componentId) || componentId === "." || componentId === "..") throw new DocumentValidationError("Component id 与 title 必须是有效非空值");
        const intro = change.component.intro.trim();
        if (!intro) throw new DocumentValidationError("Component 简介不能为空");
        const sourceDirectory = validateComponentSourceDirectory(change.component.sourceDirectory);
        const existing = components.find(item => item.id === componentId);
        if (!existing && (projectGraph.components as unknown[]).some(item => isRecord(item) && item.id === componentId)) throw new DocumentValidationError(`Component ID「${componentId}」已经存在`);
        const next = { id: componentId, title, intro, sourceDirectory, data: Array.isArray(existing?.data) ? existing.data : [], features: Array.isArray(existing?.features) ? existing.features : [], functions: Array.isArray(existing?.functions) ? existing.functions : [] };
        const index = components.indexOf(existing!);
        if (existing && index >= 0) components[index] = next;
        else components.push(next);
        const graphComponents = projectGraph.components as unknown[];
        const graphIndex = graphComponents.findIndex(item => isRecord(item) && item.id === componentId);
        const graphRecord = { id: componentId, domainId: change.domainId, title };
        if (graphIndex < 0) graphComponents.push(graphRecord); else graphComponents[graphIndex] = graphRecord;
        touched.push({ op: change.op, domainId: change.domainId, componentId });
        continue;
      }
      const componentId = change.componentId;
      const component = components.find(item => item.id === componentId);
      if (!component) throw new DocumentPathError(`找不到 Component: ${componentId}`);
      if (change.op === "remove_component") {
        if (["data", "features", "functions"].some(key => Array.isArray(component[key]) && (component[key] as unknown[]).length)) throw new DocumentValidationError(`Component「${componentId}」仍包含实体，先迁移或删除 Data、Feature、Function`);
        if ((projectGraph.functions as unknown[]).some(item => isRecord(item) && (item.providerComponentId === componentId || (Array.isArray(item.callers) && item.callers.some(caller => isRecord(caller) && caller.componentId === componentId))))) throw new DocumentValidationError(`Component「${componentId}」仍被 Function 关系引用`);
        domain.components = components.filter(item => item.id !== componentId);
        projectGraph.components = (projectGraph.components as unknown[]).filter(item => !isRecord(item) || item.id !== componentId);
        touched.push({ op: change.op, domainId: change.domainId, componentId });
        continue;
      }
      const collectionName = change.entityKind === "data" ? "data" : change.entityKind === "feature" ? "features" : "functions";
      const collection = component[collectionName];
      if (!Array.isArray(collection)) throw new DocumentValidationError(`Component「${componentId}」缺少 ${collectionName} 列表`);
      if (change.op === "upsert_component_entity") {
        if (!isRecord(change.entity) || typeof change.entity.id !== "string" || !change.entity.id.trim()) throw new DocumentValidationError("Component 实体必须包含非空稳定 ID");
        const entity = change.entity;
        const entityId = String(entity.id).trim();
        const duplicate = components.some(other => other !== component && ["data", "features", "functions"].some(key => Array.isArray(other[key]) && (other[key] as unknown[]).some(item => isRecord(item) && item.id === entityId)));
        if (duplicate) throw new DocumentValidationError(`实体 ID「${entityId}」已归属其他 Component`);
        const index = collection.findIndex(item => isRecord(item) && item.id === entityId);
        if (index < 0) collection.push(entity); else collection[index] = entity;
        if (change.entityKind === "function") {
          if (!change.functionBinding) throw new DocumentValidationError("写入 Function 必须同时提供 functionBinding");
          const links = projectGraph.functions as unknown[];
          const binding = { functionId: entityId, providerComponentId: componentId, callers: change.functionBinding.callers, ...(change.functionBinding.bidirectional ? { bidirectional: true } : {}) };
          const graphIndex = links.findIndex(item => isRecord(item) && item.functionId === entityId);
          if (graphIndex < 0) links.push(binding); else links[graphIndex] = binding;
        }
        touched.push({ op: change.op, domainId: change.domainId, componentId, entityKind: change.entityKind, entityId });
        continue;
      }
      const entityIndex = collection.findIndex(item => isRecord(item) && item.id === change.entityId);
      if (entityIndex < 0) throw new DocumentPathError(`找不到 ${change.entityKind} 实体: ${change.entityId}`);
      collection.splice(entityIndex, 1);
      if (change.entityKind === "function") projectGraph.functions = (projectGraph.functions as unknown[]).filter(item => !isRecord(item) || item.functionId !== change.entityId);
      touched.push({ op: change.op, domainId: change.domainId, componentId, entityKind: change.entityKind, entityId: change.entityId });
      continue;
    }

    const domainRef = { kind: "domain" as const, id: change.domainId };
    const domainDocument = await loadForPatch(domainRef);
    if (domainDocument.id !== change.domainId) throw new DocumentPathError(`Domain 文档 ID 不匹配: ${change.domainId}`);
    const domain = domainDocument;
    const collectionName = change.entityKind === "data" ? "data" : "features";
    if (!Array.isArray(domain[collectionName])) throw new DocumentValidationError(`Domain 缺少 ${collectionName} 列表`);
    const collection = domain[collectionName] as unknown[];

    if (change.op === "upsert_entity") {
      if (!isRecord(change.entity) || typeof change.entity.id !== "string" || !change.entity.id) {
        throw new DocumentValidationError("新增或替换实体必须包含非空稳定 id");
      }
      const entity = change.entity;
      const entityId = entity.id;
      const entityIndex = collection.findIndex(item => isRecord(item) && item.id === entityId);
      if (entityIndex < 0) collection.push(entity);
      else collection[entityIndex] = entity;
      touched.push({ op: change.op, entityKind: change.entityKind, domainId: change.domainId, entityId });
      continue;
    }

    const entityIndex = collection.findIndex(item => isRecord(item) && item.id === change.entityId);
    if (entityIndex < 0) throw new DocumentPathError(`找不到 ${change.entityKind} 实体: ${change.entityId}`);
    collection.splice(entityIndex, 1);
    touched.push({ op: change.op, entityKind: change.entityKind, domainId: change.domainId, entityId: change.entityId });
  }

  const updates = [...documents.values()];
  const updated = await applyUpdatesLocked(updates);
  const snapshot = await loadSuperworkProject({ projectName: projectKey });
  return {
    applied: touched,
    updated: updated.map(({ kind, id }) => ({ kind, id })),
    diagnostics: { errors: snapshot.rootErrors, warnings: snapshot.rootWarnings },
  };
}

async function applyUpdatesLocked(updates: DocumentUpdate[]): Promise<DocumentUpdateResult[]> {
  if (updates.length === 0) throw new DocumentValidationError("更新列表不能为空");
  const projectKeys = new Set(updates.map(item => item.projectKey));
  if (projectKeys.size !== 1) throw new DocumentValidationError("批量更新必须针对同一项目");
  const projectKey = updates[0].projectKey;
  const projectDir = await resolveProjectDirectory(projectKey);

  for (const update of updates) {
    const relativePath = documentRelativePath(update.kind, update.id);
    const current = await readRawDocumentIfExists(projectDir, relativePath);
    if (update.expectedRevision === null) {
      if (current !== undefined) {
        throw new DocumentConflictError(
          `文档已存在，不能按创建操作覆盖: ${relativePath}`,
          documentContentRevision(current),
        );
      }
      continue;
    }
    if (current === undefined) {
      throw new DocumentConflictError(`文档已不存在，请重新读取项目后再更新: ${relativePath}`, "missing");
    }
    const currentRevision = documentContentRevision(current);
    if (currentRevision !== update.expectedRevision) {
      throw new DocumentConflictError(
        `文档修订冲突: ${relativePath}（请先重新读取后再写入）`,
        currentRevision,
      );
    }
    if (!update.remove) assertDocumentIdentity(update.kind, update.id, update.content);
  }

  try {
    await validateUpdatedProject(projectKey, updates);
  } catch (error) {
    if (
      error instanceof DocumentConflictError
      || error instanceof DocumentPathError
      || error instanceof DocumentValidationError
      || error instanceof DocumentCommitError
    ) {
      throw error;
    }
    throw new DocumentValidationError(error instanceof Error ? error.message : String(error));
  }

  const staged: StagedDocumentWrite[] = [];
  try {
    for (const update of updates) {
      const relativePath = documentRelativePath(update.kind, update.id);
      staged.push(update.remove
        ? await prepareStagedDocumentDelete(projectDir, relativePath)
        : await prepareStagedDocumentWrite(projectDir, relativePath, update.content));
    }
    await commitStagedDocumentWrites(staged);
  } catch (error) {
    for (const item of staged) if (item.temp) await cleanupStagedDocumentWrite(item.temp);
    if (error instanceof DocumentCommitError || error instanceof DocumentPathError) throw error;
    throw new DocumentCommitError(
      `批量文档提交失败：${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }

  return updates.map(update => ({
    projectKey,
    kind: update.kind,
    id: update.id,
    relativePath: `.Superwork/${documentRelativePath(update.kind, update.id)}`,
    revision: update.remove ? "deleted" : documentContentRevision(update.content),
  }));
}

export async function listProjectsForMcp(root?: string) {
  const local = await listLocalProjects(root);
  if (root) return local;
  const localIds = new Set(local.map(project => project.id));
  const repositories = new Set<string>();
  const [remote, projects] = await Promise.all([
    discoverGitHubProjects(),
    Promise.all(local.map(async project => {
      const origin = await resolveProjectDirectory(project.id).then(localGitHubOrigin, () => undefined);
      if (origin) repositories.add((origin.owner + "/" + origin.name).toLowerCase());
      return { ...project, folders: origin ? projectFolders(origin.name) : project.folders, source: "local" as const };
    })),
  ]);
  const available = remote.flatMap(({ id, name, repository }) => {
    const slug = repository.owner + "/" + repository.name;
    if (repositories.has(slug.toLowerCase())) return [];
    return [{ id: localIds.has(id) ? slug : id, name, folders: projectFolders(repository.name), source: "remote" as const }];
  });
  return [...projects, ...available].sort((a, b) => a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id));
}

/**
 * UI/API project snapshot reader. Shares the project-level queue with MCP writes so
 * callers never observe a mid-batch document set. Returns only SuperworkProjectData.
 */
export async function loadQueuedSuperworkProject(projectKey: string): Promise<SuperworkProjectData> {
  return enqueueProjectOp(projectKey, () => loadSuperworkProject({ projectName: projectKey }));
}

export async function readDocument(options: {
  projectKey: string;
  kind: DocumentKind;
  id: string;
}): Promise<DocumentRevision> {
  return enqueueProjectOp(options.projectKey, () => readDocumentUnlocked(options));
}

export async function readProjectSnapshot(projectKey: string): Promise<SuperworkProjectData & { documents: DocumentRevision[] }> {
  return enqueueProjectOp(projectKey, () => readProjectSnapshotUnlocked(projectKey));
}

export async function readProjectMap(projectKey: string, options: { scope?: ProjectMapScope; includeGraph?: boolean; includeDiagnostics?: boolean; includeTestCatalog?: boolean } = {}) {
  return enqueueProjectOp(projectKey, () => readProjectMapUnlocked(projectKey, options));
}

export async function readProjectTests(projectKey: string, options: {
  group?: "components" | "functions" | "features" | "domains" | "environments" | "project";
  environmentId?: string;
  domainId?: string;
  functionId?: string;
  offset?: number;
  limit?: number;
} = {}) {
  return enqueueProjectOp(projectKey, async () => {
    const snapshot = await loadSuperworkProject({ projectName: projectKey });
    const groups = options.group ? [options.group] : ["components", "functions", "features", "domains", "environments", "project"] as const;
    if (snapshot.testCatalogError) throw new DocumentValidationError(snapshot.testCatalogError);
    const entries = groups.flatMap(group => (snapshot.testCatalog?.[group] ?? []).map(entry => ({ ...entry, group })));
    const domainById = new Map(snapshot.environments.flatMap(environment => environment.domains.map(domain => [domain.id, domain] as const)));
    const functionDomainById = new Map(snapshot.environments.flatMap(environment => environment.domains.flatMap(domain => domain.components.flatMap(component => component.functions.map(item => [item.id, domain.id] as const)))));
    const filtered = entries.filter(entry => {
      const targets = entry.targets;
      if (entry.owner) {
        const owner = entry.owner;
        if ("externalEnvironmentId" in owner) {
          const external = snapshot.project.projectGraph.externalEnvironments.find(item => item.id === owner.externalEnvironmentId);
          const callers = external?.functions.find(item => item.id === owner.id)?.callers ?? [];
          return (!options.environmentId || callers.some(caller => domainById.get(caller.domainId)?.environmentId === options.environmentId))
            && (!options.domainId || callers.some(caller => caller.domainId === options.domainId))
            && (!options.functionId || owner.id === options.functionId);
        }
        return (!options.environmentId || domainById.get(owner.domainId)?.environmentId === options.environmentId)
          && (!options.domainId || owner.domainId === options.domainId)
        && (!options.functionId || (owner.kind === "function" && owner.id === options.functionId));
      }
      const targetDomainId = (target: typeof targets[number]) => target.kind === "domain" ? target.id
        : target.kind === "function" ? functionDomainById.get(target.id) : undefined;
      return (!options.environmentId || targets.some(target => target.kind === "environment" && target.id === options.environmentId
        || (targetDomainId(target) && domainById.get(targetDomainId(target)!)?.environmentId === options.environmentId)))
        && (!options.domainId || targets.some(target => targetDomainId(target) === options.domainId))
        && (!options.functionId || targets.some(target => target.kind === "function" && target.id === options.functionId));
    });
    const offset = options.offset ?? 0;
    const limit = options.limit ?? 50;
    return { total: filtered.length, offset, limit, tests: filtered.slice(offset, offset + limit) };
  });
}

export async function readEntity(projectKey: string, target: EntityTarget) {
  return enqueueProjectOp(projectKey, () => readEntityUnlocked(projectKey, target));
}

export async function readEntityContext(projectKey: string, target: EntityTarget) {
  return enqueueProjectOp(projectKey, () => readEntityContextUnlocked(projectKey, target));
}

export async function applyProjectPatch(
  projectKey: string,
  changes: ProjectPatch[],
) {
  return enqueueProjectOp(projectKey, () => applyProjectPatchLocked(projectKey, changes));
}

function assertSafeRecordId(value: string, label: string): void {
  if (!value.trim() || value === "." || value === ".." || /[\\/\0]/u.test(value)) {
    throw new DocumentValidationError(`${label} 必须是非空且不包含路径分隔符的 ID`);
  }
}

async function initializeProjectDocumentsLocked(input: ProjectInitialization) {
  const projectDir = await resolveInitializationDirectory(input.projectKey);
  const target = path.join(projectDir, ".Superwork");
  try {
    await lstat(target);
    throw new DocumentConflictError(`项目「${input.projectKey}」已经存在 .Superwork 文档，拒绝覆盖`, "already-initialized");
  } catch (error) {
    if (error instanceof DocumentConflictError) throw error;
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
  }

  if (!input.environments.length) throw new DocumentValidationError("初始化至少需要一个 Environment");
  const environmentIds = new Set<string>();
  const environmentNames = new Set<string>();
  const domainIds = new Set<string>();
  const graphEnvironments: Array<{ id: string; name: string }> = [];
  const graphDomains: Array<{ id: string; environmentId: string; name: string; accent: string }> = [];
  const environmentDocuments: Array<Record<string, unknown>> = [];
  const domainDocuments: Array<Record<string, unknown>> = [];

  for (const environment of input.environments) {
    assertSafeRecordId(environment.id, "Environment ID");
    if (environmentIds.has(environment.id)) throw new DocumentValidationError(`Environment ID「${environment.id}」重复`);
    if ([...environmentNames].some(name => name.toLocaleLowerCase() === environment.name.toLocaleLowerCase())) throw new DocumentValidationError(`Environment 名称「${environment.name}」重复或仅大小写不同`);
    if (!environment.name.trim() || environment.name.startsWith(".") || environment.name === ".." || /[\\/\0]/u.test(environment.name)) throw new DocumentValidationError(`Environment 名称「${environment.name}」不适合作为目录名称`);
    environmentIds.add(environment.id);
    environmentNames.add(environment.name);
    graphEnvironments.push({ id: environment.id, name: environment.name });
    const localDomainIds: string[] = [];
    const localDomainNames = new Set<string>();
    for (const domain of environment.domains) {
      assertSafeRecordId(domain.id, "Domain ID");
      if (domainIds.has(domain.id)) throw new DocumentValidationError(`Domain ID「${domain.id}」重复`);
      if ([...localDomainNames].some(name => name.toLocaleLowerCase() === domain.name.toLocaleLowerCase())) throw new DocumentValidationError(`Environment「${environment.name}」中的 Domain 名称「${domain.name}」重复或仅大小写不同`);
      if (!domain.name.trim() || domain.name.startsWith(".") || domain.name === ".." || /[\\/\0]/u.test(domain.name)) throw new DocumentValidationError(`Domain 名称「${domain.name}」不适合作为目录名称`);
      if (!/^#[0-9a-f]{6}$/iu.test(domain.accent)) throw new DocumentValidationError(`Domain「${domain.id}」的 accent 必须是六位十六进制颜色`);
      domainIds.add(domain.id);
      localDomainNames.add(domain.name);
      localDomainIds.push(domain.id);
      graphDomains.push({ id: domain.id, environmentId: environment.id, name: domain.name, accent: domain.accent });
      domainDocuments.push({ id: domain.id, environmentId: environment.id, name: domain.name, intro: domain.intro, components: [] });
    }
    environmentDocuments.push({
      id: environment.id,
      name: environment.name,
      file: `.Superwork/environments/${environment.id}.json`,
      introduction: environment.introduction,
      deploymentConfigs: environment.deploymentConfigs,
      domainIds: localDomainIds,
    });
  }

  const externalEnvironments = input.externalEnvironments ?? [];
  const externalIds = new Set<string>();
  for (const external of externalEnvironments) {
    assertSafeRecordId(external.id, "外部 Environment ID");
    if (!external.name.trim()) throw new DocumentValidationError("外部 Environment 名称不能为空");
    if (externalIds.has(external.id) || environmentIds.has(external.id)) throw new DocumentValidationError(`Environment ID「${external.id}」重复`);
    externalIds.add(external.id);
  }

  const projectDocument = {
    schemaVersion: 10,
    id: path.basename(projectDir),
    name: input.name,
    purposeMarkdown: input.purposeMarkdown,
    startupInstructionsMarkdown: input.startupInstructionsMarkdown,
    testExecution: { maxParallelTests: 4, timeoutMs: 900_000 },
    workflows: [],
    environmentIds: [...environmentIds],
    projectGraph: {
      environments: graphEnvironments,
      externalEnvironments: externalEnvironments.map(item => ({ ...item, functions: [] })),
      domains: graphDomains,
      components: [],
      functions: [],
      callbackRelations: [],
    },
  };
  const tempName = `.superwork-init-${randomUUID()}`;
  const tempRoot = path.join(projectDir, tempName);
  const tempData = path.join(tempRoot, ".Superwork");
  try {
    await mkdir(path.join(tempData, "environments"), { recursive: true });
    await mkdir(path.join(tempData, "domains"), { recursive: true });
    await writeFile(path.join(tempData, "project.json"), `${JSON.stringify(projectDocument, null, 2)}\n`, { flag: "wx" });
    await writeFile(path.join(tempData, "roadmap.json"), `${JSON.stringify(emptyRoadmapDocument(), null, 2)}\n`, { flag: "wx" });
    for (const environment of environmentDocuments) {
      await writeFile(path.join(tempData, "environments", `${environment.id}.json`), `${JSON.stringify(environment, null, 2)}\n`, { flag: "wx" });
    }
    for (const domain of domainDocuments) {
      await writeFile(path.join(tempData, "domains", `${String(domain.id)}.json`), `${JSON.stringify(domain, null, 2)}\n`, { flag: "wx" });
    }

    // Component source paths are added when a project documents its first owned source area.
    const snapshot = await loadSuperworkProject({ root: tempRoot, includeSourceLineCounts: false });
    if (snapshot.rootErrors.length) throw new DocumentValidationError(`初始化文档未通过 Backend 校验：${snapshot.rootErrors.join("；")}`);
    await rename(tempData, target);
    const projectKey = (await listLocalProjects()).find(item => [...item.folders, path.basename(item.id)].join("/") === input.projectKey)?.id;
    if (!projectKey) throw new DocumentValidationError("初始化后项目未被发现");
    const committed = await loadSuperworkProject({ projectName: projectKey, includeSourceLineCounts: false });
    return {
      projectKey,
      created: [".Superwork/project.json", ".Superwork/roadmap.json", ...environmentDocuments.map(item => String(item.file)), ...domainDocuments.map(item => `.Superwork/domains/${String(item.id)}.json`)],
      diagnostics: { errors: committed.rootErrors.length, warnings: committed.rootWarnings.length },
    };
  } catch (error) {
    if (error instanceof DocumentValidationError || error instanceof DocumentPathError || error instanceof DocumentConflictError) throw error;
    throw new DocumentCommitError(`初始化 Superwork 项目失败：${error instanceof Error ? error.message : String(error)}`, error);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

export async function initializeProjectDocuments(input: ProjectInitialization) {
  return enqueueProjectOp(input.projectKey, () => initializeProjectDocumentsLocked(input));
}

export async function updateDocuments(updates: DocumentUpdate[]): Promise<DocumentUpdateResult[]> {
  if (updates.length === 0) throw new DocumentValidationError("更新列表不能为空");
  const projectKey = updates[0].projectKey;
  return enqueueProjectOp(projectKey, () => applyUpdatesLocked(updates));
}

export async function updateDocument(update: DocumentUpdate): Promise<DocumentUpdateResult> {
  const [result] = await updateDocuments([update]);
  return result;
}
