import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { applyProjectRoadmapPatch, listGitHubLaunchVersions, listEarlierGitHubLaunchVersions, listPreviousGitHubLaunchVersion, publishProjectRelease, RoadmapError, readGitHubLaunchPlan, readProjectRoadmap } from "../../ProjectData/VersionManagement/roadmapService";
import { projectMilestoneSchema, launchPlanTaskSchema, launchPlanSchema, roadmapReadOptionsSchema, versionsReadOptionsSchema } from "../../ProjectData/VersionManagement/roadmapContract";
import { resolveRoadmapTestIds } from "../../ProjectData/VersionManagement/roadmapTestSelection";
import { resolveProjectDirectory } from "../../ProjectData/ProjectStorage/localWorkspaceData";
import { runGit } from "../../ProjectData/ProjectStorage/gitRunner";
import type { TestRunReport } from "../../ProjectValidation/TestRunner/testRunContract";
const projectsSavingCheckpoint = new Set<string>();

type RoadmapAcceptanceGate = (projectKey: string, scope: { kind: "project" } | { kind: "milestone"; id: string }, selectedIds?: string[]) => Promise<TestRunReport>;
type RoadmapTaskAcceptanceGate = (projectKey: string, taskId: string, selectedIds: string[]) => Promise<TestRunReport>;

export async function completeTaskWithTestReport(projectKey: string, taskId: string, report: TestRunReport) {
  const { document } = await readProjectRoadmap(projectKey, { localOnly: true });
  const task = document.launchPlans.current.tasks.find(item => item.id === taskId);
  if (!task) throw new RoadmapError(`找不到任务：${taskId}`, "NOT_FOUND");
  if (task.status === "completed") throw new RoadmapError("任务已完成");
  if (report.scope.kind !== "task" || report.scope.id !== taskId) throw new RoadmapError("测试报告范围与当前任务不一致");
  if (!report.complete || report.state !== "passed" || report.summary.total < 1
    || report.summary.passed !== report.summary.total || report.summary.failed || report.summary.review || report.summary.untested) {
    throw new RoadmapError("任务测试未全部通过，任务保持未完成");
  }
  await applyProjectRoadmapPatch(projectKey, [
    { op: "set_task_status", taskId, status: "completed" },
  ], { allowTaskCompletion: true, taskCompletionEvidence: `任务测试全部通过。Run ID ${report.runId}` });
  return { taskId, status: "completed" as const, runId: report.runId, summary: report.summary };
}

const taskFieldsSchema = launchPlanTaskSchema.omit({ id: true }).partial().strict().refine(value => Object.keys(value).length > 0, "fields 不能为空");
const milestoneFieldsSchema = projectMilestoneSchema.omit({ id: true }).partial().strict().refine(value => Object.keys(value).length > 0, "fields 不能为空");
const roadmapEntityOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("repair_document"), document: z.unknown().describe("仅单项修复，提交完整 Roadmap，服务端校验结构与引用") }).strict(),
  z.object({ op: z.literal("update_plan"), fields: z.object({
    tag: launchPlanSchema.shape.tag, summary: launchPlanSchema.shape.summary.optional(),
    overview: z.string().optional(), milestoneIds: launchPlanSchema.shape.milestoneIds.optional(),
  }).strict().refine(fields => Object.keys(fields).length > 0, "fields 不能为空") }).strict(),
  z.object({ op: z.literal("add_task"), task: launchPlanTaskSchema }).strict(),
  z.object({ op: z.literal("reorder_tasks"), taskIds: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ op: z.literal("update_task"), taskId: z.string().min(1), fields: taskFieldsSchema }).strict(),
  z.object({ op: z.literal("set_task_status"), taskId: z.string().min(1), status: z.enum(["planned", "in_progress", "completed"]) }).strict(),
  z.object({ op: z.literal("append_task_evidence"), taskId: z.string().min(1), evidence: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ op: z.literal("merge_tasks"), sourceTaskIds: z.array(z.string().min(1)).min(2), targetTask: launchPlanTaskSchema }).strict(),
  z.object({ op: z.literal("remove_task"), taskId: z.string().min(1) }).strict(),
  z.object({ op: z.literal("add_milestone"), milestone: projectMilestoneSchema }).strict(),
  z.object({ op: z.literal("update_milestone"), milestoneId: z.string().min(1), fields: milestoneFieldsSchema }).strict(),
  z.object({ op: z.literal("remove_milestone"), milestoneId: z.string().min(1) }).strict(),
]);

function result(value: unknown, isError = false) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], isError };
}

function errorResult(error: unknown) {
  if (error instanceof RoadmapError) return result({ error: error.message, code: error.code }, true);
  return result({ error: error instanceof Error ? error.message : String(error), code: "INTERNAL_ERROR" }, true);
}

