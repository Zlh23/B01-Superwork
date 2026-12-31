import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { DomainPanel } from "../../../src/ProjectExplorer/ProjectBrowser/components/EnvironmentPanel.tsx";
import { WorkspaceLayoutProvider } from "../../../src/WorkspaceLayout/DocumentWorkbench/workspace/WorkspaceLayout.tsx";

test("Domain panel applies its assigned Domain color to the selected Domain content", () => {
  const environment = {
    id: "ui", name: "UI Environment", file: "environments/ui.json", introduction: "UI",
    domains: [{
      id: "documents", environmentId: "ui", name: "Documents", intro: "Document reading.",
      sourceInventory: [], data: [], components: [{ id: "document-reading", title: "Document Reading", intro: "Reads project files.", sourceInventory: [], data: [], functions: [], features: [{ id: "read-source", title: "Read source", sections: [
        { title: "Behavior", contentMarkdown: "Loads a selected source file." },
        { title: "Failure", contentMarkdown: "Shows source load errors." },
      ] }] }],
    }],
  };
  const projectGraph = {
    environments: [{ id: "ui", name: "UI Environment" }], externalEnvironments: [],
    domains: [{ id: "documents", environmentId: "ui", name: "Documents", accent: "#28a9a0" }],
    components: [{ id: "document-reading", domainId: "documents", title: "Document Reading" }],
    interfaces: [], callbackRelations: [], communications: [], domainRelations: [],
  };
  const props = {
    projectGraph,
    environments: [environment],
    view: { activeName: "UI Environment", sectionId: "Documents", functionId: "" },
    onDocsFocus: () => {},
  };
  const markup = ["content", "componentEntities"].map(part => renderToStaticMarkup(React.createElement(WorkspaceLayoutProvider, null, React.createElement(DomainPanel, { ...props, part })))).join("");
  const document = new JSDOM(`<main>${markup}</main>`).window.document;
  assert.match(document.querySelector(".domain-content-body").getAttribute("style"), /--domain-accent:#28a9a0/);
  assert.equal(document.querySelector('[data-entity-type="Domain"]')?.getAttribute("data-domain"), "Documents");
  assert.equal(document.querySelector('[data-entity-type="feature"] .feature-card__title')?.textContent.trim(), "Read source");
});
