---
name: superwork-action-document-patch
description: Reads and updates Superwork Roadmap, Plan, and entity records through the connected project MCP. Use when recording a project decision, task, acceptance evidence, or source/document change.
---

# Superwork Document Patch Action

## Inputs

The project key, stable record IDs, intended field changes, and evidence available.

## Procedure

1. Use the connected MCP tool schema. Read the target record when its existing fields affect the patch. A known task or entity ID and the needed fields are sufficient for a focused update.
2. Put durable project outcomes in Roadmap and version-scoped work, acceptance criteria, related documents, and test targets in the current Plan.
3. Apply the smallest focused patch through `update_roadmap` or `apply_project_patch`. Never edit `.Superwork` files directly.
   - When creating or changing a Domain's formal `name`, use English, including when correcting an existing project record. Explanatory fields can remain in the project's primary documentation language.
4. Use the returned change IDs, final status, and diagnostics as the receipt. Read again only when later work needs fields outside the receipt.
5. Record only observed evidence. Update status only after comparing implementation and verification with the acceptance criteria.

## Roadmap changes

Multiple milestones or none may be current. Every milestone of an in-progress task must be current. Pausing preserves progress. Reopen completed milestones as planned or current for rework. Submit only `{projectKey, changes}` to `update_roadmap`. Use `add_milestone` and `add_task` in the same batch for new work. Edit by stable ID using `update_milestone` or `update_task` with `fields`. Use `update_plan` for tag, summary, overview or milestoneIds. A structurally invalid Roadmap accepts only a single `repair_document` change containing the corrected complete `document`. Preserve evidence and IDs. Never mark work completed with a change.

## Project workflow descriptions

`ProjectRecord.workflows` stores project-specific onboarding and operational flows independently from Roadmap tasks. Update one guide with `apply_project_patch` using `{ op: "upsert_workflow", workflow }`; preserve unaffected entries and stable IDs. Read the workflow directory from the Project entity, expand only the relevant guide with `workflowIds`, then verify the updated entry with `read_entity` and `workflowIds`.

When a project is first documented or a primary user/Agent flow is found missing or stale, proactively add or revise the relevant guide without waiting for another request. A complete guide states when to use it, its prerequisites, ordered actions, actual MCP tools or commands, alternative/failure branches, and how to tell the flow succeeded. Ground every step in project source, records, or Skills; do not duplicate the full reusable Agent Skill text or invent unsupported behavior.

## Component Functions

For B01, use `<Environment>/src/<Domain>/<Component>` as the Component sourceDirectory and give every Component a concise, non-empty `intro` that describes its own responsibility. Pass `intro` to `upsert_component`; edit an existing introduction through the Component `intro` field. Legacy schema v8 Domain introductions seed the migrated Component introduction. Keep the Domain folder as a container. Group operations by the capability a caller uses and record the actual calling Components. Only the current Domain expands to Components in its diagram. Other Domains in the same Environment and other Environments appear as aggregate nodes.

Function contracts belong to Components. Use the Component-scoped Function entity and `upsert_component_entity` MCP patch; bind its callers by Component ID. `operations[].name` is the operation name shown in the Name column. `operations[].input` contains only the inputs: write the parameter names and types from inside the parentheses, without repeating the function name or wrapping the parameters as a call. For example, `name: "writeApplicationEvent"` pairs with `input: "level, source, event, message"`, not `log_event(level, source, event, message)`. Keep a full invocation only in `inputExample` when a call example is useful. `operations[].output` describes the returned value or result, without restating the operation name.

## Output

Report changed record IDs/paths, resulting status, diagnostics, and the evidence entered. If MCP is unavailable, preserve the intended change in conversation and report the blocker without bypassing MCP.
