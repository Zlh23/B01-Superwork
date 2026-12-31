import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { superworkTest } from "../testKit.mjs";
import { loadSuperworkProject } from "../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceData.ts";

const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));
const readJson = relative => JSON.parse(readFileSync(path.join(projectRoot, relative), "utf8"));

superworkTest(
  { testId: "test-feature-prototype-registration", targetIds: ["project-data"], requiresReview: false, expectedOutput: "每个 Feature 原型都有独立 Test/prototypes 目录和登记的 Prototype 特殊测试，目录或入口缺失时本测试失败。" },
  import.meta.url,
  "Feature Prototype specs have dedicated registered test directories",
  () => {
    const testCatalog = readJson(".Superwork/test.json").testCatalog;
    const entries = testCatalog.features.filter(entry => entry.prototype === true);
    const features = readdirSync(path.join(projectRoot, ".Superwork/domains"))
      .filter(name => name.endsWith(".json"))
      .flatMap(name => { const domain = readJson(`.Superwork/domains/${name}`); return domain.components.flatMap(c => c.features).filter(feature => feature.prototype).map(feature => ({ domain, feature })); });
    assert.ok(features.length > 0, "This project must keep at least one documented Feature Prototype example");
    for (const { domain, feature } of features) {
      const matches = entries.filter(entry => entry.owner?.kind === "feature" && entry.owner.domainId === domain.id && entry.owner.id === feature.id);
      assert.equal(matches.length, 1, `${domain.id}/${feature.id} must have exactly one Prototype test`);
      const directory = path.join(projectRoot, "Frontend/Test/prototypes", domain.id, feature.id);
      assert.ok(existsSync(directory), `missing Prototype directory for ${domain.id}/${feature.id}`);
      assert.ok(matches[0].files.some(file => file.startsWith(`Test/prototypes/${domain.id}/${feature.id}/`)), `Prototype test must execute a file from ${domain.id}/${feature.id}`);
      for (const file of matches[0].files) assert.ok(existsSync(path.join(projectRoot, matches[0].workingDirectory, file)), `missing Prototype test file ${file}`);
    }
  },
);

superworkTest(
  { testId: "test-environment-agent", targetIds: ["agent"], requiresReview: false, expectedOutput: "Agent Environment 明确属于外部 Agent 工作环境，并将 AgentSkills Domain 映射到实际 Skill 文件目录。" },
  import.meta.url,
  "Agent Environment maps to its external Agent Skills domain",
  () => {
    const environment = readJson(".Superwork/environments/agent.json");
    const project = readJson(".Superwork/project.json");
    const graphDomains = project.projectGraph.domains.filter(domain => domain.environmentId === environment.id);
    assert.deepEqual(new Set(environment.domainIds), new Set(graphDomains.map(domain => domain.id)));
    assert.deepEqual(environment.domainIds, ["agent-skills"]);
    assert.match(environment.introduction, /外部 Agent 工作环境/u);
    assert.ok(readdirSync(path.join(projectRoot, "Agent/src/AgentSkills"), { withFileTypes: true }).some(entry => entry.isDirectory()));
    const onboarding = readFileSync(path.join(projectRoot, "README.md"), "utf8");
    assert.match(onboarding, /Agent\/src\/AgentSkills/u);
    assert.match(onboarding, /\.agents\/skills/u);
    assert.match(onboarding, /codex mcp add B01-Superwork --url http:\/\/127\.0\.0\.1:9664\/api\/mcp/u);
    assert.match(onboarding, /codex mcp list/u);
    assert.match(readFileSync(path.join(projectRoot, ".SuperworkIgnore"), "utf8"), /^README\.md$/mu);
  },
);

superworkTest(
  { testId: "test-environment-frontend", targetIds: ["frontend"], requiresReview: false, expectedOutput: "Frontend Environment 的 Domain 清单与实际 Domain 文档一致，且每个 Domain 均可读取。" },
  import.meta.url,
  "Frontend Environment declares every Frontend Domain document",
  () => {
    const environment = readJson(".Superwork/environments/frontend.json");
    const project = readJson(".Superwork/project.json");
    const graphDomains = project.projectGraph.domains.filter(domain => domain.environmentId === environment.id);
    assert.deepEqual(new Set(environment.domainIds), new Set(graphDomains.map(domain => domain.id)));
    for (const id of environment.domainIds) assert.equal(readJson(`.Superwork/domains/${id}.json`).id, id);
  },
);

