"use client";

import { lazy, Suspense, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Tabs, WorkspaceLayoutProvider, WorkspaceLayoutTree, type WorkspaceSplitDefinition } from "@a03/workspace-ui";
import type { ArchivePreview } from "../../../../../Backend/src/ProjectData/VersionManagement/archivePreview";
import type { SuperworkProjectData } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import type { CurrentVersionTask, CurrentVersionDocumentReference, RoadmapDocument } from "../../../../../Backend/src/ProjectData/VersionManagement/roadmapContract";
import type { CurrentTestStatus, TestRunSummary } from "../../../../../Backend/src/ProjectValidation/TestRunner/testRunContract";
import type { TestRunScope } from "../../../../../Backend/src/ProjectValidation/TestRunner/testRunContract";
import { MarkdownView } from "../../../ProjectExplorer/shared/MarkdownView";
import { orpc } from "../../../orpc/client";
import { GUIDE_RESOURCES, ProjectGuideResources } from "./ProjectGuideResources";
import { GuideTaskDetail, GuideTaskList, evidenceRun } from "./ProjectGuideTasks";

const TestWindow = lazy(() => import("../../../ProjectTestView/TestWindow/components/TestWindow").then(module => ({ default: module.TestWindow })));

export type ProjectGuideHost = {
  target: HTMLElement;
  style: CSSProperties;
  payload: SuperworkProjectData;
  testStatus: CurrentTestStatus | null;
  revision: number;
  testRequest?: { id: number; target?: TestRunScope };
  onClose: () => void;
};

type Props = ProjectGuideHost & {
  projectKey: string;
  document: RoadmapDocument | null;
  roadmapError: string;
  runs: TestRunSummary[];
  testRunsRevision: number;
  onOpenTask: (task: CurrentVersionTask) => void;
  onOpenDocument: (reference: CurrentVersionDocumentReference) => void;
};

const GUIDE_LAYOUT: WorkspaceSplitDefinition = {
  id: "workflow-overlay", axis: "horizontal", sizes: [0.37, 0.63], minSizes: [148, 240], cascade: false,
  labels: ["目录", "详情"], children: [{ region: "list" }, { region: "description" }],
};

const paths = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  tasks: "M9 5H4v16h16V5h-5 M9 3h6v4H9z M8 14l3 3 5-6",
  workflows: "M12 2 2 7l10 5 10-5z M2 12l10 5 10-5 M2 17l10 5 10-5",
  resources: "M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6 M9 16h6",
  branch: "M6 3v12 M9 18c8 0 9-4 9-9 M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2",
  done: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M7 12l3 3 7-7",
  next: "m9 6 6 6-6 6",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

function GuideRow({ icon, title, hint, date, onClick }: {
  icon: keyof typeof paths; title: string; hint?: string; date?: string; onClick: () => void;
}) {
  return <button type="button" className="guide-row" data-icon={icon} onClick={onClick}>
    <Icon name={icon} /><span>{title}{hint && <small>{hint}</small>}</span>
    {date && <small>{new Date(date).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" })}</small>}
    <Icon name="next" />
  </button>;
}

function useArchivePreview(projectKey: string, revision: number) {
  const [preview, setPreview] = useState<{ data?: ArchivePreview; error?: string }>({});
  const [refresh, setRefresh] = useState(0);
  const reload = () => setRefresh(value => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    void orpc.project.archivePreview({ projectKey }, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setPreview({ data }); })
      .catch(() => { if (!controller.signal.aborted) setPreview({ error: "无法读取 Git 状态，请检查项目目录是否为 Git 仓库根目录。" }); });
    window.addEventListener("focus", reload);
    return () => { controller.abort(); window.removeEventListener("focus", reload); };
  }, [projectKey, revision, refresh]);
  return { preview, reload };
}

function separateTests(payload: SuperworkProjectData, status: CurrentTestStatus | null) {
  if (!status || payload.testCatalogError) return null;
  const registeredIds = new Set(Object.values(payload.testCatalog ?? {}).flat().map(test => test.id));
  return {
    registered: status.cases.filter(test => registeredIds.has(test.testId)),
    native: status.cases.filter(test => !registeredIds.has(test.testId)),
  };
}

function Directory({ title, list, detail, selection, compact }: {
  title: string; list: ReactNode; detail: ReactNode; selection: string; compact: boolean;
}) {
  const menu = <nav className="project-workflow-overlay__list" aria-label={title}><h2>{title}</h2>{list}</nav>;
  const article = <article className="project-workflow-overlay__description" key={selection}>{detail}</article>;
  if (compact) return <div className="guide-compact">{menu}{article}</div>;
  return <WorkspaceLayoutTree definition={GUIDE_LAYOUT} splitProps={{ "workflow-overlay": { className: "project-workflow-overlay__main-split" } }}
    renderRegion={region => region === "list" ? menu : article} />;
}

