import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  DocumentConflictError,
  DocumentPathError,
  DocumentValidationError,
  applyProjectPatch,
  initializeProjectDocuments,
  listProjectsForMcp,
  readDocument,
  readEntity,
  readEntityContext,
  readProjectMap,
  readProjectTests,
  type ProjectMapScope,
  type EntityTarget,
  type ProjectPatch,
} from "./documentWriteService";
import { readTaskContext, recordedRelations } from "./agentContext";
import { loadSuperworkProject } from "../ProjectStorage/localWorkspaceData";
import { readProjectRoadmap, RoadmapError } from "../VersionManagement/roadmapService";
import { decisionSources, findProjectWork, projectSearchTypes, searchProject } from "./projectSearch";

const entityTargetSchema = z.union([
  z.object({ kind: z.literal("project"), id: z.literal("project") }),
  z.object({ kind: z.literal("test"), id: z.string().min(1) }),
  z.object({ kind: z.literal("environment"), id: z.string().min(1) }),
  z.object({ kind: z.literal("domain"), id: z.string().min(1) }),
  z.object({ kind: z.literal("component"), domainId: z.string().min(1), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("data"), domainId: z.string().min(1), componentId: z.string().min(1), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("feature"), domainId: z.string().min(1), componentId: z.string().min(1), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("function"), domainId: z.string().min(1), componentId: z.string().min(1), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("function"), externalEnvironmentId: z.string().min(1), id: z.string().min(1) }).strict(),
]).refine(value => !("domainId" in value && "externalEnvironmentId" in value), { message: "Function 必须只指定一个归属位置" });
const functionCallerSchema = z.object({
  componentId: z.string().min(1).optional(),
  externalEnvironmentId: z.string().min(1).optional(),
}).strict().refine(value => Boolean(value.componentId) !== Boolean(value.externalEnvironmentId), {
  message: "每个 Function 调用方必须且只能填写 componentId 或 externalEnvironmentId",
});
const deploymentConfigSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  platform: z.string().trim().min(1).max(100),
  architecture: z.string().trim().min(1).max(100),
  runtimeRequirements: z.array(z.string().trim().min(1)).max(100),
  setupMarkdown: z.string(),
  launchMarkdown: z.string(),
}).strict();
const patchSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("upsert_workflow"), workflow: z.object({
    id: z.string().trim().min(1), title: z.string().trim().min(1), descriptionMarkdown: z.string().trim().min(1),
  }).strict() }).strict(),
  z.object({ op: z.literal("set_field"), target: entityTargetSchema, field: z.string().min(1), value: z.unknown().describe("字段值；传 null 会移除该字段") }),
  z.object({ op: z.literal("set_test_resource_tags"), testId: z.string().trim().min(1), resourceTags: z.array(z.string().trim().min(1).max(100)).max(32), expectedRevision: z.string().min(1) }).strict(),
  z.object({ op: z.literal("update_test_execution_settings"), testExecution: z.object({ maxParallelTests: z.number().int().min(1).max(16), timeoutMs: z.number().int().min(1_000).max(7_200_000) }).strict(), expectedRevision: z.string().min(1) }).strict(),
  z.object({ op: z.literal("replace_test_catalog"), testCatalog: z.object({
    components: z.array(z.unknown()).optional(), functions: z.array(z.unknown()), features: z.array(z.unknown()).optional(), domains: z.array(z.unknown()), environments: z.array(z.unknown()), project: z.array(z.unknown()),
  }).strict() }).strict(),
  z.object({
    op: z.literal("set_entity_item_fields"),
    domainId: z.string().min(1),
    entityKind: z.enum(["data", "feature", "function"]),
    componentId: z.string().min(1).optional(),
    entityId: z.string().min(1),
    collection: z.enum(["fields", "sections", "operations"]),
    itemKey: z.string().min(1),
    changes: z.record(z.string(), z.unknown()).refine(value => Object.keys(value).length > 0),
  }).strict(),
  z.object({
    op: z.literal("set_external_environments"),
    externalEnvironments: z.array(z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      functions: z.array(z.unknown()),
      provider: z.object({ projectKey: z.string().min(1), environmentId: z.string().min(1) }).strict().optional(),
    }).strict()),
  }),
  z.object({
    op: z.literal("set_callback_relations"),
    callbackRelations: z.array(z.object({
      id: z.string().min(1),
      domainIds: z.tuple([z.string().min(1), z.string().min(1)]),
      callbacks: z.array(z.string().min(1)).min(1),
    }).strict()),
  }),
  z.object({
    op: z.literal("add_environment"),
    environment: z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      introduction: z.string().min(1),
      deploymentConfigs: z.array(deploymentConfigSchema).max(100),
    }).strict(),
  }).strict(),
  z.object({ op: z.literal("remove_environment"), environmentId: z.string().min(1) }).strict(),
  z.object({ op: z.literal("move_domain"), domainId: z.string().min(1), environmentId: z.string().min(1) }).strict(),
  z.object({ op: z.literal("add_domain"), environmentId: z.string().min(1), domain: z.unknown(), accent: z.string().min(1) }),
  z.object({ op: z.literal("remove_domain"), domainId: z.string().min(1) }),
  z.object({ op: z.literal("upsert_component"), domainId: z.string().min(1), component: z.object({ id: z.string().min(1), title: z.string().min(1), sourceDirectory: z.string().min(1), intro: z.string().trim().min(1).describe("必填的 Component 简介") }).strict() }).strict(),
  z.object({ op: z.literal("remove_component"), domainId: z.string().min(1), componentId: z.string().min(1) }).strict(),
  z.object({ op: z.literal("upsert_component_entity"), domainId: z.string().min(1), componentId: z.string().min(1), entityKind: z.enum(["data", "feature", "function"]), entity: z.unknown(), functionBinding: z.object({ callers: z.array(functionCallerSchema), bidirectional: z.boolean().optional() }).strict().optional() }).strict(),
  z.object({ op: z.literal("remove_component_entity"), domainId: z.string().min(1), componentId: z.string().min(1), entityKind: z.enum(["data", "feature", "function"]), entityId: z.string().min(1) }).strict(),
  z.object({
    op: z.literal("upsert_entity"),
    domainId: z.string().min(1),
    entityKind: z.enum(["data", "feature"]),
    entity: z.unknown(),
  }),
  z.object({
    op: z.literal("remove_entity"),
    domainId: z.string().min(1),
    entityKind: z.enum(["data", "feature"]),
    entityId: z.string().min(1),
  }),
]);
const projectMapScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("environment"), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("domain"), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("component"), id: z.string().min(1) }).strict(),
]);
const projectSearchScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("environment"), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("domain"), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("component"), id: z.string().min(1) }).strict(),
]);
const projectInitializationSchema = z.object({
  projectKey: z.string().trim().min(1).max(200).describe("已存在的项目目录名"),
  name: z.string().trim().min(1).max(200),
  purposeMarkdown: z.string().trim().min(1),
  startupInstructionsMarkdown: z.string().trim().min(1),
  environments: z.array(z.object({
    id: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(100),
    introduction: z.string().trim().min(1),
    deploymentConfigs: z.array(deploymentConfigSchema).max(100),
    domains: z.array(z.object({
      id: z.string().trim().min(1).max(100),
      name: z.string().trim().min(1).max(100),
      intro: z.string().trim().min(1),
      accent: z.string().regex(/^#[0-9a-f]{6}$/iu),
    }).strict()).max(100),
  }).strict()).min(1).max(50),
  externalEnvironments: z.array(z.object({ id: z.string().trim().min(1).max(100), name: z.string().trim().min(1).max(200) }).strict()).max(100).optional(),
}).strict();

function textResult(payload: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    isError,
  };
}