superworkTest(
  { testId: "test-domain-project-validation", targetIds: ["project-validation"], requiresReview: false, expectedOutput: "所有测试目标和 Interface operation 均可解析。" },
  import.meta.url,
  "Project-level test catalog validates declared targets and operation examples",
  () => {
    const project = readJson(".Superwork/project.json");
    const validation = readJson(".Superwork/test.json").testCatalog;
    assert.ok(validation.features.length > 0);
    for (const group of ["domains", "environments", "project"]) assert.equal(validation[group].length, 0, group);
    for (const test of validation.features) assert.equal(test.owner.kind, "feature");
    for (const test of validation.functions) assert.equal(test.owner.kind, "function");
    const graph = project.projectGraph;
    const contracts = graph.functions.filter(fn => fn.providerComponentId).map(fn => {
      const provider = graph.components.find(c => c.id === fn.providerComponentId);
      const domain = readJson(".Superwork/domains/" + provider.domainId + ".json");
      return domain.components.find(c => c.id === provider.id).functions.find(f => f.id === fn.functionId);
    });
    assert.ok(contracts.every(Boolean), "each internal Function resolves to its Component definition");
    for (const contract of contracts) {
      for (const operation of contract.operations) assert.ok(operation.inputExample.trim() && operation.outputExample.trim(), `${contract.id}.${operation.name} requires input and output examples`);
    }
    for (const entry of Object.values(validation).flat()) {
      {
        assert.ok(["exit-code", "json"].includes(entry.judge));
        assert.ok(entry.command.length && entry.workingDirectory);
        for (const file of entry.files) assert.ok(!path.isAbsolute(file) && !file.split("/").includes(".."));
      }
      for (const target of entry.targets) {
        const valid = target.kind === "project" ? target.id === project.id
          : target.kind === "environment" ? project.projectGraph.environments.some(item => item.id === target.id)
            : target.kind === "domain" ? project.projectGraph.domains.some(item => item.id === target.id)
              : target.kind === "component" ? project.projectGraph.components.some(item => item.id === target.id)
                : target.kind === "function" ? project.projectGraph.functions.some(item => item.functionId === target.id)
                  || project.projectGraph.externalEnvironments.some(environment => environment.functions.some(item => item.id === target.id))
                  : false;
        assert.ok(valid, `${entry.id} has unresolved ${target.kind} target ${target.id}`);
      }
    }
  },
);

