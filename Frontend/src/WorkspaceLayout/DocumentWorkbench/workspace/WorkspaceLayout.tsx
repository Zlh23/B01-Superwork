"use client";

import type { ReactNode } from "react";
import { WorkspaceLayoutProvider as SharedWorkspaceLayoutProvider, WorkspaceLayoutTree, type WorkspaceSplitDefinition } from "@a03/workspace-ui";
import { readPersistedLayout, writePersistedLayout } from "../layoutSettings";
import { WORKBENCH_LAYOUT_TREE } from "../../../shared/workbenchLayoutTree";

export { WorkspaceLayoutTree };

export function WorkspaceLayoutProvider({ children }: { children: ReactNode }) {
  return <SharedWorkspaceLayoutProvider
    definitions={WORKBENCH_LAYOUT_TREE as WorkspaceSplitDefinition}
    readPersistedLayout={readPersistedLayout}
    writePersistedLayout={writePersistedLayout}
  >{children}</SharedWorkspaceLayoutProvider>;
}
