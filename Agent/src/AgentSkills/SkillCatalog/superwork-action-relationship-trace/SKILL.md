---
name: superwork-action-relationship-trace
description: Traces a documented Data, Feature, or Function through its Component source definition, callers, data flow, and project graph. Use when reviewing ownership, cross-Component calls, callbacks, diagrams, or source/document alignment.
---

# Relationship Trace Action

## Inputs

An entity, behavior, suspected dependency, or review scope.

## Procedure

1. Start from `read_document_relations` with a stable Domain, Component, Feature or Function reference. For a Function, confirm the direct caller-to-provider edge first, then follow additional hops. Keep owner-level bindings separate from direct Feature references. Read the owning Domain, Component, Data, Feature, Function, and relevant graph binding through MCP.
2. Search the source for the declared operation, implementation, imports, invocation sites, callback registration/invocation, inputs, outputs, and side effects.
3. Follow the complete interaction to its caller and compare it with the Function definition and graph direction. Distinguish runtime calls from type-only imports and same-Component implementation details.
4. Check for real calls without a contract, declared contracts without callers, wrong ownership, duplicate or reverse edges, and cycles. Use the project's documented rules to decide which are defects.

## Cross-project environments

- A Component owns its source directory and declares the Functions it provides. Environment and Domain diagrams are aggregate projections of the single persisted Component-to-Component Function graph. A Domain diagram resolves same-Domain calls to Components, other-Domain calls to Domains, and other-Environment calls to Environments.
- A consumer records a concrete `projectGraph.externalEnvironments` entry with a `provider` reference (`projectKey` and `environmentId`). External Function records and graph bindings identify which consumer Components call that provider.
- Trace consumer Component → external Environment → provider project/Environment → provider Component Function. Confirm the referenced Environment, Component, and Function IDs against the provider project's current Superwork map and source.
- Do not create a generic project-to-project dependency edge or invent a caller to make a provider Function appear connected.

## Output

Provide a concise trace: definition → caller → data/result, the corresponding records/graph edge, evidence locations, and any mismatch. Do not infer a call solely from a type or component prop.