superworkTest(
  { testId: "test-domain-agent-skills", targetIds: ["agent-skills"], requiresReview: false, expectedOutput: "Agent Environment 中每个已登记外部 Agent Skill 都有可读取的 SKILL.md，路由与实施流程保留 Superwork MCP 共享任务记录和发布二阶段确认规则。" },
  import.meta.url,
  "External Agent Skills are present and retain project workflow boundaries",
  () => {
    const skillRoot = path.join(projectRoot, "Agent/src/AgentSkills");
    const skillDirectories = ["SkillCatalog", "WorkflowRouter"].flatMap(group => readdirSync(path.join(skillRoot, group), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => group + "/" + entry.name));
    assert.ok(skillDirectories.length > 0, "AgentSkills Domain contains external Agent Skills");
    for (const directory of skillDirectories) {
      const relative = `Agent/src/AgentSkills/${directory}/SKILL.md`;
      const contents = readFileSync(path.join(projectRoot, relative), "utf8");
      assert.ok(contents.trim(), `${relative} is non-empty`);
      assert.match(contents.replace(/\r\n/gu, "\n"), /^---\nname: [a-z0-9-]+\ndescription: .+\n---/u, `${relative} has valid Skill metadata`);
    }

    const router = readFileSync(path.join(skillRoot, "WorkflowRouter/superwork-flow-router/SKILL.md"), "utf8");
    const implementation = readFileSync(path.join(skillRoot, "WorkflowRouter/superwork-flow-implementation/SKILL.md"), "utf8");
    const sourceChange = readFileSync(path.join(skillRoot, "SkillCatalog/superwork-action-source-change/SKILL.md"), "utf8");
    const debug = readFileSync(path.join(skillRoot, "SkillCatalog/superwork-action-debug/SKILL.md"), "utf8");
    const prototype = readFileSync(path.join(skillRoot, "SkillCatalog/superwork-action-feature-prototype/SKILL.md"), "utf8");
    const performance = readFileSync(path.join(skillRoot, "WorkflowRouter/superwork-flow-performance/SKILL.md"), "utf8");
    for (const entry of [router, implementation, performance, prototype]) assert.match(entry, /superwork-action-debug/u);
    assert.match(implementation, /reconstruct the complete requested outcome/u);
    assert.match(implementation, /Separate \*\*delivery order\*\* from \*\*final scope\*\*/u);
    assert.match(implementation, /Do not silently omit or downgrade a requirement/u);
    assert.match(sourceChange, /“Smallest coherent change” limits the diff/u);
    assert.match(sourceChange, /Record deferred requirements, their reason, dependencies/u);
    assert.match(sourceChange, /avoid speculative abstractions and future-proofing/u);
    assert.match(debug, /Accept the user's report as evidence/u);
    assert.match(debug, /Do not ask the user to prove the bug, require an exact replay/u);
    assert.match(debug, /superwork-action-feature-prototype/u);
    assert.match(debug, /real project inputs and Function contracts/u);
    assert.match(debug, /verify the normal user entry point/u);
    assert.match(prototype, /Exact reproduction is optional/u);
    const testEvidence = readFileSync(path.join(skillRoot, "SkillCatalog/superwork-action-test-evidence/SKILL.md"), "utf8");
    const context = readFileSync(path.join(skillRoot, "SkillCatalog/superwork-action-project-context/SKILL.md"), "utf8");
    const bootstrap = readFileSync(path.join(skillRoot, "SkillCatalog/superwork-action-project-document-bootstrap/SKILL.md"), "utf8");
    const documentPatch = readFileSync(path.join(skillRoot, "SkillCatalog/superwork-action-document-patch/SKILL.md"), "utf8");
    const refresh = readFileSync(path.join(skillRoot, "SkillCatalog/superwork-action-refresh-mcp-skills/SKILL.md"), "utf8");
    assert.match(router, /superwork-action-project-context/u);
    assert.match(router, /Project workflow descriptions/u);
    assert.match(router, /proactively create or complete the affected source-grounded descriptions/u);
    for (const skill of [router, context]) assert.match(skill, /workflowIndex.*workflowIds/u);
    assert.match(bootstrap, /Do not leave the initialized workflow collection empty/u);
    assert.match(documentPatch, /upsert_workflow/u);
    assert.match(refresh, /A change only to `\.Superwork` project data does not require restarting the server or reloading Skills/u);
    assert.match(refresh, /Reconnect the MCP in the target Agent host/u);
    assert.match(refresh, /Start a new Agent session/u);
    const projectDocument = readJson(".Superwork/project.json");
    const refreshGuide = projectDocument.workflows.find(item => item.id === "refresh-mcp-and-skills");
    assert.ok(refreshGuide, "the project workflow list describes MCP and Skill refresh");
    assert.match(refreshGuide.descriptionMarkdown, /新 Agent 会话/u);
    for (const tool of ["query_tasks", "read_document_relations", "query_decision_sources", "read_roadmap"]) assert.ok(context.includes(tool));
    assert.match(context, /stale tests/u);
    assert.match(router, /ask which task/u);
    assert.match(router, /With a known task ID, start with `query_tasks` and `taskId`/u);
    assert.match(router, /Read-only requests need no Plan task/u);
    assert.match(router, /Before changing project code, confirm a current Plan task attached to a milestone/u);
    assert.match(router, /Documentation-only changes, including project records, can be made directly/u);
    assert.match(router, /milestone checkpoint in `superwork-action-github-delivery`/u);
    assert.match(router, /An explicit user request to publish the current version authorizes `publish_project_release`/u);
    assert.match(implementation, /update its persistent record through Superwork MCP/u);
    assert.match(implementation, /After every source, configuration, Skill, or project-record change/u);
    assert.match(testEvidence, /Run tests after every project source, configuration, Skill, or project-record change/u);
    assert.match(testEvidence, /do not omit a relevant check because the user did not explicitly ask to test/u);
    assert.match(implementation, /For an explicit request to publish the current version, call the `publish_project_release` MCP tool/u);
  },
);

superworkTest(
  { testId: "test-project-document-graph-alignment", targetIds: ["B01-Superwork", "project-data-runtime-services", "plan-read", "superwork-mcp-api", "project-explorer-component-api", "test-window-component", "project-validation-test-runs", "test-report-ingress", "github-history-access", "optional-embedding-http-api"], requiresReview: false, expectedOutput: "项目图中每个 Interface 的定义 Domain、Domain 文档及调用 Domain 均真实对应；反向源码调用、HTTP 路由、外部提供方方向与持久化配置也都有契约记录。" },
  import.meta.url,
  "Project graph binds every Function to its defining Component document and real callers",
  async () => {
    const project = readJson(".Superwork/project.json");
    const domainIds = new Set(project.projectGraph.domains.map(item => item.id));
    const environments = new Set(project.projectGraph.environments.map(item => item.id));
    const graph = project.projectGraph;
    const components = new Map(graph.components.map(c => [c.id, c]));
    assert.equal(components.size, graph.components.length);
    assert.equal(new Set(graph.functions.map(f => f.functionId)).size, graph.functions.length);
    for (const fn of graph.functions) {
      const provider = components.get(fn.providerComponentId);
      if (fn.providerComponentId) {
        assert.ok(provider && domainIds.has(provider.domainId));
        const doc = readJson(`.Superwork/domains/${provider.domainId}.json`);
        assert.ok(doc.components.find(c => c.id === provider.id)?.functions.some(f => f.id === fn.functionId), fn.functionId);
      } else assert.ok(graph.externalEnvironments.some(e => e.id === fn.providerExternalEnvironmentId && e.functions.some(f => f.id === fn.functionId)));
      for (const caller of fn.callers) {
        if (caller.componentId) assert.ok(components.has(caller.componentId), caller.componentId);
        else assert.ok(graph.externalEnvironments.some(e => e.id === caller.externalEnvironmentId), caller.externalEnvironmentId);
      }
    }
    for (const item of project.projectGraph.domains) assert.ok(environments.has(item.environmentId), `${item.id} belongs to an indexed Environment`);

    const appComponent = components.get("mcp-composition");
    assert.equal(appComponent?.domainId, "application-composition");
    const validationBinding = graph.functions.find(item => item.functionId === "project-validation-test-runs");
    assert.ok(validationBinding?.callers.some(caller => caller.componentId === "mcp-composition"));
    assert.ok(!validationBinding?.callers.some(caller => caller.componentId === "version-planning"), "test orchestration stays in the application composition layer");
    const domainByComponent = new Map(graph.components.map(component => [component.id, component.domainId]));
    const projectDataToValidation = graph.functions.flatMap(binding => binding.callers
      .filter(caller => caller.componentId && domainByComponent.get(caller.componentId) === "project-data")
      .map(() => binding))
      .filter(binding => domainByComponent.get(binding.providerComponentId) === "project-validation");
    assert.deepEqual(projectDataToValidation.map(binding => binding.functionId), [], "ProjectData does not call ProjectValidation");
    const roadmapServiceSource = readFileSync(path.join(projectRoot, "Backend/src/ProjectData/VersionManagement/roadmapService.ts"), "utf8");
    assert.doesNotMatch(roadmapServiceSource, /ProjectValidation|acceptanceGate/u, "Roadmap state operations consume prepared evidence without running tests");
    const mcpCompositionSource = readFileSync(path.join(projectRoot, "Backend/src/ApplicationComposition/McpComposition/roadmapMcp.ts"), "utf8");
    assert.match(mcpCompositionSource, /runAcceptanceGate/u);
    assert.match(mcpCompositionSource, /publishProjectRelease\(projectKey, report\)/u);

    // Graph structure validation only checks that declared edges resolve. Keep a small, explicit
    // reverse-coverage check for known runtime calls and routes so unregistered source operations fail.
    const domain = id => { const {components} = readJson(`.Superwork/domains/${id}.json`); return {functions:components.flatMap(c=>c.functions),data:components.flatMap(c=>c.data)}; };
    const operationNames = (domainId, functionId) => {
      const contract = domain(domainId).functions.find(item => item.id === functionId);
      assert.ok(contract, `missing Function ${domainId}.${functionId}`);
      const names = (contract.operations ?? []).map(operation => operation.name);
      assert.equal(new Set(names).size, names.length, `${domainId}.${functionId} operation names are unique`);
      return new Set(names);
    };
    const runtimeOperations = new Set(["project-data-runtime-services","project-storage-access","superwork-mcp-api","plan-read"].flatMap(id => [...operationNames("project-data",id)]));
    const validationRuntimeSource = readFileSync(path.join(projectRoot, "Backend/src/ProjectValidation/TestRunner/testRunService.ts"), "utf8");
    for (const operation of ["resolveProjectDirectory", "loadSuperworkProject", "publishProjectRealtimeEvent"]) {
      assert.match(validationRuntimeSource, new RegExp(`\\b${operation}\\b`, "u"));
      assert.ok(runtimeOperations.has(operation), `ProjectValidation calls undocumented ProjectData.${operation}`);
    }

    const testViewOperations = operationNames("project-test-view", "test-window-component");
    const roadmapPanelSource = readFileSync(path.join(projectRoot, "Frontend/src/WorkspaceLayout/DocumentWorkbench/components/RoadmapPanel.tsx"), "utf8");
    const documentStructureSource = readFileSync(path.join(projectRoot, "Frontend/src/WorkspaceLayout/DocumentWorkbench/components/DocumentStructureWindow.tsx"), "utf8");
    const testPresentationSource = readFileSync(path.join(projectRoot, "Frontend/src/ProjectTestView/TestTree/testPresentation.ts"), "utf8");
    const testWindowSource = readFileSync(path.join(projectRoot, "Frontend/src/ProjectTestView/TestWindow/components/TestWindow.tsx"), "utf8");
    const launchPlanTaskSource = readFileSync(path.join(projectRoot, "Frontend/src/WorkspaceLayout/DocumentWorkbench/components/LaunchPlanTaskView.tsx"), "utf8");
    const testPresentationConsumers = `${testPresentationSource}\n${testWindowSource}\n${launchPlanTaskSource}`;
    for (const operation of ["buildTestTree", "testStatusCounts", "testTreeNodeCounts", "buildDocumentDiagnostics", "documentStructureRules", "ruleForDiagnostic"]) {
      assert.ok(testViewOperations.has(operation), `WorkspaceLayout calls undocumented ProjectTestView operation ${operation}`);
      const implementationAndCalls = ["buildTestTree", "testStatusCounts", "testTreeNodeCounts"].includes(operation)
        ? testPresentationConsumers
        : `${roadmapPanelSource}\n${documentStructureSource}`;
      assert.ok(implementationAndCalls.includes(operation), `WorkspaceLayout source no longer calls ${operation}`);
    }
    const explorerOperations = operationNames("project-explorer", "project-explorer-component-api");
    const documentWorkbenchSource = readFileSync(path.join(projectRoot, "Frontend/src/WorkspaceLayout/DocumentWorkbench/components/DocumentWorkbench.tsx"), "utf8");
    assert.match(documentWorkbenchSource, /<EnvironmentPanel[\s\S]*?testIndicators=\{featureTestIndicators\}/u, "Environment tabs receive the same aggregated indicators as Domain tabs");
    const domainDistributionSource = readFileSync(path.join(projectRoot, "Frontend/src/ProjectExplorer/ProjectBrowser/components/DomainDesignDistribution.tsx"), "utf8");
    for (const operation of ["buildSourceTree"]) {
      assert.ok(explorerOperations.has(operation), `WorkspaceLayout calls undocumented ProjectExplorer operation ${operation}`);
      assert.ok(domainDistributionSource.includes(operation), `ProjectExplorer source no longer calls ${operation}`);
    }
    for (const operation of ["colorsForDomains", "compareEntity"]) {
      assert.ok(explorerOperations.has(operation), `WorkspaceLayout calls undocumented ProjectExplorer operation ${operation}`);
      assert.ok(documentWorkbenchSource.includes(operation), `WorkspaceLayout source no longer calls ${operation}`);
    }

    const queryOperations = new Set([...runtimeOperations, ...operationNames("project-data","layout-snapshot"), ...operationNames("project-validation","project-validation-test-runs"), ...operationNames("project-validation","test-report-ingress")]);
    for (const operation of ["listProjects", "readWorkspace", "readSource", "watchProjectEvents", "readRoadmap", "readLaunchVersionOptions", "readTestRuns", "readCurrentTestStatus", "readTestRun", "readDocumentComparison", "readLayoutCache", "ingestTestRun"]) {
      assert.ok(queryOperations.has(operation), `oRPC/MCP Interface is missing operation ${operation}`);
    }
    const orpcRouterSource = readFileSync(path.join(projectRoot, "Backend/src/orpcRouter.ts"), "utf8");
    for (const procedure of ["projects:", "project:", "events:", "testRuns:", "roadmap:"]) assert.ok(orpcRouterSource.includes(procedure), `Backend oRPC router is missing ${procedure}`);
    const backendServerSource = readFileSync(path.join(projectRoot, "Backend/src/server.ts"), "utf8");
    assert.match(backendServerSource, /new RPCHandler\(router\)/u, "Backend mounts the oRPC router");
    assert.doesNotMatch(backendServerSource, /"\/api\/(?:projects|project|roadmap|test-runs)(?:\/|"|\?)/u, "query data is not exposed through legacy REST routes");

    const projectData = domain("project-data");
    const embeddingCache = projectData.data.find(item => item.id === "project-search-embedding-cache");
    const searchSource = readFileSync(path.join(projectRoot, "Backend/src/ProjectData/ProjectService/projectSearch.ts"), "utf8");
    assert.ok(embeddingCache, "persistent Embedding vectors have an independent Data record");
    assert.match(searchSource, /SUPERWORK_EMBEDDING_CACHE_DIR/u);
    assert.match(searchSource, /XDG_CACHE_HOME/u);
    assert.match(embeddingCache.descriptionMarkdown, /SUPERWORK_EMBEDDING_CACHE_DIR/u);
    assert.match(embeddingCache.descriptionMarkdown, /XDG_CACHE_HOME/u);

    const externalFunctions = project.projectGraph.functions.filter(item => item.providerExternalEnvironmentId);
    for (const binding of externalFunctions) {
      assert.ok(project.projectGraph.externalEnvironments.some(environment => environment.id === binding.providerExternalEnvironmentId), `${binding.functionId} resolves its external Function provider`);
      for (const caller of binding.callers) if (caller.componentId) assert.ok(project.projectGraph.components.some(component => component.id === caller.componentId), `${binding.functionId} resolves its calling Component`);
    }
    const mcpSource = readFileSync(path.join(projectRoot, "Backend/src/ProjectData/ProjectService/superworkMcp.ts"), "utf8");
    const writerSource = readFileSync(path.join(projectRoot, "Backend/src/ProjectData/ProjectService/documentWriteService.ts"), "utf8");
    const graphSource = readFileSync(path.join(projectRoot, "Backend/src/ProjectData/ProjectStorage/localWorkspaceData.ts"), "utf8");
    assert.match(mcpSource, /externalEnvironments: z\.array/u);
    assert.match(writerSource, /projectGraph\.externalEnvironments/u);
    assert.match(graphSource, /project\.projectGraph\.externalEnvironments/u);
    const roadmapSource = readFileSync(path.join(projectRoot, "Backend/src/ProjectData/VersionManagement/roadmapService.ts"), "utf8");
    assert.match(roadmapSource, /\["ls-remote", "--tags", "origin"\]/u);
    assert.match(roadmapSource, /raw\.githubusercontent\.com/u);

    const projectDataContracts = domain("project-data").functions;
    const validationContracts = domain("project-validation").functions;
    const registeredTools = [
      "Backend/src/ProjectData/ProjectService/superworkMcp.ts",
      "Backend/src/ApplicationComposition/McpComposition/roadmapMcp.ts",
      "Backend/src/ProjectValidation/TestRunner/testMcp.ts",
    ].flatMap(relativePath => {
      const source = readFileSync(path.join(projectRoot, relativePath), "utf8");
      return [...source.matchAll(/server\.registerTool\(\s*"([a-z_]+)"/gu)].map(match => match[1]);
    });
    const declaredMcpContracts = [
      JSON.stringify(projectDataContracts),
      JSON.stringify(validationContracts.find(item => item.id === "project-validation-test-runs")),
    ].join("\n");
    for (const toolName of registeredTools) assert.ok(declaredMcpContracts.includes(toolName), `registered MCP tool ${toolName} has a documented Function operation`);
  },
);

superworkTest(
  { testId: "test-project-root-and-source-layout", targetIds: ["B01-Superwork"], requiresReview: false, expectedOutput: "登记源码均位于各自 Environment 下 src/<Domain>/；Domain 文件夹直接位于 src 下。" },
  import.meta.url,
  "Project source inventory follows Environment/src/Domain layout",
  async () => {
    const snapshot = await loadSuperworkProject({ root: projectRoot });
    for (const environment of snapshot.environments) for (const domain of environment.domains) {
      const domainDirectory = `${environment.name}/src/${domain.name}/`;
      assert.ok(domain.sourceInventory.length > 0, `${domain.id} has an inventoried source file`);
      for (const file of domain.sourceInventory) assert.ok(file.path.startsWith(domainDirectory), `${file.path} must be under ${domainDirectory}`);
    }
  },
);;

superworkTest(
  { testId: "test-project-index-alignment", targetIds: ["B01-Superwork"], requiresReview: false, expectedOutput: "Project、Environment、Domain 与 Interface ID 唯一，且所有父级引用可解析。" },
  import.meta.url,
  "Project index resolves every Environment Domain and Function",
  async () => {
    const graph = (await loadSuperworkProject({root: projectRoot, includeSourceLineCounts:false})).project.projectGraph;
    const componentIds = new Set(graph.components.map(component => component.id));
    const functionIds = new Set(graph.functions.map(item => item.functionId));
    assert.equal(componentIds.size, graph.components.length, "Component IDs are unique");
    assert.equal(functionIds.size, graph.functions.length, "Function IDs are unique");
    for (const component of graph.components) assert.ok(graph.domains.some(domain => domain.id === component.domainId), `${component.id} has a Domain`);
    for (const fn of graph.functions) {
      assert.ok(functionIds.has(fn.functionId));
      if (fn.providerComponentId) assert.ok(componentIds.has(fn.providerComponentId), `${fn.functionId} has a provider Component`);
      for (const caller of fn.callers) if (caller.componentId) assert.ok(componentIds.has(caller.componentId), `${fn.functionId} has a caller Component`);
    }
    for (const call of graph.functionCalls) {
      assert.ok(functionIds.has(call.functionId), `${call.id} resolves its Function`);
      if (call.callerComponentId) assert.ok(componentIds.has(call.callerComponentId), `${call.id} resolves its caller`);
      if (call.providerComponentId) assert.ok(componentIds.has(call.providerComponentId), `${call.id} resolves its provider`);
    }
    const project = readJson(".Superwork/project.json");
    const environmentIds = new Set(project.projectGraph.environments.map(item => item.id));
    const domainIds = new Set(project.projectGraph.domains.map(item => item.id));
    const interfaceIds = new Set(project.projectGraph.functions.map(item => item.functionId));
    assert.equal(environmentIds.size, project.projectGraph.environments.length);
    assert.equal(domainIds.size, project.projectGraph.domains.length);
    assert.equal(interfaceIds.size, project.projectGraph.functions.length);
    for (const domain of project.projectGraph.domains) assert.ok(environmentIds.has(domain.environmentId));
    for (const item of project.projectGraph.functions) if (item.providerComponentId) assert.ok(project.projectGraph.components.some(c => c.id === item.providerComponentId && domainIds.has(c.domainId)));
    for (const environmentId of project.environmentIds) assert.ok(environmentIds.has(environmentId));
  },
);;;;;;;;
