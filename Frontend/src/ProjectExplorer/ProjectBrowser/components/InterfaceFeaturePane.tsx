"use client";

import type { SuperworkFunction } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import type { FeatureFocus } from "../../../WorkspaceLayout/FocusNavigation/navigation/focusModel";
import { FeatureCard } from "./DesignDescription";
import { compareEntityLists } from "../../shared/documentComparison";

export function InterfaceFeaturePane({ entities, previousEntities = [], comparisonActive = false, envName, domainName, openFeatures = [], onOpenFeaturesChange, communicationNames, onSelect }: { entities: SuperworkFunction[]; previousEntities?: SuperworkFunction[]; comparisonActive?: boolean; envName?: string; domainName?: string; openFeatures?: FeatureFocus[]; onOpenFeaturesChange?: (features: FeatureFocus[]) => void; communicationNames?: ReadonlyMap<string, string>; onSelect?: (feature: SuperworkFunction) => void }) {
  const compared = comparisonActive ? compareEntityLists(entities, previousEntities) : entities.map(entity => ({ entity, change: undefined }));
  if (!compared.length) return <section className="interface-feature-pane design-topic" aria-label="Function" data-env={envName} data-domain={domainName}><div className="design-topic__body"><p className="workbench-empty">此 Component 尚无 Function</p></div></section>;
  return <section className="interface-feature-pane design-topic" aria-label="Function" data-entity-type-section="Function" data-env={envName} data-domain={domainName}>
    <div className="design-topic__body">
      {compared.map(({ entity: feature, change }) => <FeatureCard key={feature.id} feature={feature} kind="function" selected={openFeatures.includes(feature.id)} signalLabel={feature.scope === "external" ? communicationNames?.get(feature.id) : undefined} change={change} onSelect={entity => { onOpenFeaturesChange?.([entity.id]); onSelect?.(entity as SuperworkFunction); }} />)}
    </div>
  </section>;
}
