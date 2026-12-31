import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { DocumentWorkbench } from "../../../src/WorkspaceLayout/DocumentWorkbench/components/DocumentWorkbench.tsx";
import { parseInterfaceContractMarkdown } from "../../../../Backend/src/ProjectData/ProjectStorage/interfaceContract.ts";
import { focusToken } from "../../../src/WorkspaceLayout/FocusNavigation/navigation/focusModel.ts";

const projectName = "sample";
const layoutStyles = readFileSync(new URL("../../../src/WorkspaceLayout/DocumentWorkbench/layout.css", import.meta.url), "utf8");
const documentStyles = readFileSync(new URL("../../../src/ProjectExplorer/ProjectBrowser/documents.css", import.meta.url), "utf8");

function makeSnapshot({ sourceInventory = [{ path: "Sample Environment/src/Workspace/index.ts", lineCount: 8 }], workflows = [], testCatalog } = {}) {
  const domainId = "workspace-domain";
  const environmentId = "workspace-environment";
  const feature = { id: "feature-a", title: "项目选择行为", prototype: "## 独立验证\n用最小输入验证行为。", prototypeDirectory: ".prototype/workspace-domain/feature-a", prototypeDirectoryExists: false, sections: [
    { title: "行为", contentMarkdown: "选择项目后加载完整快照。" },
    { title: "失败处理", contentMarkdown: "失败时保留可重试入口。" },
  ] };
  const descriptionMarkdown = "## 描述\n读取指定项目的完整快照。\n\n## 输入\nname: string\n\n## 输出\nProjectSnapshot\n\n## 输入示例\n```json\n{\"name\":\"sample\"}\n```\n\n## 输出示例\n```json\n{\"project\":{}}\n```";
  const iface = { id: "read-project", title: "读取项目", subtitle: "GET /api/project", descriptionMarkdown, parsedContract: parseInterfaceContractMarkdown(descriptionMarkdown), scope: "internal" };
  const component = { id: "workspace-component", domainId, title: "Workspace", intro: "Component 简介。", data: [], features: [feature, { id: "feature-b", title: "静态显示行为", sections: [{ title: "行为", contentMarkdown: "没有额外内容。" }] }], functions: [iface], sourceInventory };
  return {
    project: {
      id: projectName,
      name: "Sample Project",
      purposeMarkdown: "A sample workbench.",
      startupInstructionsMarkdown: "npm run dev",
      workflows,
      projectGraph: {
        environments: [{ id: environmentId, name: "Sample Environment" }],
        externalEnvironments: [{ id: "agent", name: "Agent" }],
        domains: [{ id: domainId, environmentId, name: "Workspace", accent: "#28a9a0" }],
        components: [{ id: component.id, domainId, title: component.title, accent: "#28a9a0" }],
        interfaces: [{ interfaceId: iface.id, definitionDomainId: domainId, callers: [{ externalEnvironmentId: "agent" }], title: iface.title, name: iface.subtitle }],
        callbackRelations: [], communications: [], domainRelations: [],
      },
    },
    environments: [{
      id: environmentId,
      name: "Sample Environment",
      file: "environments/sample-environment.json",
      introduction: "Environment 简介。",
      domains: [{
        id: domainId,
        environmentId,
        name: "Workspace",
        intro: "Domain 简介。",
        sourceInventory,
        components: [component],
        data: [],
        features: component.features,
        interfaces: [iface],
      }],
    }],
    ...(testCatalog ? { testCatalog } : {}),
    rootErrors: [],
    rootWarnings: [],
  };
}

