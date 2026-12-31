---
name: superwork-action-debug
description: Investigate reported bugs, especially intermittent failures, integration problems, and symptoms that persist despite passing tests. Use for debugging, diagnosis, or fixes even when exact reproduction is unavailable.
---

# Debug from expected behavior

Accept the user's report as evidence that the failure occurred. Start from the observed symptom. A clean run or a green suite only describes the conditions it covered. Do not ask the user to prove the bug, require an exact replay, or dismiss the report after a failed reproduction attempt. Treat any proposed cause as a hypothesis.

## Locate the broken responsibility

1. State the user-visible outcome that must hold across inputs, timing, and environments. Separate that rule from incidental details in the report.
2. Read the relevant code and trace ownership of state, ordering, handoffs, and completion. Identify the narrowest boundary that could violate the rule. Check what existing tests actually observe. Use logs and reproductions when their results can distinguish causes or validate a fix. Stop chasing a particular occurrence when replay adds no information.
3. If the defect and correction are clear, make the authorized fix and check the affected behavior directly. For uncertain platform behavior, use `superwork-action-technical-research` to compare the contract with official documentation and a working reference implementation.
4. For a complex or intermittent failure, design a minimal prototype around the suspected mechanism before changing the full implementation. For diagnosis-only requests, describe the experiment and stop at the requested boundary. Follow the implementation flow's task and authorization requirements before writing code.

## Prove the mechanism and the integration

- Use `superwork-action-feature-prototype` to record the question, assumptions, inputs, observable pass/fail rule, and executable experiment. Keep the dependencies that determine correctness. Remove unrelated UI and services.
- Vary the conditions that stress the rule, such as ordering, delays, interruption, or boundary values. Include a known bad case where practical to show the check can fail. Observe the result independently of the subsystem claiming success.
- If the prototype fails, revise the mechanism and repeat. Once it passes, connect it to real project inputs and Function contracts. If only integration fails, isolate the differing boundary. After real-input validation, integrate the proven logic and verify the normal user entry point with the same rule.
- Retain the regression check. Report what was observed, what the evidence supports about the cause, and what was verified in the prototype and in production. An unreproduced occurrence alone cannot close a bug.

## Example — playback

A user reports different final frames on different runs and music continuing after the picture stops. Trace who advances the timeline, draws video, schedules audio, and signals completion. For an N-frame sequence starting at zero, require the playhead and displayed picture to finish at N−1 and audio to end at the sequence boundary. Use numbered frames and synchronized tones, delay each stream, seek during playback, and inspect decoded pixels and output samples. Repeat with real packet boundaries and the editor controls. The particular frame where one run stopped is an observation, not the acceptance rule.
