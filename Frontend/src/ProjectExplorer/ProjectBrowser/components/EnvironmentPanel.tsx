"use client";

import { useMemo, type CSSProperties, type ReactNode } from "react";
import type { SuperworkData, SuperworkEnvironment, SuperworkFeature, SuperworkFunction, ProjectGraph } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import { colorsForDomains, displayEnvName } from "../../shared/displayModel";
import type { DocumentNavigation, FeatureFocus, FocusInput } from "../../../WorkspaceLayout/FocusNavigation/navigation/focusModel";
import { WorkspaceLayoutTree, type WorkspaceSplitDefinition } from "@a03/workspace-ui";
import { findSplitDefinition } from "../../../shared/workbenchLayoutTree";
import { ProjectGraphView } from "../../RelationshipGraphs/components/ProjectGraphView";
import { DomainOverview } from "./OverviewSectionsView";
import { computeItems, environmentDistributionGroups, projectDistributionGroups } from "../domainDistributionModel";
import { DesignDistribution } from "./DomainDesignDistribution";
import { DesignDescription, EntityTypeHeading } from "./DesignDescription";
import { componentColor } from "../../RelationshipGraphs/graphAdapters/componentFreePortGraph";
import { ComponentGraphCanvas } from "../../RelationshipGraphs/components/ComponentGraphCanvas";
import { countDomainChanges, countEnvironmentChanges, countChanges, compareEntityLists } from "../../shared/documentComparison";
import type { TestStatusIndicatorMaps } from "../../../shared/testStatusIndicator";

type EnvironmentPanelProps = { testIndicators?: TestStatusIndicatorMaps; projectKey: string; projectGraph: ProjectGraph; environments: SuperworkEnvironment[]; previousEnvironments?: SuperworkEnvironment[]; comparisonActive?: boolean; view: DocumentNavigation; onDocsFocus: (target: FocusInput) => void; onSelectExternalFunction?: (externalEnvironmentId: string, functionId: string) => void };
type DomainPanelProps = { testIndicators?: TestStatusIndicatorMaps; projectKey?: string; projectGraph?: ProjectGraph; environments: SuperworkEnvironment[]; previousEnvironments?: SuperworkEnvironment[]; comparisonActive?: boolean; view: DocumentNavigation; onDocsFocus: (target: FocusInput) => void; onSelectSourceFile?: (domainName: string, path: string) => void; openFeatures?: FeatureFocus[]; onOpenFeaturesChange?: (features: FeatureFocus[]) => void; selectedEntity?: { domainId: string; entityType: "Data" | "Feature" | "Function"; featureId: string } | null; selectedComponentId?: string; onSelectComponent?: (componentId: string) => void; onSelectFeature?: (domainId: string, entityType: "Data" | "Feature", feature: SuperworkData | SuperworkFeature) => void; onSelectFunction?: (domainId: string, feature: SuperworkFunction) => void; onSelectExternalFunction?: (externalEnvironmentId: string, functionId: string) => void; part?: "all" | "selector" | "content" | "componentEntities" | "polygonHeading" };