async function mountWorkbench(t, query = "", { sourceInventory, ownedTests = [], cases = [], testCatalog, workflows = [], tasks = [], milestones = [], archivePreview = { branch: "main", head: "abc123", changes: [{ status: " M", path: ".Superwork/project.json" }] } } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: `http://localhost/?project=sample${query}` });
  const style = dom.window.document.createElement("style");
  style.textContent = `${layoutStyles}\n${documentStyles}`;
  dom.window.document.head.append(style);
  const eventSources = [];
  const rpcEventUrls = [];
  const archivePreviewCalls = [];
  class TestEventSource {
    constructor(url) { this.url = String(url); this.listeners = new Map(); eventSources.push(this); }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    close() {}
  }
  const names = ["window", "document", "localStorage", "fetch", "Element", "HTMLElement", "MutationObserver", "ResizeObserver", "Event", "CustomEvent", "EventSource", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "IS_REACT_ACT_ENVIRONMENT"];
  const saved = Object.fromEntries(names.map(name => [name, globalThis[name]]));
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    MutationObserver: dom.window.MutationObserver,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    EventSource: TestEventSource,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: callback => setTimeout(() => callback(0), 0),
    cancelAnimationFrame: clearTimeout,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), "http://localhost/");
    if (url.pathname.startsWith("/api/rpc/")) {
      const procedure = url.pathname.slice("/api/rpc/".length);
      if (procedure === "project/read") return Response.json({ json: makeSnapshot({ sourceInventory, workflows, testCatalog }) });
      if (procedure === "project/source") return Response.json({ json: { content: "export const value = 1;\n", path: JSON.parse(init?.body || "{}").json?.path || "" } });
      if (procedure === "projects/list") return Response.json({ json: { projects: [{ id: projectName, name: "Sample Project" }], root: "/tmp" } });
      if (procedure === "roadmap/read") return Response.json({ json: { document: { schemaVersion: 6, roadmap: { milestones }, launchPlans: { current: { summary: "测试计划", overview: "", milestoneIds: milestones.map(item => item.id), tasks } } } } });
      if (procedure === "roadmap/versions") return Response.json({ json: { versions: [], tag: "", commit: "", launchPlan: null, milestones: [], hasSnapshot: false, hasLaunchPlan: false } });
      if (procedure === "project/archivePreview") { archivePreviewCalls.push(JSON.parse(init?.body || "{}").json || {}); return Response.json({ json: archivePreview }); }
      if (procedure === "testRuns/list") return Response.json({ json: { runs: [] } });
      if (procedure === "testRuns/current") return Response.json({ json: {
        projectKey: projectName, observedAt: "2026-12-28T00:00:00.000Z", sourceRevision: "a".repeat(64),
        state: cases.some(item => item.state === "failed") ? "failed" : cases.length ? "passed" : "untested",
        summary: {
          total: cases.length,
          passed: cases.filter(item => item.state === "passed").length,
          failed: cases.filter(item => item.state === "failed").length,
          review: cases.filter(item => item.state === "review").length,
          untested: cases.filter(item => item.state === "untested").length,
        },
        ownedTests, cases,
      } });
      if (procedure === "events/subscribe") { rpcEventUrls.push(url.pathname); return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ json: { type: "ready", project: "", revision: 0, areas: [] } }) + "\n\n")); controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ json: { type: "snapshot", project: "", revision: 1, areas: ["catalog"] } }) + "\n\n")); } }), { headers: { "content-type": "text/event-stream" } }); }
      return Response.json({ json: {} });
    }
    if (url.pathname === "/api/project") return Response.json(makeSnapshot({ sourceInventory, workflows, testCatalog }));
    if (url.pathname === "/api/project/source") return Response.json({ content: "export const value = 1;\n" });
    if (url.pathname === "/api/projects") return Response.json({ projects: [{ id: projectName, name: "Sample Project" }] });
    if (url.pathname === "/api/roadmap" && url.searchParams.has("versions")) return Response.json({ versions: [] });
    if (url.pathname === "/api/roadmap" && url.searchParams.has("tag")) return Response.json({ tag: url.searchParams.get("tag"), commit: "", launchPlan: null, hasSnapshot: false, hasLaunchPlan: false });
    if (url.pathname === "/api/roadmap") return Response.json({
      projectKey: projectName,
      path: ".Superwork/roadmap.json",
      document: { schemaVersion: 6, roadmap: { milestones }, launchPlans: { current: { summary: "测试计划", overview: "", milestoneIds: milestones.map(item => item.id), tasks } } },
    });
    if (url.pathname === "/api/test-runs") return Response.json({ runs: [] });
    if (url.pathname === "/api/test-runs/current") return Response.json({ ownedTests, cases });
    return Response.json({ error: "Not found" }, { status: 404 });
  };
  const root = createRoot(dom.window.document.getElementById("root"));
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  t.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    Object.assign(globalThis, saved);
  });
  await act(async () => { root.render(React.createElement(DocumentWorkbench, { initialProjects: [{ id: projectName, name: "Sample Project" }] })); await flush(); await flush(); });
  return { dom, flush, eventSources, rpcEventUrls, archivePreviewCalls };
}

