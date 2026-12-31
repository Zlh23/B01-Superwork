---
name: superwork-action-project-context
description: Collects the current Superwork project, Plan, documents, source locations, Git state, and existing test status before a project action. Use at the start of project implementation, review, UI, performance, or release work.
---

# Project context

Reuse current records. Resolve an unknown projectKey via `list_projects`. Check the Project `workflowIndex` with `read_entity`, supplying known `workflowIds` in that call. Expand only relevant guides. Check missingWorkflowIds before adding guides. includeFull excludes workflowIds. Proactively repair missing, incomplete or stale primary flows via `superwork-action-document-patch`. Without records use repository context, initializing only when requested.

## Select the smallest relevant read

- `query_tasks` accepts one selector. taskId reads details directly, query finds candidates, milestoneId filters the list. Omit all to list tasks. Only taskId accepts include (documents, tests, evidence). For older evidence include evidence and use evidenceOffset/evidenceLimit, newest first.
- Use `read_roadmap` for plan questions or unresolved milestone choice. milestoneId and includeFull are exclusive. A missing task may be published. `read_versions` lists releases, refresh applies to this list only. Choose tag for an unpaged snapshot, currentTag for its predecessor or beforeTag for older releases. Follow nextOffset with offset and limit on paged results.
- Use `read_entity` for original documents, `search_project` for discovery and `read_project_map` for structure or diagnostics. Check workspace source for implementation claims.
- Trace providers and callers with `read_document_relations` (target, optional depth). Feature ownership does not prove a call. Verify actual usage even when a link is absent.
- For rationale, page through `query_decision_sources` by query. Check original tasks, sections or local Tags at recorded commits. Cite workspace/version, ID and a short passage. Distinguish proposals, decisions and current rules. Report gaps and search scope. Completion alone proves neither adoption nor reasons.

## Resume

Before editing inspect project rules and worktree changes. Check branch and Tags for Git, comparison or delivery. Match criteria to evidence scope and current source revision. Check current tests and history as needed. A completed task with stale tests remains completed but needs fresh verification. No test target gives no automated conclusion. Distinguish verified, unverified and unperformed work. Continue from the first unmet criterion within authorization. Clarify unresolved ambiguity. No handoff required.

For example, find candidates with `query_tasks({"projectKey":"B01-Superwork","query":"MCP"})` or inspect a known task with `query_tasks({"projectKey":"B01-Superwork","taskId":"orpc-mcp-migration","include":["tests"]})`.
