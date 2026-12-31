---
name: superwork-action-source-change
description: Changes project source, UI, configuration, dependencies, or Skill files while preserving current work and matching the approved Plan. Use after the user authorizes implementation.
---

# Source Change Action

## Inputs

An approved implementation target, acceptance criteria, relevant source paths, and existing worktree state.

## Procedure

1. Inspect the existing implementation and callers before editing. Follow repository instructions and use an isolated worktree only when the task or repo workflow calls for one.
2. Preserve the full accepted outcome and acceptance criteria. “Smallest coherent change” limits the diff and unnecessary complexity; it never authorizes shrinking the user's goal, dropping a material workflow or edge case, or substituting an MVP unless that scope is explicitly authorized.
3. If delivery is staged, implement a coherent, testable stage that fits the documented end goal. Record deferred requirements, their reason, dependencies, user-visible effect, and verification status in the Plan. Do not imply the full request is complete while any accepted behavior remains deferred.
4. Challenge the implementation plan for a missing critical path, an assumption that could force rework, or a symptom-only fix. Verify material assumptions with the cheapest discriminating source, contract, or runtime check. Include only changes supported by the accepted outcome, current project evidence, or a concrete risk; avoid speculative abstractions and future-proofing.
5. Preserve unrelated user changes. Implement only the persistence and migration compatibility explicitly required by the task; keep legacy parsing at the input boundary and emit the canonical model on writes and public reads.
6. Update or add focused tests when implementation behavior changes. Do not describe a code edit as verified before running the relevant checks.

## Output

List changed paths and behavior, which accepted criteria they cover, relevant tests/checks still required, and any deferred requirements with their reasons. Keep changes inspectable for review.