test("Selecting a Feature renders its structured details in the reader", async t => {
  const { dom, flush } = await mountWorkbench(t);
  assert.match(dom.window.document.querySelector(".component-summary")?.textContent || "", /Component 简介。/u, "the selected Component introduction appears in the Component detail area");
  const feature = [...dom.window.document.querySelectorAll(".feature-card")].find(card => card.textContent.includes("项目选择行为"));
  assert.ok(feature, "Feature card is rendered from the Environment snapshot");
  await act(async () => { feature.querySelector(".feature-card__title").click(); await flush(); });
  assert.match(dom.window.document.querySelector(".feature-details")?.textContent || "", /行为/);
  assert.match(dom.window.document.querySelector(".feature-details")?.textContent || "", /失败处理/);
  assert.match(dom.window.document.querySelector(".feature-details")?.textContent || "", /保留可重试入口/);
});

test("A focused Interface opens its shared detail reader", async t => {
  const focus = focusToken("f", JSON.stringify(["Sample Environment", "Workspace", "read-project"]));
  const { dom } = await mountWorkbench(t, `&focus=${focus}`);
  assert.match(dom.window.document.querySelector(".interface-feature-details")?.textContent || "", /读取指定项目的完整快照/);
  assert.match(dom.window.document.querySelector(".interface-feature-details")?.textContent || "", /ProjectSnapshot/);
});

test("Selecting a source file shows its contents in Details without a Source tab", async t => {
  const { dom, flush } = await mountWorkbench(t);
  assert.equal(dom.window.document.querySelector("[id$='-tab-source']"), null);
  const sourceFile = dom.window.document.querySelector(".domain-design-source-item[title='Sample Environment/src/Workspace/index.ts']");
  assert.ok(sourceFile, "source files remain selectable from the Domain view");
  await act(async () => { sourceFile.click(); await flush(); await flush(); });
  assert.equal(new URL(dom.window.location.href).searchParams.get("reader"), "details");
  assert.ok(new URL(dom.window.location.href).searchParams.get("source"));
  assert.match(dom.window.document.querySelector(".source-reader")?.textContent || "", /Sample Environment\/src\/Workspace\/index\.ts/);
  assert.match(dom.window.document.querySelector(".source-reader")?.textContent || "", /export const value = 1/);
});

test("Feature prototype has its own reader tab and keeps the selected Feature", async t => {
  const { dom, flush } = await mountWorkbench(t);
  const feature = [...dom.window.document.querySelectorAll(".feature-card")].find(card => card.textContent.includes("项目选择行为"));
  await act(async () => { feature.querySelector(".feature-card__title").click(); await flush(); });
  const prototypeTab = dom.window.document.querySelector("[id$='-tab-prototype']");
  assert.ok(prototypeTab);
  assert.equal(dom.window.document.querySelector(".feature-details")?.textContent.includes("原型制作说明") || false, false);
  await act(async () => { prototypeTab.click(); await flush(); });
  assert.equal(new URL(dom.window.location.href).searchParams.get("reader"), "prototype");
  assert.equal(prototypeTab.getAttribute("aria-selected"), "true");
  assert.match(dom.window.document.querySelector(".feature-prototype-panel")?.textContent || "", /独立验证/u);
  assert.match(dom.window.document.querySelector(".feature-prototype-panel")?.textContent || "", /尚未创建/u);
  assert.match(dom.window.document.querySelector('.feature-card[data-entity-type="feature"] .feature-card__title')?.textContent || "", /项目选择行为/u);
});

