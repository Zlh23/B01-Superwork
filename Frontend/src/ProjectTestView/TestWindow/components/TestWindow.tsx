"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { WorkspaceLayoutProvider, WorkspaceLayoutTree, type WorkspaceSplitDefinition } from "@a03/workspace-ui";
import type { ProjectGraphExternalEnvironment, SuperworkDomain, SuperworkEnvironment, TestCatalog, TestCatalogEntry } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import type { CurrentTestStatus, ReportScope, TestCaseResult, TestRunReport, TestRunScope, TestRunSummary } from "../../../../../Backend/src/ProjectValidation/TestRunner/testRunContract";
import { buildTestTree, testCaseState, testStatusCounts, testTreeNodeCounts, type TestTreeNode } from "../../TestTree/testPresentation";
import styles from "./TestWindow.module.css";
import { orpc } from "../../../orpc/client";

type PersistedTestLayout = { splits: Record<string, number[]> };
const TEST_LAYOUT_KEY = "superwork:test-window-layout:v1";
const EMPTY_TEST_CASES: TestCaseResult[] = [];
const TEST_COLUMNS: WorkspaceSplitDefinition = {
  id: "test-window-columns",
  axis: "horizontal",
  sizes: [0.18, 0.4, 0.42],
  minSizes: [165, 290, 320],
  cascade: true,
  labels: ["运行", "测试项", "详情"],
  children: [{ region: "runs" }, { region: "cases" }, { region: "detail" }],
};

function readTestLayout(): PersistedTestLayout | null {
  if (typeof window === "undefined") return null;
  try {
    const saved = JSON.parse(window.localStorage.getItem(TEST_LAYOUT_KEY) || "null") as PersistedTestLayout | null;
    const sizes = saved?.splits?.[TEST_COLUMNS.id];
    if (!Array.isArray(sizes) || sizes.length !== TEST_COLUMNS.sizes.length || sizes.some(size => !Number.isFinite(size) || size <= 0)) return null;
    const total = sizes.reduce((sum, size) => sum + size, 0);
    return { splits: { [TEST_COLUMNS.id]: sizes.map(size => size / total) } };
  } catch { return null; }
}

function writeTestLayout(state: PersistedTestLayout): void {
  try {
    const sizes = state.splits[TEST_COLUMNS.id];
    if (sizes?.length === TEST_COLUMNS.sizes.length) window.localStorage.setItem(TEST_LAYOUT_KEY, JSON.stringify({ splits: { [TEST_COLUMNS.id]: sizes } }));
  } catch { /* Layout persistence is optional. */ }
}

const stateLabel: Record<TestCaseResult["state"], string> = { passed: "通过", failed: "失败", review: "待复核", untested: "未运行" };
function shortSha(sha: string | null) { return sha ? sha.slice(0, 10) : "无 Git commit"; }
function scopeTitle(scope: ReportScope, targetLabels: Map<string, string>, projectName: string) {
  if (scope.kind === "project") return `${projectName} · 全部`;
  if (scope.kind === "tests") return "指定测试 · " + scope.ids.length + " 项";
  if (scope.kind === "task") return `任务 · ${scope.id}`;
  if (scope.kind === "milestone") return `里程碑 · ${scope.id}`;
  return targetLabels.get(scope.id) || scope.id;
}
function StateBadge({ state, freshness }: { state: TestCaseResult["state"]; freshness?: TestCaseResult["freshness"] }) {
  const label = freshness === "stale" ? "已过期" : freshness === "never" ? "从未运行" : stateLabel[state];
  return <span className={`${styles.runState} ${styles[`runState_${state}`]}`}>{label}</span>;
}

function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString();
}

