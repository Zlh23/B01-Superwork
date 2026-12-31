import { publishTest } from "./devConsole";

export type ScheduledRunStatus = { runId: string; testId: string; title: string; resourceTags: string[] };
type ScheduledJob = {
  projectKey: string;
  runId: string;
  jobId: string;
  testId: string;
  title: string;
  resourceTags: string[];
  maxParallelTests: number;
  resolve: (value?: unknown) => void;
  reject: (error: Error) => void;
  execute: (signal: AbortSignal) => Promise<unknown>;
  onStart?: () => void;
  controller: AbortController;
  state: "queued" | "running";
};

const queue: ScheduledJob[] = [];
const active = new Map<string, ScheduledJob>();
const heldTags = new Set<string>();
const listeners = new Set<() => void>();
const projectLimits = new Map<string, number>();

function changed(run: ScheduledJob, phase: string) {
  publishTest(run.projectKey, run.runId, "test.output", `Test invocation ${phase}`, {
    phase, jobId: run.jobId, resourceTags: run.resourceTags,
  }, Date.now(), `scheduling/${run.jobId}/${phase}`);
  for (const listener of listeners) listener();
}

function projectActiveCount(projectKey: string): number {
  return [...active.values()].filter(job => job.projectKey === projectKey).length;
}

function canStart(job: ScheduledJob): boolean {
  if (projectActiveCount(job.projectKey) >= job.maxParallelTests) return false;
  return job.resourceTags.every(tag => !heldTags.has(tag));
}

function pump() {
  // Keep scanning: a blocked resource set must not stop an unrelated invocation.
  for (let index = 0; index < queue.length;) {
    const job = queue[index];
    if (!canStart(job)) { index += 1; continue; }
    queue.splice(index, 1);
    job.state = "running";
    active.set(job.jobId, job);
    for (const tag of job.resourceTags) heldTags.add(tag);
    job.onStart?.();
    changed(job, "running");
    void job.execute(job.controller.signal).then(value => job.resolve(value), error => job.reject(error instanceof Error ? error : new Error(String(error))))
      .finally(() => {
        active.delete(job.jobId);
        for (const tag of job.resourceTags) heldTags.delete(tag);
        for (const listener of listeners) listener();
        pump();
      });
  }
}

export function scheduleTestInvocation<T>(options: {
  projectKey: string;
  runId: string;
  jobId: string;
  testId: string;
  title: string;
  resourceTags: string[];
  maxParallelTests: number;
  execute: (signal: AbortSignal) => Promise<T>;
  onStart?: () => void;
}): { promise: Promise<T>; cancel: () => void } {
  const job: ScheduledJob = {
    ...options,
    resourceTags: [...new Set(options.resourceTags)].sort(),
    maxParallelTests: Math.max(1, Math.floor(options.maxParallelTests)),
    controller: new AbortController(),
    state: "queued",
    resolve: () => undefined,
    reject: () => undefined,
  };
  projectLimits.set(job.projectKey, job.maxParallelTests);
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  job.resolve = value => resolve(value as T);
  job.reject = reject;
  queue.push(job);
  changed(job, "queued");
  pump();
  return { promise, cancel: () => {
    if (job.state === "queued") {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
      job.controller.abort();
      job.reject(new Error("测试运行已取消"));
      for (const listener of listeners) listener();
      pump();
    } else job.controller.abort();
  } };
}

export function cancelScheduledRun(projectKey: string, runId: string): boolean {
  const jobs = [...queue, ...active.values()].filter(job => job.projectKey === projectKey && job.runId === runId);
  if (!jobs.length) return false;
  for (const job of jobs) {
    if (job.state === "queued") {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
      job.controller.abort();
      job.reject(new Error("测试运行已取消"));
    } else job.controller.abort();
  }
  for (const listener of listeners) listener();
  pump();
  return true;
}

export function getScheduledRuns(projectKey: string): { maxParallelTests: number; running: ScheduledRunStatus[]; queued: ScheduledRunStatus[] } {
  const summarize = (items: ScheduledJob[]): ScheduledRunStatus[] => {
    return items.filter(job => job.projectKey === projectKey)
      .map(job => ({ runId: job.runId, testId: job.testId, title: job.title, resourceTags: [...job.resourceTags] }));
  };
  return {
    maxParallelTests: projectLimits.get(projectKey) ?? 1,
    running: summarize([...active.values()]),
    queued: summarize(queue),
  };
}

export function subscribeScheduledRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