export function registerProjectRoadmapMcpTools(server: McpServer, dependencies: {
  runAcceptanceGate?: RoadmapAcceptanceGate;
  runTaskAcceptanceGate?: RoadmapTaskAcceptanceGate;
} = {}): void {
  server.registerTool("publish_project_release", {
    title: "发布当前版本",
    description: "用户要求发布时，验收当前本地候选提交并推送当前 Plan 的 GitHub Tag。远端核对通过后推进本地小版本并清理已归档的完成记录。",
    inputSchema: z.object({ projectKey: z.string().min(1) }).strict(),
  }, async ({ projectKey }) => {
    if (projectsSavingCheckpoint.has(projectKey)) return errorResult(new RoadmapError("项目正在执行 Git 保存操作"));
    projectsSavingCheckpoint.add(projectKey);
      try {
        if (!dependencies.runAcceptanceGate) throw new RoadmapError("发布需要由 MCP 应用组合层提供项目验收服务");
        const report = await dependencies.runAcceptanceGate(projectKey, { kind: "project" });
        return result(await publishProjectRelease(projectKey, report));
      }
    catch (error) { return errorResult(error); }
    finally { projectsSavingCheckpoint.delete(projectKey); }
  });
  server.registerTool(
    "complete_project_milestone",
    {
      title: "测试并保存已完成里程碑",
      description: "关联任务完成且 Domain 本机测试通过后，将项目工作区改动以里程碑名称提交，并推送核对 GitHub 存档点。",
      inputSchema: z.object({ projectKey: z.string().min(1), milestoneId: z.string().min(1) }).strict(),
    },
    async ({ projectKey, milestoneId }) => {
      if (projectsSavingCheckpoint.has(projectKey)) return errorResult(new RoadmapError("项目正在保存里程碑存档点"));
      projectsSavingCheckpoint.add(projectKey);
      let previousStatus: "current" | "planned" | "paused" | undefined;
      let createdCommit = "";
      let projectDir = "";
      try {
        const { document } = await readProjectRoadmap(projectKey, { localOnly: true });
        const milestone = document.roadmap.milestones.find(item => item.id === milestoneId);
        if (!milestone) throw new RoadmapError(`找不到里程碑：${milestoneId}`, "NOT_FOUND");
        if (milestone.status === "completed") throw new RoadmapError("里程碑已完成，返工后可再次保存");
        const tasks = document.launchPlans.current.tasks.filter(task => task.milestoneIds.includes(milestoneId));
        if (!tasks.length || tasks.some(task => task.status !== "completed")) throw new RoadmapError("必须先完成里程碑的所有任务");
        projectDir = await resolveProjectDirectory(projectKey);
        const branch = (await runGit(projectDir, ["branch", "--show-current"])).stdout.trim();
        if (!branch) throw new RoadmapError("无法确定当前 Git 分支");
        if (!dependencies.runAcceptanceGate) throw new RoadmapError("里程碑验收需要由 MCP 应用组合层提供测试服务");
        const selectedIds = await resolveRoadmapTestIds(projectKey, { kind: "milestone", id: milestoneId });
        const report = await dependencies.runAcceptanceGate(projectKey, { kind: "milestone", id: milestoneId }, selectedIds);
        if (report.state !== "passed") {
          return result({ error: "里程碑本机验收未全部通过", runId: report.runId, summary: report.summary }, true);
        }
        await applyProjectRoadmapPatch(projectKey, [
          { op: "update_milestone", milestoneId, fields: { status: "completed" } },
        ], { allowCompletion: true, completionEvidence: `里程碑本机验收通过。Run ID ${report.runId}` });
        previousStatus = milestone.status;
        await runGit(projectDir, ["add", "-A", "--", "."]);
        await runGit(projectDir, ["commit", "-m", milestone.title]);
        const commit = (await runGit(projectDir, ["rev-parse", "HEAD"])).stdout.trim();
        createdCommit = commit;
        await runGit(projectDir, ["push", "--no-follow-tags", "origin", `HEAD:refs/heads/${branch}`]);
        const remote = (await runGit(projectDir, ["ls-remote", "--exit-code", "origin", `refs/heads/${branch}`])).stdout.trim().split(/\s+/u)[0];
        if (remote !== commit) throw new RoadmapError("GitHub 分支未指向本次里程碑提交");
        return result({ milestoneId, status: "completed", runId: report.runId, summary: report.summary, commit, branch });
      } catch (error) {
        const rollbackErrors = [];
        if (createdCommit && projectDir) {
          try {
            const head = (await runGit(projectDir, ["rev-parse", "HEAD"])).stdout.trim();
            if (head === createdCommit) await runGit(projectDir, ["reset", "--soft", "HEAD^"]);
          } catch (rollbackError) { rollbackErrors.push(rollbackError instanceof Error ? rollbackError.message : String(rollbackError)); }
        }
        if (previousStatus && projectDir) {
          try {
            await applyProjectRoadmapPatch(projectKey, [{ op: "update_milestone", milestoneId, fields: { status: previousStatus } }]);
            await runGit(projectDir, ["add", "--", ".Superwork/roadmap.json"]);
          } catch (rollbackError) { rollbackErrors.push(rollbackError instanceof Error ? rollbackError.message : String(rollbackError)); }
        }
        return errorResult(rollbackErrors.length
          ? new Error(`${error instanceof Error ? error.message : String(error)}；恢复未完成状态失败：${rollbackErrors.join("；")}`)
          : error);
      } finally {
        projectsSavingCheckpoint.delete(projectKey);
      }
    },
  );
  server.registerTool(
    "complete_project_task",
    {
      title: "测试并完成任务",
      description: "复核任务登记范围内的当前测试证据；仅运行缺失、过期或未通过项，并将各项源码指纹仍匹配的通过结果汇总为任务 Run。失败、待复核、未测试或无测试范围都会阻止完成。",
      inputSchema: z.object({ projectKey: z.string().min(1), taskId: z.string().min(1) }).strict(),
    },
    async ({ projectKey, taskId }) => {
      if (projectsSavingCheckpoint.has(projectKey)) return errorResult(new RoadmapError("项目正在执行另一个完成或保存操作"));
      projectsSavingCheckpoint.add(projectKey);
      try {
        const { document } = await readProjectRoadmap(projectKey, { localOnly: true });
        const task = document.launchPlans.current.tasks.find(item => item.id === taskId);
        if (!task) throw new RoadmapError(`找不到任务：${taskId}`, "NOT_FOUND");
        if (task.status === "completed") throw new RoadmapError("任务已完成");
        if (!task.testTargets.length) throw new RoadmapError("任务没有登记测试范围，不能完成");
        let report;
        try {
          if (!dependencies.runTaskAcceptanceGate) throw new RoadmapError("任务验收需要由 MCP 应用组合层提供测试服务");
          const selectedIds = await resolveRoadmapTestIds(projectKey, { kind: "task", id: taskId });
          report = await dependencies.runTaskAcceptanceGate(projectKey, taskId, selectedIds);
        }
        catch (error) { throw new RoadmapError(`任务测试未能完成，任务保持未完成：${error instanceof Error ? error.message : String(error)}`); }
        try { return result(await completeTaskWithTestReport(projectKey, taskId, report)); }
        catch (error) { return result({ error: error instanceof Error ? error.message : String(error), taskId, status: task.status, runId: report.runId, state: report.state, summary: report.summary }, true); }
      } catch (error) { return errorResult(error); }
      finally { projectsSavingCheckpoint.delete(projectKey); }
    },
  );
  server.registerTool("read_versions", {
    title: "读取版本计划",
    description: "分页列出发布版本，或读取指定 Tag 的计划；支持 currentTag、beforeTag 和 refresh。",
    inputSchema: versionsReadOptionsSchema,
  }, async ({ projectKey, currentTag, beforeTag, tag, offset = 0, limit = 20, refresh }) => {
    try {
      if (tag) return result(await readGitHubLaunchPlan(projectKey, tag));
      const data = currentTag ? await listPreviousGitHubLaunchVersion(projectKey, currentTag)
        : beforeTag ? await listEarlierGitHubLaunchVersions(projectKey, beforeTag)
        : await listGitHubLaunchVersions(projectKey, refresh);
      const total = data.versions.length;
      return result({ ...data, total, offset, nextOffset: offset + limit < total ? offset + limit : null,
        versions: data.versions.slice(offset, offset + limit) });
    } catch (error) { return errorResult(error); }
  });
  server.registerTool("read_roadmap", {
    title: "读取路线图",
    description: "读取当前版本、里程碑和任务状态索引；milestoneId 选择单个里程碑，includeFull 显式返回完整 Roadmap。",
    inputSchema: roadmapReadOptionsSchema,
  }, async ({ projectKey, milestoneId, includeFull }) => {
    try {
      const { document } = await readProjectRoadmap(projectKey);
      if (milestoneId) {
        const item = document.roadmap.milestones.find(x => x.id === milestoneId);
        if (!item) throw new RoadmapError(`找不到里程碑：${milestoneId}`, "NOT_FOUND");
        return result(item);
      }
      const { tag, summary, milestoneIds, tasks } = document.launchPlans.current;
      return result(includeFull ? document : {
        projectKey,
        milestones: document.roadmap.milestones.map(({ id, title, status }) => ({ id, title, status })),
        current: { tag, summary, milestoneIds, tasks: tasks.map(({ id, title, status, milestoneIds }) => ({ id, title, status, milestoneIds })) },
      });
    } catch (error) { return errorResult(error); }
  });
  server.registerTool("update_roadmap", {
    title: "更新路线图",
    description: "按稳定 ID 原子更新里程碑、任务和计划；repair_document 仅用于修复无效旧文档。",
    inputSchema: z.object({
      projectKey: z.string().trim().min(1), changes: z.array(roadmapEntityOperationSchema).min(1).max(100),
    }).strict(),
  }, async ({ projectKey, changes }) => {
    if (projectsSavingCheckpoint.has(projectKey)) return errorResult(new RoadmapError("项目正在执行完成或保存操作"));
    try {
      return result(await applyProjectRoadmapPatch(projectKey, changes));
    } catch (error) { return errorResult(error); }
  });
}