export function EnvironmentPanel({ projectKey, projectGraph, environments, previousEnvironments = [], comparisonActive = false, view, onDocsFocus, onSelectExternalFunction, testIndicators }: EnvironmentPanelProps) {
  const env = environments.find(item => item.name === view.activeName);
  const previousEnv = comparisonActive ? previousEnvironments.find(item => item.id === env?.id) : undefined;
  const environmentId = projectGraph.environments.find(item => item.name === env?.name)?.id;
  const selectGraphEnvironment = (environmentName: string) => onDocsFocus({ envName: environmentName });
  const selectGraphDomain = (domainId: string) => {
    const domain = projectGraph.domains.find(item => item.id === domainId);
    const owner = domain && projectGraph.environments.find(item => item.id === domain.environmentId);
    if (domain && owner) onDocsFocus({ envName: owner.name, domain: domain.name });
  };
  const selectGraphFunction = (functionId: string) => {
    const definition = projectGraph.functions?.find(item => item.functionId === functionId);
    if (!definition) {
      const externalOwner = projectGraph.externalEnvironments.find(environment => environment.functions?.some(item => item.id === functionId));
      if (externalOwner) onSelectExternalFunction?.(externalOwner.id, functionId);
      return;
    }
    const component = definition?.providerComponentId && projectGraph.components?.find(item => item.id === definition.providerComponentId);
    const domain = component && projectGraph.domains.find(item => item.id === component.domainId);
    const owner = domain && projectGraph.environments.find(item => item.id === domain.environmentId);
    if (domain && owner) onDocsFocus({ envName: owner.name, domain: domain.name, function: functionId });
  };
  const environmentGroups = projectDistributionGroups(environments).map(group => {
    const current = environments.find(item => item.name === group.id);
    const previous = current && previousEnvironments.find(item => item.id === current.id);
    return {
      ...group,
      title: displayEnvName(group.title),
      envName: group.id,
      changeCounts: comparisonActive ? countEnvironmentChanges(current, previous) : undefined,
      testIndicator: current ? testIndicators?.environments.get(current.id) : undefined,
    };
  });
  return <div className="env-panel doc-tabbed flex min-h-0 flex-col overflow-hidden">
    <DesignDistribution label="Environment" groups={environmentGroups} activeId={view.activeName} onChange={envName => onDocsFocus({ envName })} />
    {env ? <div className="doc-tabbed-panel panel-content-grid is-document env-body"><div className="env-body-stack panel-main-scroll"><div className="env-overview-slot"><div className="env-overview-scroll"><section className="environment-domain-diagram" aria-label="Environment 图">{environmentId ? <ProjectGraphView projectKey={projectKey} graph={projectGraph} environmentId={environmentId} environmentIntroduction={env.introduction} environmentDeploymentConfigs={env.deploymentConfigs} previousEnvironmentDeploymentConfigs={previousEnv?.deploymentConfigs} previousEnvironmentIntroduction={previousEnv?.introduction} comparisonActive={comparisonActive} onSelectEnvironment={selectGraphEnvironment} onSelectDomain={selectGraphDomain}/> : null}</section></div></div></div></div> : null}
  </div>;
}

