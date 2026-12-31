import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { discoverSuites } from "../TestEvidence/acceptance";
import { unfinishedTests, listProjectTestRuns, readCurrentProjectTestStatus, readProjectTestRun, resolveTestReview, runProjectTests, selectCurrentTestStatus, selectProjectTestRunDetails, summarizeNonPassingTestCases } from "./testRunService";
import { resolveProjectDirectory, loadSuperworkProject } from "../../ProjectData/ProjectStorage/localWorkspaceData";
import { testScopeIds } from "../../ProjectData/ProjectStorage/testCatalogSelection";

const testScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project") }).strict(),
  z.object({ kind: z.literal("environment"), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("domain"), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("component"), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("function"), id: z.string().min(1) }).strict(),
]);

function textResult(payload: unknown, isError = false) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }], isError };
}

function toolError(error: unknown) {
  return textResult({ error: error instanceof Error ? error.message : String(error), code: "INTERNAL_ERROR" }, true);
}

export function registerProjectValidationTestTools(
  server: McpServer,
  resolveRoadmapTestIds: (projectKey: string, scope: { kind: "task" | "milestone"; id: string }) => Promise<string[]>,
): void {
  server.registerTool("discover_test_suites", {
    description: "只读发现项目根和 Environment 的 npm test 入口，不执行、不自动登记。",
    inputSchema: z.object({ projectKey: z.string().trim().min(1) }).strict(),
  }, async ({ projectKey }) => {
    try {
      const root = await resolveProjectDirectory(projectKey);
      return textResult({ candidates: await discoverSuites(root, await loadSuperworkProject({ root, includeSourceLineCounts: false })) });
    } catch (error) { return toolError(error); }
  });
  server.registerTool(
    "query_test_results",
    {
      title: "查询测试结果",
      description: "current 默认列异常，includePassed 展开通过项。list 查历史，run 需 runId，testId 加 includeRaw 分页读日志。",
      inputSchema: z.object({
        projectKey: z.string().trim().min(1),
        includePassed: z.boolean().optional(),
        mode: z.enum(["current", "list", "run"]).default("current"),
        target: testScopeSchema.optional(),
        runId: z.string().min(16).optional(),
        testId: z.string().min(1).optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(50).optional(),
        includeRaw: z.boolean().optional(),
      }).strict().superRefine((v, ctx) => {
        if (v.mode === "run" && !v.runId) ctx.addIssue({ code: "custom", message: "run 模式必须提供 runId", path: ["runId"] });
        if (v.mode !== "run" && (v.runId || v.testId || v.includeRaw !== undefined)) ctx.addIssue({ code: "custom", message: "runId、testId 和 includeRaw 仅用于 run 模式", path: ["mode"] });
        if (v.mode !== "current" && (v.target || v.includePassed !== undefined)) ctx.addIssue({ code: "custom", message: "target、includePassed 仅用于 current 模式", path: ["target"] });
        if (v.includeRaw && !v.testId) ctx.addIssue({ code: "custom", message: "读取原始输出时必须指定 testId", path: ["testId"] });
      }),
    },
    async ({ projectKey, mode, includePassed, target, runId, testId, offset, limit, includeRaw }) => {
      try {
        if (mode === "list") {
          const runs = await listProjectTestRuns(projectKey, (limit ?? 10) + 1, offset ?? 0);
          const page = runs.slice(0, limit ?? 10);
          return textResult({
            runs: page.map(({ runId, scope, commit, state, complete, summary, startedAt }) => ({
              runId, commit, state, complete, summary, startedAt,
              scope: scope.kind === "tests" ? { kind: "tests", count: scope.ids.length } : scope,
            })),
            offset: offset ?? 0,
            nextOffset: runs.length > page.length ? (offset ?? 0) + page.length : null,
          });
        }
        if (mode === "run") {
          const report = await readProjectTestRun(projectKey, runId!);
          return textResult(selectProjectTestRunDetails(report, { testId, offset, limit, includeRaw, logOffset: includeRaw ? offset : undefined, logLimit: includeRaw ? limit : undefined }));
        }
        const status = await readCurrentProjectTestStatus(projectKey);
        const targetIds = target && target.kind !== "project"
          ? testScopeIds(await loadSuperworkProject({ projectName: projectKey, includeSourceLineCounts: false }), target)
          : undefined;
        const page = selectCurrentTestStatus(status, { targetIds, offset, limit, compact: true, includePassed });
        return textResult(page);
      } catch (error) { return toolError(error); }
    },
  );

  server.registerTool(
    "run_project_tests",
    {
      title: "执行项目测试",
      description: "三选一：testIds 指定测试，selection 为 all 或 unfinished，target 按层级执行。unfinished 仅跑未测、过期及失败项，已有待复核证据返回原 Run ID。仅返回汇总和异常。",
      inputSchema: z.object({
        projectKey: z.string().trim().min(1),
        testIds: z.array(z.string().trim().min(1)).min(1).optional(),
        selection: z.enum(["all", "unfinished"]).optional(),
        target: z.union([testScopeSchema,
          z.object({kind: z.literal("task"), id: z.string().min(1)}).strict(),
          z.object({kind: z.literal("milestone"), id: z.string().min(1)}).strict(),
        ]).optional(),
      }).strict().refine(input => [input.testIds, input.selection, input.target].filter(Boolean).length === 1,
        "必须且只能指定 testIds、selection 或 target 之一"),
    },
    async ({ projectKey, testIds, selection, target }) => {
      try {
        const current = selection === "unfinished" ? await unfinishedTests(projectKey) : undefined;
        const pendingReviews = current?.pendingReviews ?? [];
        const ids = current?.ids ?? testIds;
        if (ids?.length === 0) {
          return textResult({ runId: null, executed: 0, state: current?.state, summary: current?.summary, pendingReviews, exceptions: [] });
        }
        const selectedTargetIds = target && (target.kind === "task" || target.kind === "milestone")
          ? await resolveRoadmapTestIds(projectKey, target)
          : undefined;
        const report = await runProjectTests(projectKey, target ?? (ids
          ? { kind: "tests", ids: [...new Set(ids)] } : { kind: "project" }), {}, selectedTargetIds);
        return textResult({
          executed: report.cases.length,
          pendingReviews,
          exceptions: report.cases.filter(item => item.state !== "passed")
            .map(({ testId, state }) => ({ testId, state })),
          runId: report.runId,
          scope: report.scope.kind === "tests" ? { kind: "tests", count: report.scope.ids.length } : report.scope,
          commit: report.commit,
          state: report.state,
          complete: report.complete,
          summary: report.summary,
          ...summarizeNonPassingTestCases(report.cases),
        });
      } catch (error) { return toolError(error); }
    },
  );

  server.registerTool(
    "resolve_test_review",
    {
      title: "提交测试语义审查结论",
      description: "提交待审测试项的接受或拒绝结论及依据。",
      inputSchema: z.object({
        projectKey: z.string().trim().min(1), runId: z.string().min(16), testId: z.string().min(1),
        decision: z.enum(["accepted", "rejected"]), rationale: z.string().min(1), evidence: z.string().min(1),
      }).strict(),
    },
    async input => {
      try {
        const testCase = await resolveTestReview(input);
        return textResult({ testCase: { testId: testCase.testId, state: testCase.state, review: testCase.review } });
      }
      catch (error) { return toolError(error); }
    },
  );
}
