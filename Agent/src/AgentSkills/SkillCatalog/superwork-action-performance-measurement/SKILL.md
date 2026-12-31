---
name: superwork-action-performance-measurement
description: Measures Superwork process memory, CPU, loading, rendering, and network activity and traces expensive work to its cause. Use when investigating high memory, lag, loading loops, or repeated requests.
---

# Performance Measurement Action

## Inputs

The affected process/app, reported workload or a controlled equivalent, and the reported symptom or time window.

## Procedure

1. Identify the relevant process and collect a baseline for memory, CPU, request volume, and interaction timing.
2. Exercise the reported workload or a controlled equivalent that stresses the suspected mechanism and observe allocation/render/request patterns over the same interval.
3. Trace repeated work to its trigger, cache lifetime, event subscription, or invalidation logic. Separate expected one-time loads from repeated polling.
4. After an authorized fix, repeat the same workload and compare the measurements and visible behavior.

## Output

Report process identity, measurement method, baseline and follow-up values, supported cause or remaining uncertainty, and uncertainty. Do not claim savings without a comparable baseline.
