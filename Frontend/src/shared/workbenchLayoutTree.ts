import type { WorkspaceSplitDefinition } from "@a03/workspace-ui";

export const DIVIDER_SIZE_PX = 8;

/** The tree records the real workbench panes and their split relationships. */
export const WORKBENCH_LAYOUT_TREE: WorkspaceSplitDefinition = {
  id: "workspaceShell",
  axis: "horizontal",
  sizes: [0.31, 0.22, 0.47],
  minSizes: [300, 240, 480],
  cascade: true,
  labels: ["展示数据", "Domain 内容", "项目工作区"],
  children: [
    {
      region: "visualData",
      layout: {
        id: "environmentColumn",
        axis: "vertical",
        sizes: [0.42, 0.58],
        minSizes: [220, 220],
        cascade: false,
        labels: ["项目图", "Environment 图"],
        children: [{ region: "projectSummary" }, { region: "environment" }],
      },
    },
    {
      region: "domainContent",
      layout: {
        id: "domainFeatureContent",
        axis: "vertical",
        sizes: [0.82, 0.18],
        minSizes: [220, 145],
        cascade: false,
        labels: ["Domain", "Component"],
        children: [
          { region: "domainOverview" },
          { region: "domainEntities" },
        ],
      },
    },
    {
      region: "rightWorkspace",
      layout: {
        id: "rightWorkspaceContent",
        axis: "vertical",
        sizes: [0.38, 0.62],
        minSizes: [140, 180],
        cascade: false,
        labels: ["Component Data 与 Feature", "项目与文档"],
        children: [
          {
            region: "componentEntities",
            layout: {
              id: "domainDataFeature",
              axis: "horizontal",
              sizes: [0.42, 0.58],
              minSizes: [120, 160],
              cascade: false,
              labels: ["Data", "Feature"],
              children: [{ region: "domainData" }, { region: "domainFeatures" }],
            },
          },
          {
            region: "workbenchReader",
            layout: {
              id: "projectReader",
              axis: "vertical",
              sizes: [1],
              minSizes: [180],
              cascade: false,
              labels: ["文档阅读器"],
              children: [{ region: "documentReader" }],
            },
          },
        ],
      },
    },
  ],
};

export function findSplitDefinition(id: string, node: WorkspaceSplitDefinition = WORKBENCH_LAYOUT_TREE): WorkspaceSplitDefinition | undefined {
  if (node.id === id) return node;
  for (const child of node.children) {
    if ("id" in child) {
      const found = findSplitDefinition(id, child);
      if (found) return found;
    } else if (child.layout) {
      const found = findSplitDefinition(id, child.layout);
      if (found) return found;
    }
  }
  return undefined;
}
