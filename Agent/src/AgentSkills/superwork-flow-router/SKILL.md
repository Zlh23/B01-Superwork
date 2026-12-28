---
name: superwork-flow-router
description: Resumes an existing Superwork project in a new conversation and selects and composes project-maintenance workflows for an external Agent using a project's task records as shared context.
---

# Route by intent

Use the target project's MCP records. Reuse fresh reads and loaded Skills throughout the request. For missing context use `superwork-action-project-context`. With a known task ID, start with `query_tasks` and `taskId`. Follow its scope, criteria and references without a handoff. If multiple candidates still fit after inspection, ask which task before editing. Read-only requests need no Plan task.

## Project workflow descriptions

Check the Project `workflowIndex` once on entry and select relevant `workflowIds`. For missing, incomplete or stale primary flows, proactively create or complete the affected source-grounded descriptions via `superwork-action-document-patch`. Preserve unrelated guides.

## Changes

Before changing project code, confirm a current Plan task attached to a milestone. Documentation-only changes, including project records, can be made directly. Reuse matching unfinished work, adding the new scope and criteria. Otherwise use `update_roadmap` under a matching unfinished milestone or atomically add both milestone and task. Report registration blockers before coding. Record results and evidence on the same task, sync affected documents and keep incomplete work open.

## Select only the applicable flows and their required actions

- Faults, including intermittent or unexpected passes → `superwork-action-debug` first. Authorized fixes continue to implementation.
- Behavior, UI, code or document changes → `superwork-flow-implementation`. Screenshots provide context. Users check UI in actual use. For initial documentation also load `superwork-action-project-document-bootstrap`.
- Record, caller and source alignment → `superwork-flow-maintenance-review`.
- Design choices → `superwork-flow-design-planning`.
- Maintainability, obsolete code or boundaries → `superwork-flow-code-quality`.
- Speed, memory, loading or network → `superwork-flow-performance`.
- Agent coordination → `superwork-flow-collaboration`.
- B01 MCP or Skill changes → `superwork-action-refresh-mcp-skills`.
- Milestone archive → `superwork-flow-implementation`, then the milestone checkpoint in `superwork-action-github-delivery`. Default to main without creating a branch unless explicitly directed otherwise.
- An explicit user request to publish the current version authorizes `publish_project_release`. Complete required implementation and verification first.

Check scope and authorization against the request and task. Proceed with authorized routine work, including requested restarts, and report results. Inspection or restart does not authorize device takeover, remote writes, deployment or publication. Follow resource recovery rules and preview new deployment targets and files.