function toolError(error: unknown) {
  if (error instanceof RoadmapError || error instanceof DocumentConflictError) {
    return textResult(
      {
        error: error.message,
        code: error.code,
      },
      true,
    );
  }
  if (error instanceof DocumentValidationError || error instanceof DocumentPathError) {
    return textResult({ error: error.message, code: error.code }, true);
  }
  return textResult({ error: error instanceof Error ? error.message : String(error), code: "INTERNAL_ERROR" }, true);
}

export function registerSuperworkMcpTools(server: McpServer): void {
  const projectKeySchema = z.string().trim().min(1);
  const id = z.string().trim().min(1);
  const offsetSchema = z.number().int().nonnegative().optional();
  const limitSchema = z.number().int().min(1).max(100).optional();
  server.registerTool("query_tasks", {
    description: "taskId 查详情，query 搜任务与文档，否则分页列任务，可按 milestoneId 筛选。证据从最新一条开始。",
    inputSchema: z.object({
      projectKey: projectKeySchema, taskId: id.optional(), query: z.string().trim().min(1).max(500).optional(),
      milestoneId: id.optional(), offset: offsetSchema, limit: limitSchema,
      include: z.array(z.enum(["documents", "tests", "evidence"])).max(3).optional(),
      evidenceOffset: offsetSchema, evidenceLimit: limitSchema,
    }).strict(),
  }, async ({ projectKey, taskId, query, milestoneId, offset, limit, include, evidenceOffset, evidenceLimit }) => {
    try {
      if ([taskId, query, milestoneId].filter(Boolean).length > 1) throw new RoadmapError("taskId、query、milestoneId 互斥");
      if (taskId && (offset !== undefined || limit !== undefined)) throw new RoadmapError("taskId 不接受 offset、limit");
      if (include && !taskId) throw new RoadmapError("include 需要 taskId");
      if ((evidenceOffset !== undefined || evidenceLimit !== undefined) && !include?.includes("evidence"))
        throw new RoadmapError("证据分页需要 include evidence");
      if (taskId) return textResult(await readTaskContext(projectKey, taskId, include, evidenceOffset, evidenceLimit));
      if (query) return textResult(await findProjectWork(projectKey, query, offset, limit));
      const { document } = await readProjectRoadmap(projectKey, { localOnly: true });
      const tasks = document.launchPlans.current.tasks.filter(t => !milestoneId || t.milestoneIds.includes(milestoneId));
      const start = offset ?? 0;
      const end = start + (limit ?? 20);
      return textResult({ total: tasks.length, offset: start, nextOffset: end < tasks.length ? end : null,
        tasks: tasks.slice(start, end).map(({ id, title, status, milestoneIds }) => ({ id, title, status, milestoneIds })) });
    } catch (error) { return toolError(error); }
  });

  server.registerTool("read_document_relations", {
    title: "查询文档关系",
    description: "查询显式任务引用和 Component 之间的 Function 调用方向。Feature 的绑定仅表示所属 Component 的关系。depth 为查询跳数，默认 1。",
    inputSchema: z.object({ projectKey: projectKeySchema, depth: z.number().int().min(1).max(5).default(1),
      target: z.union([
        z.object({ kind: z.literal("domain"), id }).strict(),
        z.object({ kind: z.literal("component"), domainId: id, id }).strict(),
        z.object({ kind: z.enum(["feature", "function"]), domainId: id, componentId: id, id }).strict(),
        z.object({ kind: z.literal("function"), domainId: id, componentId: id, id }).strict(),
        z.object({ kind: z.literal("function"), externalEnvironmentId: id, id }).strict(),
      ]),
    }).strict(),
  }, async ({ projectKey, target, depth }) => {
    try {
      const snapshot = await loadSuperworkProject({ projectName: projectKey, includeSourceLineCounts: false });
      const { document } = await readProjectRoadmap(projectKey, { localOnly: true });
      return textResult(recordedRelations(snapshot, document, target, depth));
    } catch (error) { return toolError(error); }
  });

  server.registerTool("query_decision_sources", {
    title: "查证设计决策",
    description: "按问题关键词或实体 ID 查当前文档和本地版本计划原文。区分提议、历史决定和当前约定，缺少理由时明确说明。",
    inputSchema: z.object({ projectKey: projectKeySchema, query: z.string().trim().min(1).max(500),
      offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(20).default(5) }).strict(),
  }, async ({ projectKey, query, offset, limit }) => {
    try { return textResult(await decisionSources(projectKey, query, offset, limit)); }
    catch (error) { return toolError(error); }
  });

  server.registerTool(
    "initialize_project_documents",
    {
      title: "初始化 Superwork 项目文档",
      description: "为已有源码目录原子创建项目、环境、域与空路线图，拒绝覆盖。",
      inputSchema: projectInitializationSchema,
    },
    async (input) => {
      try {
        return textResult(await initializeProjectDocuments(input));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "list_projects",
    {
      title: "列出 Superwork 项目",
      description: "分页列本地和 GitHub 账号拥有的 Superwork 项目，同一仓库优先本地。",
      inputSchema: z.object({ offset: offsetSchema, limit: limitSchema }).strict(),
    },
    async ({ offset = 0, limit = 50 }) => {
      try {
        const projects = await listProjectsForMcp();
        return textResult({ projects: projects.slice(offset, offset + limit), nextOffset: offset + limit < projects.length ? offset + limit : null });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "read_project_map",
    {
      title: "读取项目索引",
      description: "读取 Environment、Domain、Component、Data、Feature 与 Function 索引；源码目录归 Component。默认不含测试目录和关系图。scope 可限定 Environment、Domain 或 Component；测试目录、关系图及诊断明细通过显式选项请求。",
      inputSchema: z.object({
        projectKey: z.string().min(1).describe("项目目录 ID，例如 B01-Superwork"),
        scope: projectMapScopeSchema.optional(),
        includeGraph: z.boolean().optional(),
        includeDiagnostics: z.boolean().optional(),
        includeTestCatalog: z.boolean().optional(),
      }).strict(),
    },
    async ({ projectKey, scope, includeGraph, includeDiagnostics, includeTestCatalog }) => {
      try {
        return textResult(await readProjectMap(projectKey, {
          scope: scope as ProjectMapScope | undefined,
          includeGraph: includeGraph === true,
          includeDiagnostics: includeDiagnostics === true,
          includeTestCatalog: includeTestCatalog === true,
        }));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "read_project_tests",
    {
      title: "分页读取项目测试条目",
      description: "按 ID 在 read_entity 中读取单条测试；可按 Component、Function、Feature、Environment、Domain 或项目分组筛选并分页列出。",
      inputSchema: z.object({
        projectKey: z.string().min(1),
        group: z.enum(["components", "functions", "features", "domains", "environments", "project"]).optional(),
        environmentId: z.string().min(1).optional(),
        domainId: z.string().min(1).optional(),
        functionId: z.string().min(1).optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }).strict(),
    },
    async ({ projectKey, ...options }) => {
      try {
        const page = await readProjectTests(projectKey, options);
        const document = await readDocument({ projectKey, kind: "test", id: "test" });
        return textResult({ ...page, nextOffset: page.offset + page.limit < page.total ? page.offset + page.limit : null,
          revision: document.revision,
          tests: page.tests.map(({ id, title, owner, resourceTags, group }) => ({ id, title, owner, resourceTags: resourceTags ?? [], group })) });
      }
      catch (error) { return toolError(error); }
    },
  );

  server.registerTool(
    "read_entity",
    {
      title: "读取一个项目实体",
      description: "按 ID 读原文。项目默认给指南目录，workflowIds 选正文或 includeFull 全读。",
      inputSchema: z.object({
        projectKey: z.string().min(1),
        target: entityTargetSchema,
        includeContext: z.boolean().optional(),
        includeFull: z.boolean().optional(),
        workflowIds: z.array(id).min(1).optional(),
      }).strict(),
    },
    async ({ projectKey, target, includeContext, includeFull, workflowIds }) => {
      try {
        if (workflowIds && (includeFull || target.kind !== "project")) throw new DocumentValidationError("workflowIds 仅适用于项目且与 includeFull 互斥");
        const response = includeContext || (target.kind === "project" && includeFull)
          ? await readEntityContext(projectKey, target)
          : await readEntity(projectKey, target);
        const context = includeContext && "context" in response ? response.context : undefined;
        const revision = target.kind === "project" || target.kind === "test"
          ? (await readDocument({ projectKey, kind: target.kind, id: target.kind === "project" ? "project" : "test" })).revision
          : undefined;
        if (target.kind !== "project" || includeFull) return textResult({ entity: response.entity, revision, context });
        const { id, name, purposeMarkdown, testExecution, workflows = [] } = response.entity as import("../ProjectStorage/localWorkspaceContract").SuperworkProjectData["project"];
        return textResult({ entity: { id, name, purposeMarkdown, testExecution,
          workflowIndex: workflows.map(({ id, title }) => ({ id, title })), revision,
          workflows: workflowIds && workflows.filter(w => workflowIds.includes(w.id)),
          missingWorkflowIds: workflowIds?.filter(id => !workflows.some(w => w.id === id)),
        }, context });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "apply_project_patch",
    {
      title: "应用项目文档补丁",
      description: "批量补丁项目文档；Backend 校验、原子写入并同步接口绑定。",
      inputSchema: z.object({
        projectKey: z.string().min(1),
        changes: z.array(patchSchema).min(1).max(100),
      }).strict(),
    },
    async ({ projectKey, changes }) => {
      try {
        const result = await applyProjectPatch(
          projectKey,
          changes as ProjectPatch[],
        );
        return textResult({
          ok: true,
          changed: result.updated,
          operations: result.applied.length,
          diagnostics: { errors: result.diagnostics.errors.length, warnings: result.diagnostics.warnings.length },
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "search_project",
    {
      title: "搜索项目文档",
      description: "以关键词和语义检索项目文档及计划；范围可筛选，返回有限摘录。源码正文按需读取，搜索不请求 GitHub。",
      inputSchema: z.object({
        projectKey: z.string().min(1).describe("项目目录 ID，例如 B01-Superwork"),
        query: z.string().trim().min(1).max(500).describe("中文或英文自然语言、实体 ID、方法名或源码路径，最多 500 字符"),
        types: z.array(z.enum(projectSearchTypes)).max(projectSearchTypes.length).optional().describe("可选实体类型过滤"),
        scope: projectSearchScopeSchema.optional().describe("可选的 Environment 或 Domain 范围"),
        planScope: z.enum(["all", "roadmap", "current", "published"]).optional().describe("计划范围；published 只查本地已有 Tag Roadmap 快照"),
        offset: offsetSchema,
        limit: z.number().int().min(1).max(20).default(8).describe("返回条数，默认 8，最多 20"),
      }).strict(),
    },
    async (request) => {
      try {
        return textResult(await searchProject(request));
      } catch (error) {
        return toolError(error);
      }
    },
  );


}