type TestWindowProps = { projectKey: string; projectId: string; projectName: string; environments: Array<Pick<SuperworkEnvironment, "id" | "name">>; externalEnvironments?: ProjectGraphExternalEnvironment[]; domains: SuperworkDomain[]; testCatalog?: TestCatalog; testRunsRevision: number; initialTarget?: TestRunScope; embedded?: boolean; onClose: () => void };
export function TestWindow(props: TestWindowProps) {
  const { projectKey, projectId, projectName, environments, externalEnvironments = [], domains, testCatalog, testRunsRevision, initialTarget, embedded = false, onClose } = props;
  const [runs, setRuns] = useState<TestRunSummary[]>([]);
  const [currentStatus, setCurrentStatus] = useState<CurrentTestStatus | null>(null);
  const [activeReport, setActiveReport] = useState<TestRunReport | null>(null);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [selectedTestId, setSelectedTestId] = useState("");
  const [caseQuery, setCaseQuery] = useState("");
  const [caseFilter, setCaseFilter] = useState<"all" | "failed" | "review" | "untested" | "passed">("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailRefreshKey, setDetailRefreshKey] = useState(0);
  const [detailRetryAttempt, setDetailRetryAttempt] = useState(0);
  const [showScheduling, setShowScheduling] = useState(false);
  const [scheduling, setScheduling] = useState<{ maxParallelTests: number; running: Array<{ runId: string; testId: string; title: string; resourceTags: string[] }>; queued: Array<{ runId: string; testId: string; title: string; resourceTags: string[] }> } | null>(null);
  const [testExecution, setTestExecution] = useState<{ maxParallelTests: number; timeoutMs: number } | null>(null);
  const [executionRevision, setExecutionRevision] = useState("");
  const [tagRevision, setTagRevision] = useState("");
  const [editingTagsFor, setEditingTagsFor] = useState("");
  const [tagDraft, setTagDraft] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [tagOverrides, setTagOverrides] = useState<Record<string, string[]>>({});
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMessage, setSettingsMessage] = useState("");
  const windowRef = useRef<HTMLElement>(null);
  const refresh = useCallback(async () => {
    try {
      const [result, status] = await Promise.all([
        orpc.testRuns.list({ projectKey, limit: 50 }),
        orpc.testRuns.current({ projectKey }),
      ]);
      setRuns(result.runs || []);
      setCurrentStatus(status);
      setError("");
      setRetryAttempt(0);
      setDetailRefreshKey(key => key + 1);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setRetryAttempt(attempt => attempt + 1); }
    finally { setLoading(false); }
  }, [projectKey]);
  const refreshScheduling = useCallback(async (loadConfiguration = false) => {
    try {
      const status = await orpc.testRuns.scheduling({ projectKey });
      setScheduling(status);
      if (loadConfiguration) {
        const [settings, tagVersion] = await Promise.all([orpc.project.testExecution({ projectKey }), orpc.project.testCatalogRevision({ projectKey })]);
        setTestExecution(settings.testExecution);
        setExecutionRevision(settings.revision);
        setTagRevision(tagVersion.revision);
      }
    } catch (reason) { setSettingsMessage(reason instanceof Error ? reason.message : String(reason)); }
  }, [projectKey]);
  useEffect(() => { void refreshScheduling(); const timer = window.setInterval(() => void refreshScheduling(), 1500); return () => window.clearInterval(timer); }, [refreshScheduling, testRunsRevision]);
  useEffect(() => { if (showScheduling) void refreshScheduling(true); }, [refreshScheduling, showScheduling]);
  const catalogEntries = useMemo(() => (Object.values(testCatalog ?? {}).flat().filter(Boolean) as TestCatalogEntry[]).map(entry => tagOverrides[entry.id] ? { ...entry, resourceTags: tagOverrides[entry.id] } : entry), [tagOverrides, testCatalog]);
  const knownTags = useMemo(() => [...new Set(catalogEntries.flatMap(entry => entry.resourceTags ?? []))].sort((a, b) => a.localeCompare(b)), [catalogEntries]);
  const beginTagEdit = (entry: TestCatalogEntry) => { setEditingTagsFor(entry.id); setTagDraft([...(entry.resourceTags ?? [])]); setTagInput(""); setSettingsMessage(""); };
  const addTag = (value = tagInput) => { const tag = value.trim(); if (tag && !tagDraft.includes(tag)) setTagDraft(current => [...current, tag]); setTagInput(""); };
  const saveTags = async () => {
    if (!editingTagsFor) return;
    setSavingSettings(true);
    try {
      const result = await orpc.project.updateTestTags({ projectKey, testId: editingTagsFor, resourceTags: tagDraft, expectedRevision: tagRevision });
      setTagRevision(result.revision || tagRevision);
      setTagOverrides(current => ({ ...current, [editingTagsFor]: [...tagDraft] }));
      setEditingTagsFor("");
      setSettingsMessage("资源标签已保存");
      await refreshScheduling(true);
    } catch (reason) { setSettingsMessage(reason instanceof Error ? reason.message : String(reason)); }
    finally { setSavingSettings(false); }
  };
  const saveExecution = async () => {
    if (!testExecution) return;
    setSavingSettings(true);
    try {
      const result = await orpc.project.updateTestExecution({ projectKey, testExecution, expectedRevision: executionRevision });
      setExecutionRevision(result.revision || executionRevision);
      setSettingsMessage("运行设置已保存");
      await refreshScheduling(true);
    } catch (reason) { setSettingsMessage(reason instanceof Error ? reason.message : String(reason)); }
    finally { setSavingSettings(false); }
  };
  const startRun = async () => {
    try {
      await orpc.testRuns.start({ projectKey, target: initialTarget ?? { kind: "project" } });
      setSettingsMessage("测试已加入运行队列");
      await refreshScheduling();
      await refresh();
    } catch (reason) { setSettingsMessage(reason instanceof Error ? reason.message : String(reason)); }
  };
  const cancelRun = async (runId: string) => {
    try { await orpc.testRuns.cancel({ projectKey, runId }); await refreshScheduling(); await refresh(); }
    catch (reason) { setSettingsMessage(reason instanceof Error ? reason.message : String(reason)); }
  };
  const currentSelected = !selectedRunId || selectedRunId === "current";
  const activeRunId = currentSelected ? "" : runs.find(run => run.runId === selectedRunId)?.runId || "";
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh, testRunsRevision]);
  useEffect(() => {
    if (!error) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(retryAttempt, 5));
    const timer = window.setTimeout(() => void refresh(), delay);
    return () => window.clearTimeout(timer);
  }, [error, refresh, retryAttempt]);
  useEffect(() => {
    if (!activeRunId) return;
    const controller = new AbortController();
    const load = async () => {
      setDetailLoading(true);
      setDetailError("");
      try {
        const result = await orpc.testRuns.read({ projectKey, runId: activeRunId }, { signal: controller.signal }) as TestRunReport;
        setActiveReport(result);
        setDetailError("");
        setDetailRetryAttempt(0);
      } catch (reason) { if (!controller.signal.aborted) { setDetailError(reason instanceof Error ? reason.message : String(reason)); setDetailRetryAttempt(attempt => attempt + 1); } }
      finally { if (!controller.signal.aborted) setDetailLoading(false); }
    };
    void load();
    return () => controller.abort();
  }, [activeRunId, projectKey, detailRefreshKey]);

  useEffect(() => {
    if (!detailError || !activeRunId) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(detailRetryAttempt, 5));
    const timer = window.setTimeout(() => setDetailRefreshKey(key => key + 1), delay);
    return () => window.clearTimeout(timer);
  }, [activeRunId, detailError, detailRetryAttempt]);

  useEffect(() => {
    windowRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => { window.removeEventListener("keydown", onKeyDown); };
  }, [onClose]);

  const activeRun = runs.find(run => run.runId === activeRunId) || null;
  const visibleReport = activeReport?.runId === activeRunId ? activeReport : null;
  const visibleCases = currentSelected ? currentStatus?.cases ?? EMPTY_TEST_CASES : visibleReport?.cases ?? EMPTY_TEST_CASES;
  const registrations = useMemo(() => new Map((currentStatus?.ownedTests ?? []).map(test => [test.id, test])), [currentStatus]);
  const owners = useMemo(() => new Map([...registrations].map(([id, test]) => [id, test.owner])), [registrations]);
  const sortedCases = useMemo(() => visibleCases.map(item => {
    const title = registrations.get(item.testId)?.title;
    return title ? { ...item, title } : item;
  }).sort((a, b) => {
    const order = { failed: 0, review: 1, untested: 2, passed: 3 };
    return order[testCaseState(a)] - order[testCaseState(b)] || a.title.localeCompare(b.title);
  }), [registrations, visibleCases]);
  const targetCases = useMemo(() => {
    if (!initialTarget || initialTarget.kind === "project") return sortedCases;
    return sortedCases.filter(item => {
      const owner = owners.get(item.testId);
      if (!owner) return item.targetIds.includes(initialTarget.id);
      if (initialTarget.kind === "domain") return "domainId" in owner ? owner.domainId === initialTarget.id : item.targetIds.includes(initialTarget.id);
      if (initialTarget.kind === "function") return owner.kind === "function" && owner.id === initialTarget.id;
      if ("externalEnvironmentId" in owner) return owner.externalEnvironmentId === initialTarget.id || item.targetIds.includes(initialTarget.id);
      return domains.some(domain => domain.id === owner.domainId && domain.environmentId === initialTarget.id);
    });
  }, [domains, initialTarget, owners, sortedCases]);
  const staleCount = targetCases.filter(c => c.freshness === "stale").length;
  const filteredCases = useMemo(() => {
    const query = caseQuery.trim().toLocaleLowerCase();
    return targetCases.filter(item => {
      if (caseFilter !== "all" && testCaseState(item) !== caseFilter) return false;
      if (!query) return true;
      return [item.title, item.file || "", item.testId, ...item.targetIds].join(" ").toLocaleLowerCase().includes(query);
    });
  }, [targetCases, caseFilter, caseQuery]);
  const targetLabels = useMemo(() => {
    const labels = new Map<string, string>();
    labels.set(projectId, projectName);
    for (const environment of environments) labels.set(environment.id, environment.name);
    for (const domain of domains) {
      labels.set(domain.id, domain.name);
      for (const item of domain.data) labels.set(item.id, item.title);
      for (const item of domain.features) labels.set(item.id, item.title);
      for (const component of domain.components) for (const item of component.functions) labels.set(item.id, item.title);
    }
    return labels;
  }, [domains, environments, projectId, projectName]);
  const testTree = useMemo(() => buildTestTree(projectId, projectName, environments, domains, targetCases, owners, externalEnvironments), [domains, environments, externalEnvironments, owners, projectId, projectName, targetCases]);
  const visibleTestIds = useMemo(() => new Set(filteredCases.map(item => item.testId)), [filteredCases]);
  const coverageCounts = useMemo(() => testStatusCounts(projectId, environments, domains, targetCases), [domains, environments, projectId, targetCases]);
  const currentCoverageCounts = useMemo(() => testStatusCounts(projectId, environments, domains, currentStatus?.cases ?? EMPTY_TEST_CASES), [currentStatus, domains, environments, projectId]);
  const activeCase = filteredCases.find(item => item.testId === selectedTestId) || filteredCases[0] || null;
  const summaries = coverageCounts;
  const currentState = currentCoverageCounts.failed ? "failed" : currentCoverageCounts.untested || !currentStatus?.cases.length ? "untested" : currentCoverageCounts.review ? "review" : "passed";

  const renderNode = (node: TestTreeNode) => {
    const counts = testTreeNodeCounts(node, targetCases);
    const rows = node.cases.filter(item => visibleTestIds.has(item.testId));
    if (!counts.failed && !counts.review && !counts.untested && !counts.passed) return null;
    return <details key={node.id} className="source-tree-directory" open={node.kind !== "function" && node.kind !== "feature"}>
      <summary className={styles.treeSummary}>
        <span className="source-tree-directory__name">{node.title}</span>
        <span className={styles.treeCounts}>
          {counts.passed ? <small className={styles.treePassed}>通过 {counts.passed}</small> : null}
          {counts.failed ? <small className={styles.treeFailed}>失败 {counts.failed}</small> : null}
          {counts.review ? <small className={styles.treeUntested}>待复核 {counts.review}</small> : null}
          {counts.untested ? <small className={styles.treeUntested}>未运行 {counts.untested}</small> : null}
        </span>
      </summary>
      <div className={`source-tree-children ${styles.treeChildren}`}>
        {node.children.map(renderNode)}
        {rows.map(item => <button key={item.testId} type="button" className={`${styles.caseItem} ${activeCase?.testId === item.testId ? styles.caseSelected : ""}`} onClick={() => setSelectedTestId(item.testId)} aria-current={activeCase?.testId === item.testId ? "true" : undefined}>
          <span className={styles.caseTitle}>{item.title}</span><small className={styles.caseDuration}>{item.durationMs == null ? "" : `${Math.round(item.durationMs)} ms`}</small><StateBadge state={testCaseState(item)} freshness={item.freshness} />
        </button>)}

      </div>
    </details>;
  };

  return <div className={embedded ? styles.embeddedRoot : styles.backdrop} onMouseDown={event => { if (!embedded && event.target === event.currentTarget) onClose(); }}>
      <section ref={windowRef} className={`project-test-window ${styles.window}${embedded ? ` ${styles.embeddedWindow}` : ""}`} role="dialog" aria-modal={embedded ? undefined : "true"} aria-labelledby="project-test-title" tabIndex={-1}>
        <header className={styles.header}>
          <div className={styles.headerTitle}><h2 id="project-test-title">项目测试{initialTarget ? ` · ${scopeTitle(initialTarget, targetLabels, projectName)}` : ""}</h2><span className={styles.project}>{projectName}</span></div>
          <div className={styles.headerActions}>
            {currentSelected && currentStatus ? <div className={styles.headerRun}><StateBadge state={currentStatus.state} /><small>测试项</small><small>{currentStatus.sourceRevision.slice(0, 10)}</small></div>
              : activeRun ? <div className={styles.headerRun}><StateBadge state={activeRun.state} /><small>{scopeTitle(activeRun.scope, targetLabels, projectName)}</small><small>{shortSha(activeRun.commit)}</small></div> : null}
            <button type="button" className={styles.close} onClick={() => setShowScheduling(value => !value)} aria-label="运行调度与资源标签设置" title="运行调度与资源标签设置">⚙</button>
            <button type="button" className={styles.close} onClick={onClose} aria-label={embedded ? "返回项目说明" : "关闭测试"} title={embedded ? "返回项目说明" : "关闭测试"}>×</button>
          </div>
        </header>
        <section className={styles.summary} aria-label="测试结果">
          <div className={styles.summaryCounts}>
            <span>测试项</span><span className={styles.summaryPassed}>通过 <strong>{summaries?.passed || 0}</strong></span>
            <span className={styles.summaryFailed}>失败 <strong>{summaries?.failed || 0}</strong></span>
            <span className={styles.summaryUntested}>待复核 <strong>{summaries.review}</strong></span>
            <span className={styles.summaryUntested}>未运行 <strong>{summaries.untested - staleCount}</strong></span>
            {staleCount > 0 && <span className={styles.summaryUntested}>已过期 <strong>{staleCount}</strong></span>}
          </div>
          {currentSelected && currentStatus ? <time>源码核对于 {formatTime(currentStatus.observedAt)}</time> : activeRun ? <time>{formatTime(activeRun.startedAt)}</time> : null}
        </section>
        <WorkspaceLayoutProvider definitions={TEST_COLUMNS} readPersistedLayout={readTestLayout} writePersistedLayout={writeTestLayout}>
          <WorkspaceLayoutTree definition={TEST_COLUMNS} splitProps={{ [TEST_COLUMNS.id]: { className: styles.content, style: { "--domain-accent": "#8290a0" } as CSSProperties } }} renderRegion={region => region === "runs" ? <nav className={styles.runList} aria-label="运行">
              <header className={styles.panelHeader}><h3>运行</h3><span aria-live="polite">{loading ? "读取中…" : ""}</span></header>
              <div className={styles.runControls}><button type="button" className={styles.startRun} onClick={() => void startRun()}>运行{initialTarget ? "当前范围" : "全部测试"}</button><button type="button" className={styles.settingsToggle} onClick={() => setShowScheduling(value => !value)}>{showScheduling ? "收起调度设置" : "并行与资源设置"}</button></div>
              {scheduling ? <section className={styles.queueSummary} aria-live="polite"><strong>同时运行 {scheduling.running.length} / {scheduling.maxParallelTests}</strong><span>等待 {scheduling.queued.length}</span>
                {[...scheduling.running.map(run => ({ ...run, phase: "running" as const })), ...scheduling.queued.map(run => ({ ...run, phase: "queued" as const }))].map(run => {
                  const blockedBy = run.phase === "queued" ? scheduling.running.filter(active => active.resourceTags.some(tag => run.resourceTags.includes(tag))) : [];
                  return <div key={`${run.runId}:${run.testId}`} className={styles.queueItem}><span className={run.phase === "running" ? styles.runningLabel : styles.waitingLabel}>{run.phase === "running" ? "运行中" : "等待中"}</span><span className={styles.queueTitle} title={run.testId}>{run.title}</span><span className={styles.queueTags}>{run.resourceTags.length ? run.resourceTags.join("、") : "无资源标签"}{blockedBy.length ? ` · 标签占用：${blockedBy.map(item => item.title).join("、")}` : run.phase === "queued" ? " · 等待并发空位" : ""}</span><button type="button" onClick={() => void cancelRun(run.runId)}>取消整次运行</button></div>;
                })}
              </section> : null}
              {showScheduling ? <section className={styles.schedulingSettings} aria-label="运行与资源设置">
                <h4>项目运行设置</h4>
                {testExecution ? <div className={styles.settingsFields}><label>运行方式<select value={testExecution.maxParallelTests === 1 ? "serial" : "parallel"} onChange={event => setTestExecution(current => current ? { ...current, maxParallelTests: event.target.value === "serial" ? 1 : Math.max(2, current.maxParallelTests) } : current)}><option value="serial">串行</option><option value="parallel">并行</option></select></label>
                  <label>并发数<input type="number" min={2} max={16} disabled={testExecution.maxParallelTests === 1} value={testExecution.maxParallelTests} onChange={event => setTestExecution(current => current ? { ...current, maxParallelTests: Math.max(2, Math.min(16, Number(event.target.value) || 2)) } : current)} /></label>
                  <label>总超时（分钟）<input type="number" min={1} max={120} value={Math.round(testExecution.timeoutMs / 60_000)} onChange={event => setTestExecution(current => current ? { ...current, timeoutMs: Math.max(60_000, Math.min(7_200_000, (Number(event.target.value) || 15) * 60_000)) } : current)} /></label><button type="button" onClick={() => void saveExecution()} disabled={savingSettings}>保存设置</button></div> : <p className={styles.queueHint}>读取运行设置中…</p>}
                <h4>测试资源标签</h4><p className={styles.queueHint}>相同标签会互斥运行；没有设置的旧项目按串行执行。</p>
                <div className={styles.tagEntryList}>{catalogEntries.map(entry => <div key={entry.id} className={styles.tagEntry}><span title={entry.id}>{entry.title}</span><small>{entry.resourceTags?.length ? entry.resourceTags.join("、") : "无资源标签"}</small><button type="button" onClick={() => beginTagEdit(entry)}>编辑</button></div>)}</div>
                {editingTagsFor ? <div className={styles.tagEditor}><strong>{catalogEntries.find(entry => entry.id === editingTagsFor)?.title}</strong><div className={styles.tagChips}>{tagDraft.map(tag => <button key={tag} type="button" title={`移除 ${tag}`} onClick={() => setTagDraft(current => current.filter(item => item !== tag))}>{tag} ×</button>)}</div><div className={styles.tagInputRow}><input list="test-resource-tag-suggestions" value={tagInput} onChange={event => setTagInput(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addTag(); } }} placeholder="输入标签后回车" aria-label="资源标签" /><datalist id="test-resource-tag-suggestions">{knownTags.filter(tag => !tagDraft.includes(tag)).map(tag => <option key={tag} value={tag} />)}</datalist><button type="button" onClick={() => addTag()}>添加</button></div><button type="button" onClick={() => void saveTags()} disabled={savingSettings}>保存标签</button><button type="button" onClick={() => setEditingTagsFor("")}>关闭</button></div> : null}
                {settingsMessage ? <p className={styles.settingsMessage} role="status">{settingsMessage}</p> : null}
              </section> : null}
              <button type="button" className={`${styles.runItem} ${currentSelected ? styles.runItemSelected : ""}`} onClick={() => { setCaseQuery(""); setSelectedRunId("current"); setSelectedTestId(""); }}>
                <span className={styles.runItemTop}><StateBadge state={currentState} /><small>当前</small></span><span className={styles.runScope}>当前测试项</span><strong>{currentStatus?.summary.total ?? 0} 项</strong><time>{currentStatus ? formatTime(currentStatus.observedAt) : loading ? "读取中…" : "不可用"}</time>
              </button>
              {!loading && !runs.length ? <p className={styles.empty}>{error ? `读取失败：${error}` : "暂无历史运行"}</p> : null}
              {runs.map(run => <button key={run.runId} type="button" className={`${styles.runItem} ${activeRun?.runId === run.runId ? styles.runItemSelected : ""}`} onClick={() => { setCaseQuery(""); setSelectedRunId(run.runId); setSelectedTestId(""); }}>
                <span className={styles.runItemTop}><StateBadge state={run.state} /><small>{shortSha(run.commit)}</small></span><span className={styles.runScope} title={scopeTitle(run.scope, targetLabels, projectName)}>{scopeTitle(run.scope, targetLabels, projectName)}</span><strong>{run.caseCount} 项</strong><time>{formatTime(run.startedAt)}</time>
              </button>)}
              {error && runs.length ? <p className={styles.inlineError}>{error} · 正在自动重试</p> : null}
            </nav> : region === "cases" ? <section className={styles.caseList} aria-label="测试项">
              <header className={styles.panelHeader}><h3>测试项</h3><span>{filteredCases.length}{filteredCases.length !== targetCases.length ? ` / ${targetCases.length}` : ""}</span></header>
              <div className={styles.caseFilters}>
                <input aria-label="搜索测试项" value={caseQuery} onChange={event => setCaseQuery(event.target.value)} placeholder="搜索" />
                <select aria-label="筛选测试状态" value={caseFilter} onChange={event => setCaseFilter(event.target.value as typeof caseFilter)}>
                  <option value="all">全部</option><option value="failed">失败</option><option value="review">待复核</option><option value="untested">未运行</option><option value="passed">通过</option>
                </select>
              </div>
              {renderNode(testTree)}
              {(currentSelected ? Boolean(currentStatus) : Boolean(visibleReport)) && filteredCases.length === 0 ? <p className={styles.caseListEmpty}>{targetCases.length ? "无匹配项" : "无测试项"}</p> : null}
              {!currentSelected && !visibleReport && activeRun && detailLoading ? <p className={styles.caseListEmpty}>读取中…</p> : null}
            </section> : <main className={styles.detail} aria-label="测试详情">
              {activeCase ? <>
                <header className={styles.detailHeader}><div><span className={styles.detailEyebrow}>{activeCase.file || "原生套件"} · {activeCase.testId}</span><h3>{activeCase.title}</h3></div><StateBadge state={testCaseState(activeCase)} freshness={activeCase.freshness} /></header>
                <div className={styles.detailBody}>
              {detailError ? <p className={styles.detailRefreshError}>{detailError} · 正在自动重试</p> : null}
                  <section className={styles.detailSection}><h4>关联目标</h4>{activeCase.targetIds.length ? <div className={styles.targetList}>{activeCase.targetIds.map(id => <code key={id}>{targetLabels.get(id) || id}</code>)}</div> : <p className={styles.muted}>未关联目标</p>}</section>
                  <section className={styles.detailSection}><h4>预期结果</h4><pre className={styles.expectation}>{activeCase.expectedOutput}</pre></section>
                  <section className={styles.detailSection}><h4>实际结果</h4><pre className={styles.actualOutput}>{activeCase.actualOutput}</pre></section>
                  {activeCase.requiresReview ? <section className={styles.reviewBox}><h4>复核 · {activeCase.review.state === "pending" ? "待复核" : activeCase.review.state === "accepted" ? "已接受" : "已拒绝"}</h4>{activeCase.review.rationale ? <p>{activeCase.review.rationale}</p> : null}{activeCase.review.evidence ? <pre>{activeCase.review.evidence}</pre> : null}</section> : null}
                  <section className={styles.detailSection}><h4>诊断与输出</h4><div className={styles.rawEvents}>{activeCase.events.filter(event => event.type !== "test:result").length ? activeCase.events.filter(event => event.type !== "test:result").map((event, index) => <article key={`${event.type}-${index}`}><span>{event.type}</span>{event.message ? <pre>{event.message}</pre> : null}{event.error ? <pre>{JSON.stringify(event.error, null, 2)}</pre> : null}</article>) : <article><span>运行证据</span><pre>{activeCase.actualOutput}</pre></article>}</div></section>
                </div>
              </> : <div className={styles.detailEmpty}><strong>{currentSelected ? currentStatus ? targetCases.length ? "无匹配项" : "当前没有测试结果" : "读取中…" : activeRun && detailLoading ? "读取中…" : activeRun ? detailError || (visibleReport && targetCases.length ? "无匹配项" : "无测试项") : "选择当前状态或历史运行"}</strong>{activeRun && detailError ? <small>正在自动重试</small> : null}</div>}
            </main>}
          />
        </WorkspaceLayoutProvider>
      <div className={styles.resizeHandle} aria-hidden="true" />
    </section>
  </div>;
}
