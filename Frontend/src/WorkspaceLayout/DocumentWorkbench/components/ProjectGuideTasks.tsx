import { useEffect, useState } from "react";
import type { SuperworkProjectData } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import type { CurrentVersionTask, CurrentVersionDocumentReference, ProjectMilestone } from "../../../../../Backend/src/ProjectData/VersionManagement/roadmapContract";
import type { TestCaseResult, TestRunSummary } from "../../../../../Backend/src/ProjectValidation/TestRunner/testRunContract";
import { orpc } from "../../../orpc/client";
import { groupMilestoneTasks } from "../workspace/milestoneTasks";
import { MILESTONE_LABELS, TASK_LABELS, relatedDocumentLabel, testScopeKey, testTargetName } from "./LaunchPlanTaskView";

export function evidenceRun(task: CurrentVersionTask, runs: TestRunSummary[]) {
  return runs.find(run => task.acceptanceEvidence.some(line => line.includes(run.runId)));
}

export function GuideTaskList({ milestones, tasks, selected, onSelect }: {
  milestones: ProjectMilestone[];
  tasks: CurrentVersionTask[];
  selected?: CurrentVersionTask;
  onSelect: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return groupMilestoneTasks(milestones, tasks).map(({ milestone, tasks: entries }) => {
    const open = expanded[milestone.id] ?? selected?.milestoneIds.includes(milestone.id) ?? false;
    return <section key={milestone.id} className="guide-group">
      <button type="button" aria-expanded={open} className="guide-group-heading"
        onClick={() => setExpanded(current => ({ ...current, [milestone.id]: !open }))}>
        <span>{milestone.title}</span><small>{entries.length}</small>
      </button>
      {open && <>
        <small className="guide-group-meta">{MILESTONE_LABELS[milestone.status]} · 已完成 {entries.filter(t => t.status === "completed").length} / {entries.length}</small>
        {entries.length ? entries.map(task => <button key={task.id} type="button" className="project-workflow-overlay__item"
          aria-current={task.id === selected?.id || undefined} onClick={() => onSelect(task.id)}>
          <span className="guide-task-state" data-status={task.status} title={TASK_LABELS[task.status]} aria-label={TASK_LABELS[task.status]} />
          <span>{task.title}</span>
        </button>) : <p className="guide-muted">{milestone.details || "里程碑下暂无任务。"}</p>}
      </>}
    </section>;
  });
}

function RunCases({ projectKey, runId }: { projectKey: string; runId: string }) {
  const [cases, setCases] = useState<TestCaseResult[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void orpc.testRuns.read({ projectKey, runId }, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setCases(result.cases); })
      .catch(() => { if (!controller.signal.aborted) setError("无法读取这次运行的测试明细。"); });
    return () => controller.abort();
  }, [projectKey, runId]);
  if (!cases) return <p className="guide-muted">{error || "正在读取测试明细…"}</p>;
  return <ul>{cases.map(test => <li key={test.testId}>
    <span className={test.state === "passed" ? "guide-success" : "guide-warn"}>
      {({ passed: "通过", failed: "失败", review: "待复核", untested: "未测" })[test.state]}
    </span> {test.title}
  </li>)}</ul>;
}

export function GuideTaskDetail({ projectKey, task, payload, milestones, run, onOpenTask, onOpenDocument }: {
  projectKey: string;
  task: CurrentVersionTask;
  payload: SuperworkProjectData;
  milestones: ProjectMilestone[];
  run?: TestRunSummary;
  onOpenTask: (task: CurrentVersionTask) => void;
  onOpenDocument: (reference: CurrentVersionDocumentReference) => void;
}) {
  const [showTests, setShowTests] = useState(false);
  const domains = payload.environments.flatMap(environment => environment.domains);
  return <div className="guide-task">
    <div className="guide-spread">
      <span data-status={task.status} className="guide-task-state">{TASK_LABELS[task.status]}</span>
      <button className="guide-link" type="button" onClick={() => onOpenTask(task)}>在右侧打开 →</button>
    </div>
    <h2>{task.title}</h2>
    <p>{task.details || "尚未记录任务说明。"}</p>
    <h3>完成标准与人工验收标准</h3>
    <ol>{task.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
    <h3>任务记录与验收证据</h3>
    {run && <div className="guide-evidence">
      <div className="guide-spread">
        <span className={run.summary.passed === run.summary.total ? "guide-success" : "guide-warn"}>
          {run.scope.kind === "task" ? "任务" : run.scope.kind === "project" ? "项目" : ""}测试通过 {run.summary.passed} / {run.summary.total}
        </span>
        <small>{new Date(run.startedAt).toLocaleDateString("zh-CN")}</small>
      </div>
      <small>Run ID {run.runId}</small>
      <details onToggle={event => setShowTests(event.currentTarget.open)}>
        <summary>查看测试明细</summary>
        {showTests && <RunCases key={run.runId} projectKey={projectKey} runId={run.runId} />}
      </details>
    </div>}
    {task.acceptanceEvidence.length ? <details open={!run}>
      <summary>原始验收记录（{task.acceptanceEvidence.length}）</summary>
      {task.acceptanceEvidence.map((line, index) => <p key={index}>{line}</p>)}
    </details> : <p className="guide-muted">尚无任务记录或验收证据。</p>}
    <h3>关联里程碑</h3>
    {milestones.filter(m => task.milestoneIds.includes(m.id)).map(m => <div key={m.id}>
      <p>{m.title} <small>· {MILESTONE_LABELS[m.status]}</small></p>
      {m.details && <p className="guide-muted">{m.details}</p>}
    </div>)}
    <h3>关联文档</h3>
    {task.relatedDocuments.length ? task.relatedDocuments.map((reference, index) =>
      <button key={index} type="button" className="guide-link" onClick={() => onOpenDocument(reference)}>
        {relatedDocumentLabel(reference, payload.environments, domains)} ↗
      </button>) : <p className="guide-muted">未关联项目文档。</p>}
    <h3>关联测试目标</h3>
    {task.testTargets.length ? <div className="guide-targets">{task.testTargets.map(target =>
      <span key={testScopeKey(target)} className="guide-badge">{testTargetName(target, payload.project.name, payload.environments, domains)}</span>)}</div>
      : <p className="guide-muted">未关联测试目标。</p>}
  </div>;
}
