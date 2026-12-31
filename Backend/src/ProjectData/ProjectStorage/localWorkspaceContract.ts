import type { ParsedInterfaceContract } from "./interfaceContract";

export type SuperworkDomainSourceFile = { path: string; lineCount: number };
export type ProjectWorkflowGuide = { id: string; title: string; descriptionMarkdown: string };
export type SuperworkDataField = { name: string; type: string; required: boolean; description: string };
export type SuperworkData = {
  id: string;
  title: string;
  subtitle: string;
  fields: SuperworkDataField[];
  descriptionMarkdown: string;
};
export type SuperworkFeature = {
  id: string;
  title: string;
  sections: Array<{ title: string; contentMarkdown: string }>;
  prototype?: string;
  prototypeDirectory?: string;
  prototypeDirectoryExists?: boolean;
};
/** A Domain-local documentation unit that owns its source directory. */
export type SuperworkComponent = {
  id: string;
  domainId: string;
  title: string;
  sourceDirectory: string;
  sourceInventory: SuperworkDomainSourceFile[];
  intro: string;
  data: Array<SuperworkData & { componentId?: string }>;
  features: Array<SuperworkFeature & { componentId?: string }>;
  functions: SuperworkFunction[];
};
export type TestCatalogTargetKind = "function" | "component" | "domain" | "environment" | "project";
type TestCatalogEntryBase = {
  owner?: import("./acceptanceContract").TestOwner;
  id: string;
  title: string;
  targets: Array<{ kind: TestCatalogTargetKind; id: string }>;
  verification: string;
  expectedOutput: string;
  /** Exclusive resource labels held for the duration of a scheduled run. */
  resourceTags?: string[];
};
export type TestCatalogEntry = TestCatalogEntryBase & { files: string[]; command: string[]; workingDirectory: string; judge: "exit-code" | "json"; prototype?: boolean };
export type TestCatalog = {
  components?: TestCatalogEntry[];
  functions?: TestCatalogEntry[];
  features?: TestCatalogEntry[];
  domains: TestCatalogEntry[];
  environments: TestCatalogEntry[];
  project: TestCatalogEntry[];
};
export type SuperworkFunctionOperation = {
  name: string;
  input: string;
  output: string;
  description: string;
  inputExample: string;
  outputExample: string;
};
export type SuperworkFunction = {
  id: string;
  title: string;
  subtitle: string;
  descriptionMarkdown: string;
  parsedContract: ParsedInterfaceContract;
  operations?: SuperworkFunctionOperation[];
  scope: "internal" | "external";
  componentId?: string;
};
export type SuperworkDomain = {
  id: string;
  environmentId: string;
  name: string;
  intro: string;
  sourceInventory: SuperworkDomainSourceFile[];
  data: SuperworkData[];
  features: SuperworkFeature[];
  components: SuperworkComponent[];
};
export type ProjectGraphEnvironment = { id: string; name: string };
export type ProjectGraphExternalFunction = Omit<SuperworkFunction, "scope" | "componentId"> & {
  callers: Array<{ domainId: string }>;
  bidirectional?: boolean;
};
export type ProjectGraphExternalEnvironment = {
  id: string;
  name: string;
  functions: ProjectGraphExternalFunction[];
  /** Provider project/environment that exposes this consumer-side connection. */
  provider?: { projectKey: string; environmentId: string };
};
export type ProjectGraphDomain = { id: string; environmentId: string; name: string; accent: string };
export type ProjectGraphComponent = { id: string; domainId: string; title: string };
export type ProjectGraphFunctionCaller = { componentId?: string; externalEnvironmentId?: string };
export type ProjectGraphFunction = {
  functionId: string;
  providerComponentId?: string;
  providerExternalEnvironmentId?: string;
  callers: ProjectGraphFunctionCaller[];
  bidirectional?: boolean;
  title: string;
  name: string;
};
export type ProjectGraphFunctionCall = {
  id: string;
  functionId: string;
  title: string;
  name: string;
  callerComponentId?: string;
  callerExternalEnvironmentId?: string;
  providerComponentId?: string;
  providerExternalEnvironmentId?: string;
  bidirectional?: boolean;
};
export type ProjectGraphLegacyInterfaceCaller = { domainId?: string; externalEnvironmentId?: string };
export type ProjectGraphLegacyInterface = {
  interfaceId: string;
  definitionDomainId?: string;
  callers: ProjectGraphLegacyInterfaceCaller[];
  /** Draw both arrowheads when the contract includes callbacks registered by its caller. */
  bidirectional?: boolean;
  /** Resolved from the Interface record in its definition Domain. */
  title: string;
  name: string;
};
export type ProjectGraphLegacyCommunication = {
  id: string;
  interfaceId: string;
  title: string;
  name: string;
  callerDomainId?: string;
  callerExternalEnvironmentId?: string;
  definitionDomainId?: string;
  interfaceOwnerExternalEnvironmentId?: string;
  bidirectional?: boolean;
};
export type ProjectGraphLegacyRelation = { fromDomainId: string; toDomainId: string; interfaceId: string; label: string };
/** Parent/child callback collaboration. These are intentionally Domain links, not Interface nodes. */
export type ProjectGraphCallbackRelation = { id: string; domainIds: [string, string]; callbacks: string[] };
export type ProjectGraph = {
  environments: ProjectGraphEnvironment[];
  externalEnvironments: ProjectGraphExternalEnvironment[];
  domains: ProjectGraphDomain[];
  /** Legacy schema v8 Domain level connections; absent from canonical graph responses. */
  interfaces: ProjectGraphLegacyInterface[];
  domainRelations: ProjectGraphLegacyRelation[];
  callbackRelations: ProjectGraphCallbackRelation[];
  /** Legacy schema v8 graph projection, derived from canonical Component Function calls. */
  communications: ProjectGraphLegacyCommunication[];
  /** Canonical graph nodes and links. Environment/Domain relations are projections. */
  components?: ProjectGraphComponent[];
  functions?: ProjectGraphFunction[];
  functionCalls?: ProjectGraphFunctionCall[];
};
export type SuperworkEnvironment = {
  id: string;
  name: string;
  sourceDirectory?: string;
  file: string;
  introduction: string;
  deploymentConfigs: DeploymentConfig[];
  domains: SuperworkDomain[];
};
export type DeploymentConfig = {
  id: string;
  name: string;
  platform: string;
  architecture: string;
  runtimeRequirements: string[];
  setupMarkdown: string;
  launchMarkdown: string;
};
export type SuperworkProjectData = {
  project: { id: string; name: string; purposeMarkdown: string; startupInstructionsMarkdown: string; workflows: ProjectWorkflowGuide[]; projectGraph: ProjectGraph; testExecution: TestExecutionSettings };
  environments: SuperworkEnvironment[];
  testCatalog?: TestCatalog;
  testCatalogError?: string;
  rootErrors: string[];
  rootWarnings: string[];
};

export type TestExecutionSettings = { maxParallelTests: number; timeoutMs: number };

export type LocalProjectOption = { id: string; name: string; folders: string[] };