test("Reader tabs follow the selected element's available content", async t => {
  const { dom, flush } = await mountWorkbench(t, "", {
    ownedTests: [{ id: "feature-test", owner: { kind: "feature", domainId: "workspace-domain", id: "feature-a" } }],
  });
  const document = dom.window.document;
  assert.ok(document.querySelector("[id$='-tab-details']"));
  assert.equal(document.querySelector("[id$='-tab-source']"), null);
  assert.equal(document.querySelector("[id$='-tab-tests']"), null, "tests stay hidden until a matching Feature is selected");

  const prototypeFeature = [...document.querySelectorAll(".feature-card")].find(card => card.textContent.includes("项目选择行为"));
  await act(async () => { prototypeFeature.querySelector(".feature-card__title").click(); await flush(); await flush(); });
  assert.ok(document.querySelector("[id$='-tab-prototype']"));
  assert.ok(document.querySelector("[id$='-tab-tests']"));
  await act(async () => { document.querySelector("[id$='-tab-tests']").click(); await flush(); });
  assert.equal(new URL(dom.window.location.href).searchParams.get("reader"), "tests");

  const plainFeature = [...document.querySelectorAll(".feature-card")].find(card => card.textContent.includes("静态显示行为"));
  await act(async () => { plainFeature.querySelector(".feature-card__title").click(); await flush(); await flush(); });
  assert.equal(document.querySelector("[id$='-tab-prototype']"), null);
  assert.equal(document.querySelector("[id$='-tab-tests']"), null);
  assert.equal(new URL(dom.window.location.href).searchParams.get("reader"), "details");
  assert.equal(document.querySelector("[id$='-tab-details']").getAttribute("aria-selected"), "true");
});

test("Source content is not shown until a file is selected", async t => {
  const { dom, flush } = await mountWorkbench(t, "", { sourceInventory: [] });
  await act(async () => { await flush(); await flush(); });
  assert.equal(dom.window.document.querySelector("[id$='-tab-source']"), null);
  assert.equal(dom.window.document.querySelector(".source-reader"), null);
  assert.ok(dom.window.document.querySelector("[id$='-tab-details']"));
});