export function DomainPanel({ projectKey = "", projectGraph, environments, previousEnvironments = [], comparisonActive = false, view, onDocsFocus, onSelectSourceFile, openFeatures, onOpenFeaturesChange, selectedEntity, selectedComponentId, onSelectComponent, onSelectFeature, onSelectFunction, testIndicators, part = "all", layoutDefinition }: DomainPanelProps & { layoutDefinition?: WorkspaceSplitDefinition }) {
  const env = environments.find(item => item.name === view.activeName);
  const domain = env?.domains.find(item => item.name === view.sectionId);
  const previousEnv = comparisonActive ? previousEnvironments.find(item => item.id === env?.id) : undefined;
  const previousDomain = previousEnv?.domains.find(item => item.id === domain?.id);
  const component = domain?.components.find(item => item.id === selectedComponentId) || domain?.components[0];
  const previousComponent = previousDomain?.components.find(item => item.id === component?.id);
  const activeSelection = selectedEntity?.domainId === domain?.id ? selectedEntity : null;
  const openEntityId = openFeatures?.[0];
  const matchesData = Boolean(openEntityId && domain?.data.some(item => item.id === openEntityId));
  const matchesFeature = Boolean(openEntityId && domain?.features.some(item => item.id === openEntityId));
  const matchesFunction = Boolean(openEntityId && domain?.components.some(component => component.functions.some(item => item.id === openEntityId)));
  const matchingCategories = Number(matchesData) + Number(matchesFeature) + Number(matchesFunction);
  const inferredFocusKind: "data" | "feature" | "function" | undefined = view.functionId
    ? "function"
    : matchingCategories === 1
      ? matchesData ? "data" : matchesFeature ? "feature" : "function"
      : undefined;
  const focusKind = activeSelection?.entityType === "Data" ? "data"
    : activeSelection?.entityType === "Feature" ? "feature"
    : activeSelection?.entityType === "Function" ? "function"
    : inferredFocusKind;
  const focusId = activeSelection?.featureId || (view.functionId || (inferredFocusKind ? openEntityId : undefined));
  const selectionForKind = (kind: "data" | "feature" | "function") => focusKind
    ? focusKind === kind && focusId ? [focusId] : []
    : matchingCategories > 1 ? []
    : openFeatures;
  const colors = useMemo(() => colorsForDomains(
    environments.flatMap(item => item.domains.map(entry => entry.name)),
    Object.fromEntries((projectGraph?.domains || []).map(item => [item.name, item.accent])),
  ), [environments, projectGraph]);
  if (!env || !domain) return part === "selector" || part === "polygonHeading" ? null : <div className="domain-panel" />;

  const selectorGroups = environmentDistributionGroups(env.domains).map(group => {
    const current = env.domains.find(item => item.name === group.id);
    const previous = current && previousEnv?.domains.find(item => item.id === current.id);
    return { ...group, stats: current ? environmentDistributionGroups([current])[0]?.stats || [] : [], color: colors[group.id], envName: env.name, domain: group.id, changeCounts: comparisonActive ? countDomainChanges(current, previous) : undefined, testIndicator: current ? testIndicators?.domains.get(current.id) : undefined };
  });
  const selector = <DesignDistribution label="Domain" showHeading={false} groups={selectorGroups} activeId={domain.name} onChange={name => onDocsFocus({ envName: env.name, domain: name })} />;
  const distributionItems = computeItems(selectorGroups);
  const lineCount = distributionItems.reduce((sum, item) => sum + item.lineCount, 0), fileCount = distributionItems.reduce((sum, item) => sum + item.fileCount, 0);
  const polygonHeading = <div className="workbench-polygon-heading" style={{ "--domain-accent": colors[domain.name] } as CSSProperties}><div className="workbench-polygon-heading__domain"><span>Domain</span><small>{lineCount} 行 · {fileCount} 文件</small></div></div>;
  const renderDomainGraph = () => {
    const select = (id: string, functionId?: string) => {
      const owner = projectGraph?.components?.find(c => c.id === id);
      const target = projectGraph?.domains.find(d => d.id === owner?.domainId);
      const environment = projectGraph?.environments.find(e => e.id === target?.environmentId);
      if (target && environment && (functionId || target.id !== domain.id))
        onDocsFocus({envName: environment.name, domain: target.name, function: functionId});
      onSelectComponent?.(id);
    };
    return <div className="project-graph__viewport project-graph__viewport--environment">
      <div className="project-graph__context-row">
        <section className="project-graph__purpose-card project-graph__environment-context">
          <h3>{domain.name}</h3>
          <DomainOverview markdown={domain.intro}
            previousMarkdown={previousDomain?.intro} comparisonActive={comparisonActive}/>
        </section>
      </div>
      {projectGraph && <ComponentGraphCanvas projectKey={projectKey} graph={projectGraph} domainId={domain.id}
        onSelectBoundary={(environmentId, domainId) => {
          const target = projectGraph.environments.find(e => e.id === environmentId);
          if (target) onDocsFocus({ envName: target.name, domain: projectGraph.domains.find(d => d.id === domainId)?.name });
        }}
        onSelectComponent={id => select(id)} onSelectFunction={id => {
          const fn = projectGraph.functions?.find(entry => entry.functionId === id);
          if (fn?.providerComponentId) select(fn.providerComponentId, id);
        }}/>}
    </div>;
  };
  const renderDomainRegion = (region: string, nestedLayout: WorkspaceSplitDefinition | null): ReactNode => {
    if (region === "domainOverview") return renderDomainGraph();
    if (region === "domainEntities") return <section className="component-relationship-panel" aria-label="Component 详情">
      {component ? <>
        <DesignDistribution label="Component" groups={domain.components.map(item => ({
          id: item.id, title: item.title, color: projectGraph && componentColor(projectGraph, item.id), stats: item.sourceInventory, envName: env.name, domain: domain.name,
        }))} onSelectSourceFile={(_, path) => onSelectSourceFile?.(domain.name, path)} activeId={component.id} onChange={id => onSelectComponent?.(id)} />
        <div className="domain-design-desc domain-overview-scroll component-summary" style={{"--domain-accent": projectGraph && componentColor(projectGraph, component.id)} as CSSProperties}>
          <DomainOverview label="Component 简介" markdown={component.intro ?? null} previousMarkdown={previousComponent?.intro} comparisonActive={comparisonActive}/>
          <DesignDescription key={component.id} collectionTitle="Function" entityKind="function"
            entities={component.functions} previousEntities={previousComponent?.functions} comparisonActive={comparisonActive}
            openFeatures={selectionForKind("function")} focusKind={focusKind} focusId={focusId}
            onSelectFeature={entity => {
              onDocsFocus({envName: env.name, domain: domain.name, function: entity.id});
              onSelectFunction?.(domain.id, entity as SuperworkFunction);
            }}/>
        </div>
      </> : <p className="workbench-empty">此 Domain 尚无 Component</p>}
    </section>;
    if (!component) return null;
    if (region === "componentEntities" && nestedLayout) return <WorkspaceLayoutTree definition={nestedLayout} splitProps={{domainDataFeature:{className:"domain-entities-split",headerRowMode:"overlay",headerRow:[
      <EntityTypeHeading key="data-heading" title="Data" count={component.data.length} changes={comparisonActive ? countChanges(compareEntityLists(component.data, previousComponent?.data || []).map(item => item.change)) : undefined} />,
      <EntityTypeHeading key="feature-heading" title="Feature" count={component.features.length} changes={comparisonActive ? countChanges(compareEntityLists(component.features, previousComponent?.features || []).map(item => item.change)) : undefined} />,
    ]}}} renderRegion={renderDomainRegion}/>;
    if (region === "domainData") return <div className="domain-entities-pane domain-data-pane"><DesignDescription key={`${component.id}:data`} entities={component.data} previousEntities={previousComponent?.data} comparisonActive={comparisonActive} entityKind="data" collectionTitle="Data" showHeading={false} openFeatures={selectionForKind("data")} onOpenFeaturesChange={onOpenFeaturesChange} focusKind={focusKind} focusId={focusId} onSelectFeature={entity => { onDocsFocus({ envName: env.name, domain: domain.name }); onSelectFeature?.(domain.id, "Data", entity as SuperworkData); }} /></div>;
    if (region === "domainFeatures") return <div className="domain-entities-pane domain-features-pane"><DesignDescription key={`${component.id}:features`} entities={component.features} previousEntities={previousComponent?.features} comparisonActive={comparisonActive} entityKind="feature" collectionTitle="Feature" testIndicators={testIndicators?.features} showHeading={false} openFeatures={selectionForKind("feature")} onOpenFeaturesChange={onOpenFeaturesChange} focusKind={focusKind} focusId={focusId} onSelectFeature={entity => { onDocsFocus({ envName: env.name, domain: domain.name }); onSelectFeature?.(domain.id, "Feature", entity as SuperworkFeature); }} /></div>;
    throw new Error(`Unknown Domain layout region: ${region}`);
  };
  const domainLayout = layoutDefinition ?? findSplitDefinition("domainFeatureContent");
  const content = <div className="doc-tabbed-panel domain-content-body domain-design-document" style={{ "--domain-accent": colors[domain.name] } as CSSProperties} data-env={env.name} data-domain={domain.name} data-entity-type="Domain">
    {domainLayout ? <WorkspaceLayoutTree definition={domainLayout} splitProps={{domainFeatureContent:{className:"domain-design-content-split"}}} renderRegion={renderDomainRegion}/> : null}
  </div>;
  if (part === "selector") return selector;
  if (part === "componentEntities") return <section className="workbench-card workbench-component-entities" aria-label="Component Data 和 Feature" style={{ "--domain-accent": projectGraph && component ? componentColor(projectGraph, component.id) : colors[domain.name] } as CSSProperties}>{renderDomainRegion("componentEntities", findSplitDefinition("domainDataFeature") ?? null)}</section>;
  if (part === "polygonHeading") return polygonHeading;
  if (part === "content") return <div className="domain-panel" aria-label="Domain 内容"><div className="domain-panel__scope"><div className="domain-content-slot doc-tabbed">{content}</div></div></div>;
  return <div className="domain-panel" aria-label="Domain 内容"><div className="domain-panel__scope"><div className="domain-content-slot doc-tabbed" style={{ "--domain-accent": colors[domain.name] } as CSSProperties}>{selector}{content}</div></div></div>;
}
