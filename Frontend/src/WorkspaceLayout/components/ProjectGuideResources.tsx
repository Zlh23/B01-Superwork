import type { SuperworkProjectData } from "../../../../Backend/src/ProjectData/localWorkspaceContract";
import type { CurrentVersionDocumentReference, RoadmapDocument } from "../../../../Backend/src/ProjectData/roadmapContract";
import type { TestCaseResult } from "../../../../Backend/src/ProjectValidation/testRunContract";
import type { ArchivePreview } from "../../../../Backend/src/ProjectData/archivePreview";
import { MarkdownView } from "../../ProjectExplorer/components/MarkdownView";
import { relatedDocumentLabel } from "./LaunchPlanTaskView";
import styles from "./ProjectGuideResources.module.css";

export const GUIDE_RESOURCES = {
  startup: "启动与连接",
  registered: "登记测试",
  native: "原生子用例",
  archive: "归档预览",
  modules: "模块清单",
  version: "版本与文档",
} as const;

type Section = keyof typeof GUIDE_RESOURCES;
type TestLists = { registered: TestCaseResult[]; native: TestCaseResult[] } | null;
type Archive = { data?: ArchivePreview; error?: string };
type Props = {
  section: Section;
  payload: SuperworkProjectData;
  document: RoadmapDocument | null;
  tests: TestLists;
  archive: Archive;
  onOpenDocument: (ref: CurrentVersionDocumentReference) => void;
  onRefreshArchive: () => void;
};

const stateLabel: Record<TestCaseResult["state"], string> = { passed: "通过", failed: "失败", review: "待复核", untested: "未测" };
const stateClass: Record<TestCaseResult["state"], string> = { passed: "guide-success", failed: "guide-warn", review: "guide-warn", untested: "guide-muted" };

function testFile(test: TestCaseResult): string {
  return test.file ?? test.testId.split("#", 1)[0];
}

function ResourceLink({ reference, payload, onOpenDocument }: { reference: CurrentVersionDocumentReference; payload: SuperworkProjectData; onOpenDocument: Props["onOpenDocument"] }) {
  const domains = payload.environments.flatMap(environment => environment.domains);
  return <button type="button" className="guide-link" onClick={() => onOpenDocument(reference)}>{relatedDocumentLabel(reference, payload.environments, domains)}</button>;
}

function TestEvidence({ test }: { test: TestCaseResult }) {
  return <details className={styles.testDetail}>
    <summary><span className={stateClass[test.state]}>{stateLabel[test.state]}</span> <strong>{test.title}</strong><span className="guide-muted"> · {test.testId}</span></summary>
    <dl className={styles.evidence}>
      <dt>最新 Run ID</dt><dd>{test.latestRunId ?? "尚无运行记录"}</dd>
      <dt>预期输出</dt><dd>{test.expectedOutput}</dd>
      <dt>实际输出</dt><dd>{test.actualOutput}</dd>
      {test.freshness ? <><dt>证据新鲜度</dt><dd>{test.freshness === "stale" ? "过期" : test.freshness === "current" ? "有效" : test.freshness === "never" ? "从未运行" : "未运行"}</dd></> : null}
    </dl>
  </details>;
}

function archiveStatus(status: string): string {
  if (status === "??") return "未跟踪";
  const x = status[0] ?? " ";
  const y = status[1] ?? " ";
  const label = (value: string) => ({ A: "新增", M: "修改", D: "删除", R: "重命名", C: "复制", U: "冲突", "?": "未跟踪", "!": "忽略" } as Record<string, string>)[value] ?? "未变";
  return x === " " ? label(y) : y === " " ? label(x) : `${label(x)} · ${label(y)}`;
}