test("Project explanation opens the overview overlay and preserves workflow navigation and close behavior", async t => {
  const workflows = [
    { id: "start-here", title: "第一次启动", descriptionMarkdown: "安装依赖并连接本地 MCP。" },
    { id: "change-project", title: "开始项目工作", descriptionMarkdown: "先定位任务，再实现和验证。" },
  ];
  const { dom, flush } = await mountWorkbench(t, "", { workflows });
  const focusedFeature = [...dom.window.document.querySelectorAll(".feature-card")].find(card => card.textContent.includes("项目选择行为"));
  await act(async () => { focusedFeature.querySelector(".feature-card__title").click(); await flush(); });
  assert.ok(dom.window.document.querySelector(".feature-details"), "a document is focused before opening project information");
  const root = dom.window.document.querySelector(".workbench-root");
  const split = dom.window.document.querySelector(".workbench-split");
  const middle = dom.window.document.querySelector(".workbench-middle");
  const rect = (left, top, right, bottom) => ({ x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top, toJSON: () => ({}) });
  root.getBoundingClientRect = () => rect(0, 0, 1200, 700);
  split.getBoundingClientRect = () => rect(20, 30, 1180, 680);
  middle.getBoundingClientRect = () => rect(400, 30, 650, 680);

  const trigger = dom.window.document.querySelector(".project-graph__purpose-trigger");
  assert.ok(trigger);
  assert.equal(trigger.textContent, "项目说明");
  assert.equal(trigger.hasAttribute("title"), false, "the toggle has no native hover tooltip");
  assert.match(layoutStyles, /\.project-graph__purpose-trigger \{[^}]*width:88px;height:34px/);
  assert.match(layoutStyles, /\.project-workflow-overlay__purpose,\.project-workflow-overlay__list,\.project-workflow-overlay__description \{[^}]*border:0;border-radius:0;background:transparent/);
  await act(async () => { trigger.click(); await flush(); });
  const overlay = dom.window.document.querySelector(".project-workflow-overlay");
  assert.ok(overlay);
  assert.equal(overlay.getAttribute("role"), "dialog");
  assert.equal(overlay.style.left, "20px");
  assert.equal(overlay.style.width, "630px", "overlay spans the Project and Domain columns");
  const close = dom.window.document.querySelector(".project-graph__purpose-trigger");
  assert.equal(close, trigger, "the same button node remains in place across both states");
  assert.equal(close.parentElement, root, "the toggle is rendered as an overlay sibling at workbench root level");
  assert.match(layoutStyles, /\.project-graph__purpose-trigger \{position:absolute;z-index:31;/, "the root-level toggle stacks above the workflow overlay");
  assert.equal(close.textContent, "关闭");
  assert.equal(close.hasAttribute("title"), false, "the close state also has no native hover tooltip");
  assert.equal(close.getAttribute("aria-expanded"), "true");
  assert.ok(close.compareDocumentPosition(overlay.querySelector(".project-workflow-overlay__purpose h2")) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, "project purpose appears after the fixed toggle button");
  const tabs = [...overlay.querySelectorAll('[role="tab"]')];
  assert.deepEqual(tabs.map(tab => tab.textContent.trim().split(/\s+/u)[0]), ["概览", "任务", "工作流", "测试", "资料"]);
  assert.equal(tabs[0].getAttribute("aria-selected"), "true", "overview is selected by default");
  assert.match(overlay.textContent || "", /A sample workbench\./);
  assert.match(overlay.textContent || "", /项目概览/);
  await act(async () => { tabs[2].click(); await flush(); });
  assert.equal(tabs[2].getAttribute("aria-selected"), "true");
  const separators = [...overlay.querySelectorAll('[role="separator"]')];
  assert.equal(separators.length, 1, "the workflow tab keeps its draggable left-right divider");
  assert.ok(separators.every(separator => separator.getAttribute("aria-label")), "the divider has an accessible label");
  assert.equal(overlay.querySelector(".project-workflow-overlay__list h2")?.textContent, "工作流说明");
  assert.deepEqual([...overlay.querySelectorAll(".project-workflow-overlay__item")].map(item => item.textContent), ["第一次启动", "开始项目工作"]);
  assert.match(overlay.querySelector(".project-workflow-overlay__description")?.textContent || "", /安装依赖并连接本地 MCP。/);
  for (const tab of [tabs[1], tabs[3]]) {
    await act(async () => { tab.click(); await flush(); });
    const tabSeparators = [...overlay.querySelectorAll('[role="separator"]')];
    assert.equal(tabSeparators.length, tab.textContent.includes("测试") ? 2 : 1, `${tab.textContent.trim()} keeps its expected draggable dividers`);
    assert.ok(tabSeparators[0].getAttribute("aria-label"));
  }
  await act(async () => { tabs[2].click(); await flush(); });

  await act(async () => { overlay.querySelectorAll(".project-workflow-overlay__item")[1].click(); await flush(); });
  assert.match(overlay.querySelector(".project-workflow-overlay__description")?.textContent || "", /先定位任务，再实现和验证。/);
  await act(async () => { close.click(); await flush(); });
  assert.equal(dom.window.document.querySelector(".project-workflow-overlay"), null, "the close control dismisses the overlay from its top-left entry position");
  assert.equal(dom.window.document.querySelector(".project-graph__purpose-trigger"), trigger, "the entry stays in the exact same DOM position when closed");
  assert.equal(trigger.textContent, "项目说明");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.ok(dom.window.document.querySelector(".feature-details"), "closing the overlay preserves the underlying document focus");
  await act(async () => { trigger.click(); await flush(); });
  await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" })); await flush(); });
  assert.equal(dom.window.document.querySelector(".project-workflow-overlay"), null);
});

test("Project overlay shows a task, opens it in the right reader, and follows its related document", async t => {
  const tasks = [{
    id: "active-task", title: "补齐项目入口", details: "把任务详情接入项目说明浮层。", milestoneIds: ["active-milestone"],
    acceptanceCriteria: ["任务能从浮层打开到右侧阅读器。"], status: "in_progress",
    relatedDocuments: [{ kind: "feature", domainId: "workspace-domain", id: "feature-a" }],
    testTargets: [{ kind: "domain", id: "workspace-domain" }], acceptanceEvidence: [],
  }];
  const milestones = [{ id: "active-milestone", title: "项目概览浮层", details: "", status: "current" }];
  const { dom, flush } = await mountWorkbench(t, "", { tasks, milestones });
  const document = dom.window.document;
  await act(async () => { document.querySelector(".project-graph__purpose-trigger").click(); await flush(); });
  const overlay = document.querySelector(".project-workflow-overlay");
  assert.equal(document.querySelector(".project-plan-test-button"), null, "the toolbar no longer owns a separate test button");
  const taskTab = [...overlay.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.trim().startsWith("任务"));
  assert.ok(taskTab);
  await act(async () => { taskTab.click(); await flush(); await flush(); });
  assert.equal(overlay.querySelectorAll('[role="separator"]').length, 1, "task content has a draggable left-right divider");
  assert.ok([...overlay.querySelectorAll(".project-workflow-overlay__item")].some(item => item.textContent.includes("补齐项目入口")));
  assert.match(overlay.querySelector(".project-workflow-overlay__description")?.textContent || "", /把任务详情接入项目说明浮层/u);
  assert.match(overlay.querySelector(".project-workflow-overlay__description")?.textContent || "", /任务能从浮层打开到右侧阅读器/u);
  const openRight = [...overlay.querySelectorAll("button")].find(button => button.textContent.includes("在右侧打开"));
  assert.ok(openRight, "the task detail offers an action to open in the existing right reader");
  await act(async () => { openRight.click(); await flush(); await flush(); });
  assert.match(document.querySelector(".workbench-task-reader")?.textContent || "", /补齐项目入口/u);
  const taskRelatedTab = [...document.querySelectorAll(".project-plan-task-detail-tabs [role='tab']")].find(tab => tab.textContent.includes("关联"));
  assert.ok(taskRelatedTab);
  await act(async () => { taskRelatedTab.click(); await flush(); });
  const openTests = document.querySelector(".project-plan-launch-task__tests button");
  assert.ok(openTests, "task test targets remain actionable from the reader");
  await act(async () => { openTests.click(); for (let index = 0; index < 8; index += 1) await flush(); });
  const testsTab = [...overlay.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.includes("测试"));
  assert.equal(testsTab?.getAttribute("aria-selected"), "true", "task test targets open the tests page inside project guidance");
  assert.match(overlay.querySelector(".project-test-window")?.textContent || "", /Workspace/u);
  await act(async () => { taskTab.click(); await flush(); });
  assert.ok([...overlay.querySelectorAll("button")].some(button => button.textContent.includes("项目选择行为")), "the task exposes its related Feature document");
  const relatedDocument = [...overlay.querySelectorAll("button")].find(button => button.textContent.includes("项目选择行为"));
  await act(async () => { relatedDocument.click(); await flush(); });
  assert.match(document.querySelector(".feature-details")?.textContent || "", /选择项目后加载完整快照/u);
  assert.equal(document.querySelector(".project-workflow-overlay"), null, "opening the related document closes the overlay");
});

test("Project materials show a read-only archive preview from the selected project", async t => {
  const archivePreview = { branch: "feature/overview", head: "deafbeef1234", changes: [
    { status: " M", path: ".Superwork/project.json" },
    { status: "A ", path: "Frontend/src/WorkspaceLayout/DocumentWorkbench/components/ProjectWorkflowOverlay.tsx" },
  ] };
  const { dom, flush, archivePreviewCalls } = await mountWorkbench(t, "", { archivePreview });
  const document = dom.window.document;
  await act(async () => { document.querySelector(".project-graph__purpose-trigger").click(); await flush(); });
  const overlay = document.querySelector(".project-workflow-overlay");
  const materialsTab = [...overlay.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.trim().startsWith("资料"));
  assert.ok(materialsTab);
  await act(async () => { materialsTab.click(); await flush(); await flush(); });
  assert.equal(overlay.querySelectorAll('[role="separator"]').length, 1, "materials have a draggable left-right divider");
  const archiveItem = [...overlay.querySelectorAll(".project-workflow-overlay__item")].find(item => item.textContent.includes("归档预览"));
  assert.ok(archiveItem);
  await act(async () => { archiveItem.click(); await flush(); await flush(); });
  const details = overlay.querySelector(".project-workflow-overlay__description")?.textContent || "";
  assert.match(details, /feature\/overview/u);
  assert.match(details, /deafbeef1234/u);
  assert.match(details, /修改/u);
  assert.match(details, /新增/u);
  assert.match(details, /\.Superwork\/project\.json/u);
  assert.match(details, /ProjectWorkflowOverlay\.tsx/u);
  assert.deepEqual(archivePreviewCalls, [{ projectKey: projectName }]);
  assert.equal(overlay.querySelectorAll("button").length > 0, true, "materials remain navigable as read-only information");
});

test("Project guide owns the complete test view and resources omit test lists", async t => {
  const testCatalog = {
    features: [], interfaces: [], domains: [], environments: [],
    project: [{ id: "registered#suite", title: "登记测试标题", targets: [{ kind: "project", id: projectName }], verification: "检查登记覆盖。", expectedOutput: "通过。", files: ["Frontend/Test/registered.test.mjs"], command: ["node", "--test"], workingDirectory: ".", judge: "exit-code" }],
  };
  const testCase = (testId, title, file) => ({
    testId, title, file, state: "passed", expectedOutput: "用例通过。", actualOutput: "用例通过。",
    targetIds: [projectName], sourceScopes: ["project"], requiresReview: false,
    review: { state: "not-required" }, events: [],
  });
  const cases = [
    testCase("registered#suite", "登记测试标题", "Frontend/Test/registered.test.mjs"),
    testCase("Frontend/Test/native.test.mjs#原生子用例标题", "原生子用例标题", "Frontend/Test/native.test.mjs"),
  ];
  const { dom, flush } = await mountWorkbench(t, "", { testCatalog, cases });
  const document = dom.window.document;
  await act(async () => { document.querySelector(".project-graph__purpose-trigger").click(); await flush(); });
  const overlay = document.querySelector(".project-workflow-overlay");
  assert.equal(document.querySelector(".project-plan-test-button"), null, "the toolbar no longer owns a separate test button");
  const resourcesTab = [...overlay.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.trim().startsWith("资料"));
  assert.ok(resourcesTab);
  await act(async () => { resourcesTab.click(); await flush(); await flush(); });
  const resourceItems = [...overlay.querySelectorAll(".project-workflow-overlay__item")].map(item => item.textContent || "");
  assert.ok(resourceItems.some(item => item.includes("启动与连接")));
  assert.ok(resourceItems.some(item => item.includes("归档预览")));
  assert.ok(resourceItems.every(item => !/登记测试|原生子用例/u.test(item)));
  assert.doesNotMatch(overlay.querySelector(".project-workflow-overlay__description")?.textContent || "", /登记测试标题|原生子用例标题/u);

  const testsTab = [...overlay.querySelectorAll('[role="tab"]')].find(item => item.textContent.includes("测试"));
  assert.ok(testsTab, "the project guide exposes tests as a top-level section");
  await act(async () => { testsTab.click(); for (let index = 0; index < 10; index += 1) await flush(); });
  assert.ok(overlay.querySelector(".project-test-window"), "the existing test view is embedded in the project guide");
  assert.match(overlay.querySelector(".project-test-window")?.textContent || "", /测试项/u, "the embedded view retains the test panels and filters");
  assert.equal(overlay.querySelector(".project-test-window")?.getAttribute("aria-modal"), null, "embedded tests do not create a second modal backdrop");
});

test("Project milestones are removed from home and the document reader fills the workspace", async t => {
  const { dom, flush } = await mountWorkbench(t);
  const document = dom.window.document;
  const content = document.querySelector(".workbench-primary-pane__content");
  assert.ok(content);
  const roadmap = document.querySelector(".workbench-roadmap-pane");
  const reader = document.querySelector(".workbench-reader-pane");
  assert.equal(roadmap, null, "the duplicate milestone panel is removed from the home view");
  assert.ok(reader, "the document reader fills the project workspace");
  assert.equal(document.querySelector("#workbench-right-tab-roadmap"), null, "the old outer roadmap tab is removed");
  assert.equal(document.querySelector("#workbench-right-tab-reader"), null, "the old outer reader tab is removed");
  assert.equal(content.style.gridTemplateRows, "minmax(0,1fr)");
  assert.equal(content.querySelectorAll('[role="separator"]').length, 0, "the reader no longer shares height with a milestone panel");
  const feature = [...document.querySelectorAll(".feature-card")].find(card => card.textContent.includes("项目选择行为"));
  assert.ok(feature);
  await act(async () => { feature.querySelector(".feature-card__title").click(); await flush(); });

  assert.equal(dom.window.getComputedStyle(content).display, "grid");
  assert.equal(dom.window.getComputedStyle(reader).flexGrow, "1", "the reader grows into the parent's available width");
  assert.equal(dom.window.getComputedStyle(reader).flexBasis, "0px", "the reader does not size its parent from intrinsic content width");
  assert.equal(dom.window.getComputedStyle(reader).width, "100%", "the reader root explicitly fills the content pane width");
  assert.equal(dom.window.getComputedStyle(reader).minHeight, "0px", "the reader can shrink within the stacked pane");
  assert.equal(dom.window.getComputedStyle(reader).minWidth, "0px");

  assert.equal(dom.window.getComputedStyle(document.querySelector(".workbench-interface-reading")).flexGrow, "1");
  assert.equal(dom.window.getComputedStyle(document.querySelector(".workbench-reading-panel")).flexGrow, "1");
  assert.equal(dom.window.getComputedStyle(document.querySelector(".workbench-reading-tabs")).flexDirection, "column", "the Tabs root stacks the tab bar above the panel and fills the reader");
  assert.equal(dom.window.getComputedStyle(document.querySelector(".workbench-reading-panel")).minHeight, "0px", "the panel can use the full remaining reader height");
  const focusLabel = document.querySelector(".workbench-reading-focus");
  assert.ok(focusLabel, "the selected document label is visible beside the reader tabs");
  assert.equal(dom.window.getComputedStyle(focusLabel).position, "absolute", "the focus label overlays the tab bar instead of consuming a panel row");
  assert.equal(dom.window.getComputedStyle(document.querySelector(".workbench-interface-reading")).position, "relative");

  const detailScroller = document.querySelector(".feature-details");
  assert.ok(detailScroller, "the default details mode renders its scrollable root");
  assert.match(layoutStyles, /\.feature-details\s*\{[^}]*overflow:auto/s, "details mode keeps scrolling inside the detail root");
  const sourceFile = document.querySelector(".domain-design-source-item[title='Sample Environment/src/Workspace/index.ts']");
  assert.ok(sourceFile);
  await act(async () => { sourceFile.click(); await flush(); await flush(); });
  assert.equal(document.querySelector("[id$='-tab-details']").getAttribute("aria-selected"), "true");
  assert.ok(document.querySelector(".source-reader"));
  assert.equal(document.querySelector(".workbench-reader-pane"), reader, "reader mode changes do not unmount either region");
  assert.equal(dom.window.getComputedStyle(reader).flexGrow, "1");
  assert.equal(dom.window.getComputedStyle(reader).width, "100%");
  assert.equal(dom.window.getComputedStyle(document.querySelector(".workbench-reading-panel")).flexGrow, "1");
  assert.match(documentStyles, /\.source-reader-body\s*\{[^}]*overflow-y:auto/s, "source mode keeps vertical scrolling inside its source body");
});

test("Project events connect using the selected directory identifier", async t => {
  const { rpcEventUrls } = await mountWorkbench(t);
  assert.equal(rpcEventUrls.length, 2);
  assert.ok(rpcEventUrls.every(url => url === "/api/rpc/events/subscribe"));
});