type Resource = keyof typeof GUIDE_RESOURCES;

export function ProjectWorkflowOverlay({ projectKey, document, payload, style, testStatus, revision, roadmapError, runs, testRunsRevision, testRequest, onOpenTask, onOpenDocument, onClose }: Props) {
  const [tab, setTab] = useState("overview");
  const [taskId, setTaskId] = useState("");
  const [workflowId, setWorkflowId] = useState("");
  const [section, setSection] = useState<Resource>("startup");
  const [testTarget, setTestTarget] = useState<TestRunScope | null>(null);
  const [testReturnTab, setTestReturnTab] = useState("overview");
  const { preview, reload } = useArchivePreview(projectKey, revision);
  const { project } = payload;
  const { workflows } = project;
  const workflow = workflows.find(item => item.id === workflowId) ?? workflows[0];
  const plan = document?.launchPlans.current;
  const tasks = plan?.tasks ?? [];
  const milestones = document?.roadmap.milestones ?? [];
  const openMilestones = milestones.filter(item => item.status !== "completed");
  const completed = tasks.filter(task => task.status === "completed");
  const next = tasks.find(task => task.status === "in_progress") ?? tasks.find(task => task.status === "planned");
  const task = tasks.find(item => item.id === taskId) ?? next ?? tasks[0];
  const recent = completed.map(item => ({ item, date: evidenceRun(item, runs)?.finishedAt }))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")).slice(0, 3);
  const tests = separateTests(payload, testStatus);
  const passed = tests?.registered.filter(test => test.state === "passed").length ?? 0;
  const release = workflows.find(item => item.id === "finish-milestone-and-release");
  const start = workflows.find(item => item.id === "start-or-resume-work");
  const compact = Number(style.width) > 0 && Number(style.width) < 440;
  const taskEmpty = roadmapError || (document ? "当前计划暂无任务。" : "正在读取项目计划…");
  const openWorkflow = (id: string) => { setWorkflowId(id); setTab("workflows"); };
  const openResource = (id: Resource) => { setSection(id); setTab("resources"); };
  const openTask = (id: string) => { setTaskId(id); setTab("tasks"); };
  const openTests = (target?: TestRunScope) => { setTestReturnTab(tab === "tests" ? "overview" : tab); setTestTarget(target ?? null); setTab("tests"); };
  const closeTests = () => { setTestTarget(null); setTab(testReturnTab === "tests" ? "overview" : testReturnTab); };
  const openDocument = (reference: CurrentVersionDocumentReference) => { onClose(); onOpenDocument(reference); };

  useEffect(() => {
    if (!testRequest) return;
    setTestReturnTab("tasks");
    setTestTarget(testRequest.target ?? null);
    setTab("tests");
  }, [testRequest]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && tab !== "tests") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, tab]);

  const overview = <section className="project-workflow-overlay__purpose">
    <div className="guide-spread">
      <h2><Icon name="workflows" />{project.name}</h2>
      {plan?.tag && <span className="guide-badge">{plan.tag}</span>}
    </div>
    <MarkdownView markdown={project.purposeMarkdown} className="project-graph__purpose-content" />
    <div className="guide-metrics">
      <button type="button" onClick={() => setTab("tasks")}><strong>{plan ? completed.length : "—"} {plan && <small>/ {tasks.length}</small>}</strong>任务已完成</button>
      <button type="button" onClick={() => openResource("archive")}><strong>{document ? openMilestones.length : "—"} <small>个</small></strong>里程碑未归档</button>
      <button type="button" onClick={() => openTests()}>
        <strong className={tests?.registered.length && passed === tests.registered.length ? "guide-success" : ""}>{tests ? passed : "—"} {tests && <small>/ {tests.registered.length}</small>}</strong>登记测试通过
      </button>
    </div>
    <div className="guide-spread"><h3>收尾检查</h3>
      {release && <button className="guide-link" type="button" onClick={() => openWorkflow(release.id)}>验收与发布流程 <Icon name="next" /></button>}
    </div>
    <div className="guide-checks">
      {!document && <p className="guide-muted">{taskEmpty}</p>}
      {next && <GuideRow icon="tasks" title={next.title} hint={next.status === "in_progress" ? "进行中 · 查看完成标准和验收记录" : "计划中 · 查看任务说明"} onClick={() => openTask(next.id)} />}
      {tests && passed < tests.registered.length && <GuideRow icon="tasks" title={`核对 ${tests.registered.length - passed} 项未通过的登记测试`} onClick={() => openTests()} />}
      {!tests && <GuideRow icon="tasks" title="暂未取得登记测试状态" hint={payload.testCatalogError} onClick={() => openTests()} />}
      <GuideRow icon={preview.data && !preview.data.changes.length ? "done" : "branch"}
        title={preview.data?.changes.length ? "核对归档范围" : "归档预览"}
        hint={preview.data ? `${preview.data.branch || "HEAD 分离"} · ${preview.data.changes.length ? `${preview.data.changes.length} 个文件有变更` : "工作区没有改动"}` : preview.error || "正在读取 Git 状态…"}
        onClick={() => openResource("archive")} />
      {tests?.native.some(test => test.freshness === "stale") && <GuideRow icon="clock" title={`查看 ${tests.native.filter(test => test.freshness === "stale").length} 条过期子用例`} hint="与登记测试一起查看" onClick={() => openTests()} />}
      {(payload.rootErrors.length > 0 || payload.rootWarnings.length > 0) && <GuideRow icon="resources" title="检查项目文档" hint={`${payload.rootErrors.length} 个错误 · ${payload.rootWarnings.length} 个警告`} onClick={() => openResource("version")} />}
    </div>
    {recent.length > 0 && <>
      <div className="guide-spread"><h3>{recent.every(item => item.date) ? "最近验收的任务" : "已完成的任务"}</h3>
        <button type="button" className="guide-link" onClick={() => setTab("tasks")}>全部任务 <Icon name="next" /></button>
      </div>
      {recent.map(({ item, date }) => <GuideRow key={item.id} icon="done" title={item.title} date={date} onClick={() => openTask(item.id)} />)}
    </>}
    <footer className="guide-spread"><small>项目概览{plan && ` · ${plan.summary}`}</small>
      {start && <button className="guide-link" type="button" onClick={() => openWorkflow(start.id)}>开始或继续工作 <Icon name="next" /></button>}
    </footer>
  </section>;

  return <section className="project-workflow-overlay" style={style} role="dialog" aria-label={`${project.name} 项目说明`}>
    <WorkspaceLayoutProvider definitions={GUIDE_LAYOUT}>
      <Tabs ariaLabel="项目说明分类" className="guide-tabs" listClassName="guide-tablist" tabClassName="guide-tab" panelClassName="guide-panel"
        value={tab} onValueChange={value => { if (value === "tests") { setTestReturnTab(tab === "tests" ? "overview" : tab); setTestTarget(null); } setTab(value); }} items={[
          { id: "overview", label: <><Icon name="overview" />概览</>, content: overview },
          { id: "tasks", label: <><Icon name="tasks" />任务 {plan && <small>{tasks.length}</small>}</>, content:
            <Directory title="里程碑与任务" compact={compact} selection={task?.id ?? ""}
              list={milestones.length ? <GuideTaskList tasks={tasks} milestones={milestones} selected={task} onSelect={setTaskId} /> : <p className="guide-muted">{taskEmpty}</p>}
              detail={task ? <GuideTaskDetail projectKey={projectKey} task={task} payload={payload} milestones={milestones}
                run={evidenceRun(task, runs)} onOpenTask={onOpenTask} onOpenDocument={openDocument} /> : <p className="guide-muted">{taskEmpty}</p>} /> },
          { id: "workflows", label: <><Icon name="workflows" />工作流 <small>{workflows.length}</small></>, content:
            <Directory title="工作流说明" compact={compact} selection={workflow?.id ?? ""}
              list={workflows.map(item => <button key={item.id} type="button" className="project-workflow-overlay__item" aria-current={workflow?.id === item.id || undefined} onClick={() => setWorkflowId(item.id)}>{item.title}</button>)}
              detail={workflow ? <><h2>{workflow.title}</h2><MarkdownView markdown={workflow.descriptionMarkdown} className="project-workflow-overlay__markdown" /></>
                : <p className="guide-muted">此项目尚未添加工作流说明。</p>} /> },
          { id: "tests", label: <><Icon name="done" />测试 {tests && <small>{passed}/{tests.registered.length}</small>}</>, content:
            <Suspense fallback={<p className="guide-muted">正在加载项目测试…</p>}><TestWindow key={testTarget ? JSON.stringify(testTarget) : "project"} projectKey={projectKey} projectId={project.id} projectName={project.name} environments={payload.environments.map(({ id, name }) => ({ id, name }))} externalEnvironments={project.projectGraph.externalEnvironments} domains={payload.environments.flatMap(environment => environment.domains)} testCatalog={payload.testCatalog} testRunsRevision={testRunsRevision} initialTarget={testTarget ?? undefined} embedded onClose={closeTests} /></Suspense> },
          { id: "resources", label: <><Icon name="resources" />资料</>, content:
            <Directory title="项目资料" compact={compact} selection={section}
              list={(Object.keys(GUIDE_RESOURCES) as Resource[]).map(id => <button key={id} type="button" className="project-workflow-overlay__item" aria-current={section === id || undefined} onClick={() => setSection(id)}>{GUIDE_RESOURCES[id]}</button>)}
              detail={<ProjectGuideResources section={section} payload={payload} archive={preview} document={document} onOpenDocument={openDocument} onRefreshArchive={reload} />} /> },
        ]} />
    </WorkspaceLayoutProvider>
  </section>;
}