export function ProjectGuideResources({ section, payload, document, tests, archive, onOpenDocument, onRefreshArchive }: Props) {
  if (section === "startup") return <div className={styles.content}>
    <h3>{GUIDE_RESOURCES.startup}</h3>
    <MarkdownView markdown={payload.project.startupInstructionsMarkdown} className={styles.markdown} />
  </div>;

  if (section === "registered") return <div className={styles.content}>
    <h3>{GUIDE_RESOURCES.registered}</h3>
    {!tests ? <p className="guide-muted">暂未取得测试状态</p> : tests.registered.length ? <div className={styles.testList}>{tests.registered.map(test => <TestEvidence key={test.testId} test={test} />)}</div> : <p className="guide-muted">此项目没有登记测试。</p>}
  </div>;

  if (section === "native") {
    const groups = new Map<string, TestCaseResult[]>();
    for (const test of tests?.native ?? []) {
      const file = testFile(test);
      groups.set(file, [...(groups.get(file) ?? []), test]);
    }
    return <div className={styles.content}>
      <h3>{GUIDE_RESOURCES.native}</h3>
      {!tests ? <p className="guide-muted">暂未取得测试状态</p> : groups.size ? [...groups.entries()].map(([file, cases]) => <details className={styles.fileGroup} key={file}>
        <summary>{file} <span className="guide-muted">· {cases.length} 项 · 有效 {cases.filter(test => test.freshness === "current").length} · 过期 {cases.filter(test => test.freshness === "stale").length}</span></summary>
        <div className={styles.testList}>{cases.map(test => <TestEvidence key={test.testId} test={test} />)}</div>
      </details>) : <p className="guide-muted">没有原生测试子用例。</p>}
    </div>;
  }

  if (section === "archive") {
    const groups = new Map<string, Array<{ status: string; path: string; previousPath?: string }>>();
    for (const change of archive.data?.changes ?? []) {
      const category = change.path.includes("/") ? change.path.split("/")[0] : "根目录";
      groups.set(category, [...(groups.get(category) ?? []), change]);
    }
    return <div className={styles.content}>
      <div className={styles.heading}><h3>{GUIDE_RESOURCES.archive}</h3><button type="button" className="guide-link" onClick={onRefreshArchive}>刷新</button></div>
      {archive.error ? <p className="guide-warn">{archive.error}</p> : archive.data ? <>
        <p className="guide-muted">{archive.data.branch ? `分支 ${archive.data.branch}` : "HEAD 分离"} · HEAD {archive.data.head || "无提交"} · {archive.data.changes.length} 个文件</p>
        {groups.size ? [...groups.entries()].map(([category, changes]) => <section className={styles.group} key={category}>
          <h4>{category} <span className="guide-muted">· {changes.length} 个文件</span></h4>
          <ul className={styles.list}>{changes.map((change, index) => <li key={`${change.path}-${index}`}><span className={styles.status}>{archiveStatus(change.status)}</span> <code>{change.path}</code>{change.previousPath ? <span className="guide-muted"> ← {change.previousPath}</span> : null}</li>)}</ul>
        </section>) : <p className="guide-muted">工作区没有未归档改动。</p>}
      </> : <p className="guide-muted">归档预览正在加载。</p>}
      <p className="guide-muted">此处只读展示工作区状态，不会提交或修改文件。</p>
    </div>;
  }

  if (section === "modules") return <div className={styles.content}>
    <h3>{GUIDE_RESOURCES.modules}</h3>
    {payload.environments.map(environment => <section className={styles.group} key={environment.id}>
      <h4>{environment.name}</h4>
      {environment.domains.map(domain => <div className={styles.module} key={domain.id}>
        <ResourceLink reference={{ kind: "domain", id: domain.id }} payload={payload} onOpenDocument={onOpenDocument} />
        <span className="guide-muted">{domain.features.length} 功能 · {domain.data.length} 数据 · {domain.interfaces.length} 接口</span>
      </div>)}
    </section>)}
  </div>;

  const references: CurrentVersionDocumentReference[] = [
    ...payload.environments.map(item => ({ kind: "environment" as const, id: item.id })),
    ...payload.environments.flatMap(environment => environment.domains.flatMap(domain => [
      { kind: "domain" as const, id: domain.id },
      ...domain.features.map(item => ({ kind: "feature" as const, domainId: domain.id, id: item.id })),
      ...domain.data.map(item => ({ kind: "data" as const, domainId: domain.id, id: item.id })),
      ...domain.interfaces.map(item => ({ kind: "interface" as const, domainId: domain.id, id: item.id })),
    ])),
  ];
  return <div className={styles.content}>
    <h3>{GUIDE_RESOURCES.version}</h3>
    {document ? <>
      <p><strong>{document.launchPlans.current.tag}</strong> <span className="guide-muted">· {document.launchPlans.current.summary}</span></p>
      {document.launchPlans.current.overview ? <MarkdownView markdown={document.launchPlans.current.overview} className={styles.markdown} /> : null}
      <p className="guide-muted">当前 Plan 引用 {document.launchPlans.current.tasks.length} 项任务、{document.launchPlans.current.milestoneIds.length} 个里程。</p>
    </> : <p className="guide-muted">版本与文档信息正在加载或暂不可用。</p>}
    {payload.rootErrors.length ? <section className={styles.group}><h4 className="guide-warn">根目录错误 · {payload.rootErrors.length}</h4><ul className={styles.list}>{payload.rootErrors.map((item, index) => <li key={`error-${index}`}>{item}</li>)}</ul></section> : null}
    {payload.rootWarnings.length ? <section className={styles.group}><h4 className="guide-warn">根目录警告 · {payload.rootWarnings.length}</h4><ul className={styles.list}>{payload.rootWarnings.map((item, index) => <li key={`warning-${index}`}>{item}</li>)}</ul></section> : null}
    <p>工作区文档共 {references.length} 项：Environment {payload.environments.length}、Domain {payload.environments.reduce((n, e) => n + e.domains.length, 0)}、Feature {payload.environments.reduce((n, e) => n + e.domains.reduce((m, d) => m + d.features.length, 0), 0)}、Data {payload.environments.reduce((n, e) => n + e.domains.reduce((m, d) => m + d.data.length, 0), 0)}、Interface {payload.environments.reduce((n, e) => n + e.domains.reduce((m, d) => m + d.interfaces.length, 0), 0)}。</p>
    <ul className={styles.list}>{references.map(reference => <li key={`${reference.kind}-${"domainId" in reference ? reference.domainId : ""}-${reference.id}`}><ResourceLink reference={reference} payload={payload} onOpenDocument={onOpenDocument} /></li>)}</ul>
  </div>;
}
