"use client";

import type { SuperworkData, SuperworkFeature, SuperworkFunction } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import { MarkdownView } from "../../shared/MarkdownView";
import { DocumentChangeMarker } from "../../shared/DocumentChangeMarker";
import type { FeatureFocus } from "../../../WorkspaceLayout/FocusNavigation/navigation/focusModel";
import { compareEntityLists, countChanges, type ChangeCounts, type DocumentChange } from "../../shared/documentComparison";
import { ChangeBadge } from "./ChangeBadge";
import { TestStatusBadge, type TestStatusBadgeValue } from "./TestStatusBadge";
import { SelectableCard } from "@a03/workspace-ui";

type Entity = SuperworkData | SuperworkFeature | SuperworkFunction;
type EntityKind = "data" | "feature" | "function";

export function EntityTypeHeading({ title, count, changes }: { title: string; count: number; changes?: ChangeCounts }) {
  return <div className="design-topic__heading" aria-label={`${title}，${count} 项${changes ? `，新增 ${changes.added}，移除 ${changes.removed}，修改 ${changes.modified}` : ""}`} data-entity-type-heading={title}>
    <MarkdownView markdown={title} />
    <span className="distribution-navigation__changes entity-type-count" aria-label={`${count} 项 ${title}`} data-feature-count="true">{count}</span>
    <ChangeBadge changes={changes} label={title}/>
  </div>;
}

export { DocumentChangeMarker } from "../../shared/DocumentChangeMarker";

export function FeatureCard({ feature, kind, selected, muted, signalLabel, change, testIndicator, onSelect }: { feature: Entity; kind: EntityKind; selected?: boolean; muted?: boolean; signalLabel?: string; change?: DocumentChange; testIndicator?: TestStatusBadgeValue; onSelect?: (feature: Entity) => void }) {
  const subtitle = kind === "feature" || !("subtitle" in feature) ? undefined : feature.subtitle;
  const showMethod = kind === "function" && !!subtitle;
  const externalSignal = kind === "function" && "scope" in feature && feature.scope === "external";
  return <section className={`feature-card${change ? ` has-document-change is-document-${change}` : ""}`} data-entity-type={kind} data-function={kind === "function" ? feature.id : undefined} data-function-scope={kind === "function" && "scope" in feature ? feature.scope : undefined} data-document-change={change} data-selected={!!selected} data-focused={!!selected} data-focus-muted={muted ? "1" : undefined}>
    {change || externalSignal ? <div className="feature-card__markers">
      <DocumentChangeMarker change={change}/>
      {externalSignal ? <span className="interface-feature__signal" role="img" title={signalLabel || "外部 Function"} aria-label={`外部 Function${signalLabel ? `：${signalLabel}` : ""}`} data-communication-signal="true" data-function-id={feature.id}><svg viewBox="0 0 18 16" aria-hidden="true"><polygon points="4,1 14,1 17,8 14,15 4,15 1,8" /></svg></span> : null}
    </div> : null}
    <SelectableCard className={`feature-card__title${kind === "feature" && testIndicator ? " has-test-indicator" : ""}`} title={<><MarkdownView className={showMethod ? "interface-feature__title" : undefined} markdown={feature.title} />
      {kind === "feature" ? <><TestStatusBadge indicator={testIndicator} showCount={false} className="feature-card__test-indicator" />{"prototype" in feature && feature.prototype ? <span className="feature-card__prototype-marker" role="img" aria-label="有原型说明" title="有原型说明">★</span> : null}</> : null}</>}
      subtitle={subtitle && !showMethod ? subtitle : showMethod ? <span className="interface-feature__method" aria-label="Function 类型">{subtitle}</span> : undefined}
      selected={!!selected} onClick={() => onSelect?.(feature)} />
  </section>;
}

function EntityTypeSection({ title, kind, entities, previousEntities = [], comparisonActive = false, openFeatures, onOpenFeaturesChange, onSelectFeature, focusId, focusKind, testIndicators, showHeading = true }: { title: string; kind: EntityKind; entities: Entity[]; previousEntities?: Entity[]; comparisonActive?: boolean; openFeatures?: FeatureFocus[]; onOpenFeaturesChange?: (features: FeatureFocus[]) => void; onSelectFeature?: (feature: Entity) => void; focusId?: string; focusKind?: EntityKind; testIndicators?: ReadonlyMap<string,TestStatusBadgeValue>; showHeading?: boolean }) {
  const comparedEntities = comparisonActive ? compareEntityLists(entities, previousEntities) : entities.map(entity => ({ entity, change: undefined }));
  const changes = comparisonActive ? countChanges(comparedEntities.map(item => item.change)) : undefined;
  return <section className="design-topic" data-entity-type-section={title}>
    {showHeading ? <EntityTypeHeading title={title} count={entities.length} changes={changes} /> : null}
    <div className="design-topic__body">
      {comparedEntities.map(({ entity: feature, change }) => {
        const selected = focusKind ? focusKind === kind && focusId === feature.id : openFeatures?.includes(feature.id);
        return <FeatureCard key={feature.id} feature={feature} kind={kind} selected={selected} muted={focusKind === kind && focusId !== feature.id} change={change} testIndicator={kind === "feature" ? testIndicators?.get(feature.id) : undefined} onSelect={entity => { if (openFeatures && onOpenFeaturesChange) onOpenFeaturesChange([entity.id]); onSelectFeature?.(entity); }} />;
      })}
    </div>
  </section>;
}

export function DesignDescription({ entities, previousEntities, comparisonActive, collectionTitle, entityKind, openFeatures, onOpenFeaturesChange, onSelectFeature, focusId, focusKind, testIndicators, showHeading = true }: { testIndicators?: ReadonlyMap<string,TestStatusBadgeValue>; entities: Entity[]; previousEntities?: Entity[]; comparisonActive?: boolean; collectionTitle: string; entityKind: EntityKind; openFeatures?: FeatureFocus[]; onOpenFeaturesChange?: (features: FeatureFocus[]) => void; onSelectFeature?: (feature: Entity) => void; focusId?: string; focusKind?: EntityKind; showHeading?: boolean }) {
  return <div className="design-description">
    <EntityTypeSection title={collectionTitle} kind={entityKind} entities={entities} previousEntities={previousEntities} comparisonActive={comparisonActive} openFeatures={openFeatures} onOpenFeaturesChange={onOpenFeaturesChange} onSelectFeature={onSelectFeature} focusId={focusId} focusKind={focusKind} testIndicators={testIndicators} showHeading={showHeading} />
  </div>;
}
