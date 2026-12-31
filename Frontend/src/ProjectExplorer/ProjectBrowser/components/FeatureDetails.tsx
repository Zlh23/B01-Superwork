"use client";

import type { SuperworkFeature } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import { MarkdownView } from "../../shared/MarkdownView";
import { compareEntityLists, type DocumentChange } from "../../shared/documentComparison";
import { DocumentChangeMarker } from "./DesignDescription";
import { DetailPanel, Disclosure } from "@a03/workspace-ui";

export function FeatureDetails({ feature, previousFeature, comparisonActive = false, change }: { feature: SuperworkFeature; previousFeature?: SuperworkFeature; comparisonActive?: boolean; change?: DocumentChange }) {
  const sections = comparisonActive
    ? compareEntityLists(
        (change === "removed" ? [] : feature.sections || []).map(section => ({ ...section, id: section.title })),
        (previousFeature?.sections || []).map(section => ({ ...section, id: section.title })),
      )
    : (feature.sections || []).map(section => ({ entity: section, change: undefined }));
  return <DetailPanel className="feature-details" title={<><DocumentChangeMarker change={change}/>{feature.title}</>}>
    {sections.map(({entity:section,change:sectionChange}) => <Disclosure className={`feature-detail-card${sectionChange?` is-document-${sectionChange}`:""}`} key={section.title} title={<span className="feature-detail-card__summary">
        <DocumentChangeMarker change={sectionChange}/><span>{section.title}</span>
      </span>}>
      <MarkdownView className="feature-detail-card__content" markdown={section.contentMarkdown}/>
      {comparisonActive&&sectionChange==="modified"?<Disclosure className="document-previous-content" title="上一版本内容"><MarkdownView markdown={previousFeature?.sections.find(item=>item.title===section.title)?.contentMarkdown||"暂无内容"}/></Disclosure>:null}
    </Disclosure>)}
  </DetailPanel>;
}
