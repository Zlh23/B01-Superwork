"use client";

import { useEffect, useMemo, useState } from "react";
import { lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { ProjectWorkflowOverlay, type ProjectGuideHost } from "./ProjectWorkflowOverlay";
import { ScrollFadeViewport } from "./ScrollFadeViewport";
import { CurrentVersionTaskDetail, MilestoneTaskView, testScopeKey } from "./LaunchPlanTaskView";
import { VersionSelector, type GitHubVersion } from "./VersionSelector";
import type { ProjectGraphExternalEnvironment, SuperworkDomain, SuperworkEnvironment } from "../../../../Backend/src/ProjectData/localWorkspaceContract";
import { buildTestTree, testStatusCounts, type TestStatusCounts } from "../../ProjectTestView/testPresentation";
import { orpc } from "../../orpc/client";
import type { CurrentVersionTask, CurrentVersionDocumentReference, LaunchPlan, ProjectMilestone, RoadmapDocument } from "../../../../Backend/src/ProjectData/roadmapContract";
import type { TestCaseResult, TestRunScope, TestRunSummary } from "../../../../Backend/src/ProjectValidation/testRunContract";

const TestWindow = lazy(() => import("../../ProjectTestView/components/TestWindow").then(module => ({ default: module.TestWindow })));

type RoadmapResponse = { document: RoadmapDocument; error?: string };
type VersionListResponse = { repository: string; currentTag?: string; versions: GitHubVersion[]; hasEarlierVersions?: boolean; error?: string };
type VersionPlanResponse = { tag: string; commit: string; url: string; launchPlan: LaunchPlan | null; milestones: ProjectMilestone[]; hasSnapshot: boolean; hasLaunchPlan: boolean; error?: string };
const EMPTY_TEST_RUNS: TestRunSummary[] = [];
export function RoadmapPanel({ guide, hideMilestones = false, projectKey, projectId, projectName, environments, externalEnvironments = [], domains, roadmapRevision, testRunsRevision, onOpenDocument, comparisonEnabled = false, comparisonLoading = false, comparisonTag = "", comparisonError = "", onToggleComparison, onSelectedVersionChange, toolbarActionsTarget, toolbarVersionTarget, readerTarget, readerTaskId, onSelectTask }: { guide?: ProjectGuideHost; hideMilestones?: boolean; projectKey: string; projectId: string; projectName: string; environments: Array<Pick<SuperworkEnvironment, "id" | "name">>; externalEnvironments?: ProjectGraphExternalEnvironment[]; domains: SuperworkDomain[]; roadmapRevision: number; testRunsRevision: number; onOpenDocument: (reference: CurrentVersionDocumentReference) => void; comparisonEnabled?: boolean; comparisonLoading?: boolean; comparisonTag?: string; comparisonError?: string; onToggleComparison?: () => void; onSelectedVersionChange?: (value: string) => void; toolbarActionsTarget: HTMLDivElement | null; toolbarVersionTarget: HTMLDivElement | null; readerTarget: HTMLDivElement | null; readerTaskId?: string; onSelectTask: (task: CurrentVersionTask) => void }) {
  const [roadmap, setRoadmap] = useState<RoadmapResponse | null>(null);
  const [milestoneStatusError, setMilestoneStatusError] = useState("");
  const [versions, setVersions] = useState<GitHubVersion[]>([]);
  const [versionsError, setVersionsError] = useState("");
  const [hasEarlierVersions, setHasEarlierVersions] = useState(false);
  const [earlierVersionsLoading, setEarlierVersionsLoading] = useState(false);
  const [earlierVersionsLoaded, setEarlierVersionsLoaded] = useState(false);
  const [earlierVersionsError, setEarlierVersionsError] = useState("");
  const [versionPlan, setVersionPlan] = useState<VersionPlanResponse | null>(null);
  const [resolvedCurrentTag, setResolvedCurrentTag] = useState<string | null>(null);
  const [selected, setSelected] = useState("current");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [versionsLoading, setVersionsLoading] = useState(true);
  const [roadmapRetryRevision, setRoadmapRetryRevision] = useState(0);
  const [testRetryRevision, setTestRetryRevision] = useState(0);
  const [roadmapRetryAttempt, setRoadmapRetryAttempt] = useState(0);
  const [testRetryAttempt, setTestRetryAttempt] = useState(0);
  const [isTestOpen, setIsTestOpen] = useState(false);
  const [selectedTestTarget, setSelectedTestTarget] = useState<TestRunScope | null>(null);
  const [testCounts, setTestCounts] = useState<TestStatusCounts | null>(null);
  const [testRunsState, setTestRunsState] = useState<{ projectKey: string; runs: TestRunSummary[] }>({ projectKey: "", runs: EMPTY_TEST_RUNS });
  const [currentTestEvidence, setCurrentTestEvidence] = useState<{ projectKey: string; observedAt: string; commit?: string; cases: TestCaseResult[] } | null>(null);
  const [tagTestEvidence, setTagTestEvidence] = useState<{ projectKey: string; tag: string; runId: string; commit: string; cases: TestCaseResult[] } | null>(null);
  const selectedTag = selected.startsWith("tag:") ? selected.slice(4) : "";
  const selectedVersion = versions.find(version => version.tag === selectedTag);
  const activeVersionPlan = versionPlan?.tag === selectedTag ? versionPlan : null;
  const testRuns = testRunsState.projectKey === projectKey ? testRunsState.runs : EMPTY_TEST_RUNS;
  useEffect(() => {
    const controller = new AbortController();
    void orpc.roadmap.read({ projectKey, includeFull: true }, { signal: controller.signal })
      .then(body => {
        const data = body as unknown as RoadmapResponse;
        setRoadmap(data);
        setError("");
        setRoadmapRetryAttempt(0);
      })
      .catch(caught => { if (!controller.signal.aborted) { setError(caught instanceof Error ? caught.message : "读取项目任务失败"); setRoadmapRetryAttempt(attempt => attempt + 1); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectKey, roadmapRevision, roadmapRetryRevision]);

  useEffect(() => {
    if (!error) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(roadmapRetryAttempt, 5));
    const timer = window.setTimeout(() => setRoadmapRetryRevision(value => value + 1), delay);
    return () => window.clearTimeout(timer);
  }, [error, roadmapRetryAttempt]);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    const loadTestCounts = async () => {
      try {
        const [runsBody, status] = await Promise.all([
          orpc.testRuns.list({ projectKey, limit: 100 }, { signal: controller.signal }),
          orpc.testRuns.current({ projectKey }, { signal: controller.signal }),
        ]);
        if (current) setTestRetryAttempt(0);
        if (current) setTestRunsState({ projectKey, runs: runsBody.runs ?? [] });
        if (current) {
          setTestCounts(testStatusCounts(projectId, environments, domains, status.cases));
          setCurrentTestEvidence({ projectKey, observedAt: status.observedAt, cases: status.cases });
        }
      } catch {
        if (current && !controller.signal.aborted) { setTestCounts(null); setTestRunsState({ projectKey, runs: EMPTY_TEST_RUNS }); setTestRetryAttempt(attempt => attempt + 1); }
      }
    };
    void loadTestCounts();
    return () => { current = false; controller.abort(); };
  }, [domains, environments, projectId, projectKey, testRetryRevision, testRunsRevision]);

  useEffect(() => {
    const commit = activeVersionPlan?.commit;
    if (!selectedTag || !commit) return;
    const matchingRun = testRuns.find(run => run.commit === commit);
    const matchingCommit = matchingRun?.commit;
    if (!matchingRun || !matchingCommit || (tagTestEvidence?.projectKey === projectKey && tagTestEvidence.tag === selectedTag && tagTestEvidence.runId === matchingRun.runId)) return;
    const controller = new AbortController();
    void orpc.testRuns.read({ projectKey, runId: matchingRun.runId }, { signal: controller.signal })
      .then(body => {
        if (!controller.signal.aborted) setTagTestEvidence({ projectKey, tag: selectedTag, runId: matchingRun.runId, commit: matchingCommit, cases: (body as { cases?: TestCaseResult[] }).cases || [] });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [activeVersionPlan?.commit, projectKey, selectedTag, tagTestEvidence, testRuns]);

  useEffect(() => {
    if (!testRetryAttempt) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(testRetryAttempt, 5));
    const timer = window.setTimeout(() => setTestRetryRevision(value => value + 1), delay);
    return () => window.clearTimeout(timer);
  }, [testRetryAttempt]);

  useEffect(() => {
    let active = true;
    let controller: AbortController | null = null;
    let roadmapRefreshController: AbortController | null = null;
    const loadCurrentRelease = (initial: boolean) => {
      controller?.abort();
      const requestController = new AbortController();
      controller = requestController;
      if (initial) setVersionsLoading(true);
      void orpc.roadmap.versions({ projectKey, currentTag: "" }, { signal: requestController.signal })
        .then(raw => {
        const body = raw as unknown as VersionListResponse;
        if (active) {
          setResolvedCurrentTag(body.currentTag ?? null);
          setVersions(body.versions ?? []);
          setHasEarlierVersions(Boolean(body.hasEarlierVersions));
          setVersionsError("");
          if (!initial) {
            roadmapRefreshController?.abort();
            const roadmapController = new AbortController();
            roadmapRefreshController = roadmapController;
            void orpc.roadmap.read({ projectKey, includeFull: true }, { signal: roadmapController.signal })
              .then(raw => {
                const roadmapBody = raw as unknown as RoadmapResponse;
                if (active && !roadmapController.signal.aborted) setRoadmap(roadmapBody);
              })
              .catch(() => undefined);
          }
        }
      })
        .catch(caught => { if (active && !requestController.signal.aborted) setVersionsError(caught instanceof Error ? caught.message : "读取上一版本失败"); })
        .finally(() => { if (active && !requestController.signal.aborted && initial) setVersionsLoading(false); });
    };
    const refreshWhenVisible = () => { if (document.visibilityState === "visible") loadCurrentRelease(false); };
    loadCurrentRelease(true);
    const refreshTimer = window.setInterval(refreshWhenVisible, 30_000);
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      active = false;
      controller?.abort();
      roadmapRefreshController?.abort();
      window.clearInterval(refreshTimer);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [projectKey]);

  const loadEarlierVersions = async () => {
    const beforeTag = versions[0]?.tag;
    if (!beforeTag || earlierVersionsLoading || earlierVersionsLoaded) return;
    setEarlierVersionsLoading(true);
    setEarlierVersionsError("");
    try {
      const body = await orpc.roadmap.versions({ projectKey, beforeTag }) as unknown as VersionListResponse;
      setVersions(current => [...current, ...body.versions.filter(version => !current.some(item => item.tag === version.tag))]);
      setEarlierVersionsLoaded(true);
      setHasEarlierVersions(false);
    } catch (caught) {
      setEarlierVersionsError(caught instanceof Error ? caught.message : "读取更早版本失败");
    } finally {
      setEarlierVersionsLoading(false);
    }
  };

  useEffect(() => {
    if (!selected.startsWith("tag:")) return;
    const tag = selected.slice(4);
    const controller = new AbortController();
    void orpc.roadmap.versions({ projectKey, tag }, { signal: controller.signal })
      .then(raw => {
        const body = raw as unknown as VersionPlanResponse;
        setVersionPlan(body);
        setVersions(current => current.map(version => version.tag === tag ? { ...version, summary: body.launchPlan?.summary ?? "", overview: body.launchPlan?.overview ?? "" } : version));
      })
      .catch(caught => { if (!controller.signal.aborted) setVersionPlan({ tag, commit: "", url: "", launchPlan: null, milestones: [], hasSnapshot: false, hasLaunchPlan: false, error: caught instanceof Error ? caught.message : "读取 Plan 失败" }); });
    return () => controller.abort();
  }, [projectKey, selected]);

  const roadmapContent = roadmap?.document.roadmap;
  const currentPlan = roadmap?.document.launchPlans.current;
  const currentPlanForDisplay = currentPlan ? {
    ...currentPlan,
    tag: currentPlan.tag ?? resolvedCurrentTag ?? undefined,
  } : currentPlan;
  const launchPlanToShow = selected === "current" ? currentPlanForDisplay : (selectedTag ? activeVersionPlan?.launchPlan : null);
  const milestonesToShow = selected === "current" ? roadmapContent?.milestones : activeVersionPlan?.milestones;
  const readerTask = launchPlanToShow?.tasks.find(task => task.id === readerTaskId);
  const selectedTestEvidence = selectedTag
    ? tagTestEvidence?.projectKey === projectKey && tagTestEvidence.tag === selectedTag ? tagTestEvidence : null
    : currentTestEvidence?.projectKey === projectKey ? currentTestEvidence : null;
  const relevantTestEvidence = Boolean(selectedTestEvidence && (!selectedTag || selectedTestEvidence.commit === activeVersionPlan?.commit));
  const evidenceCommit = relevantTestEvidence ? selectedTestEvidence?.commit : undefined;
  const testTree = useMemo(() => buildTestTree(projectId, projectName, environments, domains, relevantTestEvidence ? selectedTestEvidence?.cases ?? [] : [], new Map(), externalEnvironments), [domains, environments, externalEnvironments, projectId, projectName, relevantTestEvidence, selectedTestEvidence]);
  const setMilestoneStatus = async (milestone: ProjectMilestone, status: ProjectMilestone["status"]) => {
    setMilestoneStatusError("");
    const changes: Array<Record<string, unknown>> = [];
    if (status === "paused") {
      for (const task of roadmap?.document.launchPlans.current.tasks ?? []) {
        if (task.status === "in_progress" && task.milestoneIds.includes(milestone.id)) {
          changes.push({ op: "set_task_status", taskId: task.id, status: "planned" });
        }
      }
    }
    changes.push({ op: "update_milestone", milestoneId: milestone.id, fields: { status } });
    try {
      const response = await fetch("/api/mcp", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "tools/call", params: { name: "update_roadmap", arguments: { projectKey, changes } } }),
      });
      const payload = await response.text();
      const message = payload.split("\n").find(line => line.startsWith("data: "));
      const result = message ? JSON.parse(message.slice(6)) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } } : null;
      if (!response.ok || !result || result.result?.isError) throw new Error(result?.result?.content?.[0]?.text || "保存里程碑状态失败");
      const refreshed = await orpc.roadmap.read({ projectKey, includeFull: true });
      setRoadmap(refreshed as unknown as RoadmapResponse);
    } catch (cause) {
      setMilestoneStatusError(cause instanceof Error ? cause.message : "保存里程碑状态失败");
    }
  };
  const completeMilestone = async (milestone: ProjectMilestone) => {
    setMilestoneStatusError("");
    try {
      const response = await fetch("/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "tools/call", params: { name: "complete_project_milestone", arguments: { projectKey, milestoneId: milestone.id } } }) });
      const payload = await response.text();
      const message = payload.split("\n").find(line => line.startsWith("data: "));
      const result = message ? JSON.parse(message.slice(6)) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } } : null;
      if (!response.ok || !result || result.result?.isError) throw new Error(result?.result?.content?.[0]?.text || "里程碑测试或 GitHub 保存失败");
      const refreshed = await orpc.roadmap.read({ projectKey, includeFull: true });
      setRoadmap(refreshed as unknown as RoadmapResponse);
    } catch (cause) {
      setMilestoneStatusError(cause instanceof Error ? cause.message : "里程碑测试或 GitHub 保存失败");
    }
  };
  const versionSelector = toolbarVersionTarget ? createPortal(<VersionSelector selected={selected} currentPlan={currentPlanForDisplay} versions={versions} versionsLoading={versionsLoading} versionsError={versionsError} hasEarlierVersions={hasEarlierVersions} earlierVersionsLoading={earlierVersionsLoading} earlierVersionsError={earlierVersionsError} onLoadEarlier={() => void loadEarlierVersions()} onSelect={value => { setSelected(value); onSelectedVersionChange?.(value); }}/>, toolbarVersionTarget) : null;
  const toolbarActions = toolbarActionsTarget ? createPortal(<>
    <button type="button" className="project-plan-test-button" onClick={() => { setSelectedTestTarget(null); setIsTestOpen(true); }} aria-haspopup="dialog" aria-expanded={isTestOpen} aria-label={testCounts ? `项目测试：通过 ${testCounts.passed}，失败 ${testCounts.failed}，未测 ${testCounts.untested}` : "项目测试结果读取中"}>
      <span>项目测试</span>
      {testCounts ? <small className="project-plan-test-counts" aria-hidden="true"><span>{testCounts.passed}</span><i>/</i><span>{testCounts.failed}</span><i>/</i><span>{testCounts.untested}</span></small> : <small>…</small>}
    </button>
    <button type="button" className={`project-plan-comparison-button${comparisonEnabled ? " is-active" : ""}`} onClick={onToggleComparison} aria-pressed={comparisonEnabled} disabled={comparisonLoading} title={comparisonError || (selectedTag ? "将所选历史版本与当前工作区比较" : comparisonEnabled ? `正在与 ${comparisonTag} 比较` : comparisonTag ? `与 ${comparisonTag} 比较` : "与上一已发布版本比较项目文档")}>
      {comparisonLoading ? "加载中…" : "比较模式"}
    </button>
  </>, toolbarActionsTarget) : null;
  return <>
    {guide && createPortal(
      <ProjectWorkflowOverlay {...guide} projectKey={projectKey} document={error ? null : roadmap?.document ?? null}
        roadmapError={error} runs={testRuns} onOpenDocument={onOpenDocument} onOpenTask={task => {
          if (selected !== "current") {
            setSelected("current");
            onSelectedVersionChange?.("current");
          }
          onSelectTask(task);
        }} />,
      guide.target,
    )}
    {versionSelector}
    {toolbarActions}
    {!hideMilestones && <section className="project-plan-column project-plan-layout project-plan-single-panel" aria-label="项目里程碑">
      <ScrollFadeViewport className="project-plan-content-region" viewportClassName="project-plan-pane__body" aria-live="polite">
        {selected === "current" && loading ? <p className="workbench-empty">正在读取项目里程碑…</p>
          : selected === "current" && error ? <p className="project-plan-pane__error" role="alert">{error}</p>
            : selectedTag && !activeVersionPlan ? <p className="workbench-empty">正在读取 {selectedTag} 的里程碑和任务…</p>
              : selectedTag && activeVersionPlan?.error ? <p className="project-plan-pane__error" role="alert">{activeVersionPlan.error}</p>
                : selectedTag && !activeVersionPlan?.hasSnapshot ? <p className="workbench-empty">该版本没有项目里程碑快照。</p>
                  : milestonesToShow?.length ? <>{milestoneStatusError && selected === "current" && <p role="alert" className="project-plan-pane__error">{milestoneStatusError}</p>}<MilestoneTaskView key={`${projectKey}:${selected}`} tasks={launchPlanToShow?.tasks ?? []} milestones={milestonesToShow} selectedTaskId={readerTaskId} onSelectTask={onSelectTask} onSetMilestoneStatus={selected === "current" ? setMilestoneStatus : undefined} onCompleteMilestone={selected === "current" ? completeMilestone : undefined}/></>
                    : <p className="workbench-empty">暂无项目里程碑。</p>}
        {selectedTag && selectedVersion && activeVersionPlan?.hasSnapshot && <a className="project-plan-milestone-history" href={selectedVersion.url} target="_blank" rel="noreferrer">在 GitHub 查看版本</a>}
      </ScrollFadeViewport>
      {versionsLoading ? <footer className="project-plan-github-status" role="status">正在向 GitHub 拉取上一版本…</footer> : null}
    </section>}
    {readerTarget && readerTask ? createPortal(
      <CurrentVersionTaskDetail key={readerTask.id} task={readerTask} milestones={milestonesToShow ?? []} testTree={testTree}
        hasTestRun={relevantTestEvidence} testCommit={evidenceCommit} projectName={projectName} environments={environments}
        domains={domains} onOpenTests={target => { setSelectedTestTarget(target ?? null); setIsTestOpen(true); }} onOpenDocument={onOpenDocument}/>,
      readerTarget,
    ) : readerTarget && readerTaskId ? createPortal(<p className="workbench-empty">此版本没有该任务。</p>, readerTarget) : null}
    {isTestOpen ? <Suspense fallback={null}><TestWindow key={selectedTestTarget ? testScopeKey(selectedTestTarget) : "all"} projectKey={projectKey} projectId={projectId} projectName={projectName} environments={environments} externalEnvironments={externalEnvironments} domains={domains} testRunsRevision={testRunsRevision} initialTarget={selectedTestTarget ?? undefined} onClose={() => setIsTestOpen(false)} /></Suspense> : null}
  </>;
}
