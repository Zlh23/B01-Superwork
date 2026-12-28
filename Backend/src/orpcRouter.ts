import { watchGitHubProjects } from "./ProjectData/githubProjects";
import { os, eventIterator } from "@orpc/server";
import { z } from "zod";
import { createProjectsCatalogWatcher, resolveProjectDirectory } from "./ProjectData/localWorkspaceData";
import { subscribeProjectRealtimeEvents, type ProjectDataArea } from "./ProjectData/projectEventHub";
import { readProjectRoadmap, listPreviousGitHubLaunchVersion, listEarlierGitHubLaunchVersions, listGitHubLaunchVersions, readGitHubLaunchPlan } from "./ProjectData/roadmapService";
import { readProjectSource } from "./ProjectData/localWorkspaceData";
import { listProjectsForMcp, loadQueuedSuperworkProject } from "./ProjectData/documentWriteService";
import { readPreviousProjectDocumentSnapshot, readProjectDocumentSnapshotAtTag } from "./ProjectData/projectDocumentComparison";
import { ensureProjectFreePortLayouts, getFreePortLayoutJobStatus } from "./ProjectData/freePortLayoutService";
import { readFreePortLayout } from "./ProjectData/freePortLayoutStore";
import { readArchivePreview } from "./ProjectData/archivePreview";
import { ingestTestRun, listProjectTestRuns, readProjectTestRun, readCurrentProjectTestStatus } from "./ProjectValidation/testRunService";

const projectKey = z.string().min(1).describe("项目目录 ID，例如 B01-Superwork");

const projectEventSchema = z.object({ type: z.enum(["ready", "snapshot", "change"]), project: z.string(), revision: z.number(), areas: z.array(z.enum(["workspace", "roadmap", "tests", "catalog"])), paths: z.array(z.string()).optional() });

async function* projectEvents(project: string, catalog: boolean, signal?: AbortSignal) {
  const queue: Array<z.infer<typeof projectEventSchema>> = [];
  let wake: (() => void) | undefined;
  let closed = false;
  const push = (event: z.infer<typeof projectEventSchema>) => { queue.push(event); wake?.(); wake = undefined; };
  let stop = () => {};
  try {
    if (catalog) {
      const notify = () => push({type:"change", project:"", revision:Date.now(), areas:["catalog"]});
      const stopLocal = createProjectsCatalogWatcher(notify);
      const stopRemote = watchGitHubProjects(notify);
      stop = () => { stopLocal(); stopRemote(); };
    }
    else {
      const root = await resolveProjectDirectory(project);
      let revision = 0;
      stop = subscribeProjectRealtimeEvents(project,root,message => { revision=Math.max(revision+1,message.revision); push({...message,revision}); });
    }
    push({type:"ready",project:catalog?"":project,revision:0,areas:[]});
    if (!catalog) push({type:"snapshot",project,revision:1,areas:["workspace","roadmap","tests"]});
    while (!closed && !signal?.aborted) {
      if (queue.length) { yield queue.shift()!; continue; }
      await new Promise<void>(resolve => { wake=resolve; signal?.addEventListener("abort",()=>resolve(),{once:true}); });
    }
  } finally { closed=true; stop(); }
}

export const router = {
  events: { subscribe: os.input(z.object({project:z.string().optional(),catalog:z.boolean().optional()}).strict()).output(eventIterator(projectEventSchema)).handler(async function* ({input,signal}) { yield* projectEvents(input.project || "",Boolean(input.catalog),signal); }) },
  projects: { list: os.handler(async () => ({ projects: await listProjectsForMcp(), root: process.env.SUPERWORK_PROJECTS_ROOT || "/home/zlh/projects" })) },
  project: {
    archivePreview: os.input(z.object({ projectKey }).strict()).handler(async ({input}) => readArchivePreview(input.projectKey)),
    read: os.input(z.object({ name: projectKey }).strict()).handler(async ({input}) => loadQueuedSuperworkProject(input.name)),
    source: os.input(z.object({ name: projectKey, path: z.string().default("") }).strict()).handler(async ({input}) => ({path:input.path, content:await readProjectSource({projectName:input.name,path:input.path})})),
    documentComparison: os.input(z.object({ projectKey, tag: z.string().optional() }).strict()).handler(async ({input}) => {
      const currentTag = input.tag ? "" : (await readProjectRoadmap(input.projectKey)).document.launchPlans.current.tag;
      const previous = input.tag ? await readProjectDocumentSnapshotAtTag(input.projectKey,input.tag) : await readPreviousProjectDocumentSnapshot(input.projectKey,currentTag);
      return { previous };
    }),
    layoutCache: os.input(z.object({ projectKey, scope:z.string().min(1), cacheKey:z.string().min(1), snapshotKey:z.string().min(1) }).strict()).handler(async ({input}) => {
      let stored = await readFreePortLayout(input.projectKey,input.scope);
      const matchingSnapshot = stored?.cacheKey === input.cacheKey && stored.snapshot.key === input.snapshotKey ? stored.snapshot : null;
      let job = getFreePortLayoutJobStatus(input.projectKey,input.scope,input.cacheKey);
      if (!matchingSnapshot && job.status === "idle") {
        await ensureProjectFreePortLayouts(input.projectKey);
        stored = await readFreePortLayout(input.projectKey,input.scope);
        job = getFreePortLayoutJobStatus(input.projectKey,input.scope,input.cacheKey);
      }
      const availableSnapshot = stored?.cacheKey === input.cacheKey && stored.snapshot.key === input.snapshotKey ? stored.snapshot : matchingSnapshot;
      const active = job.status === "queued" || job.status === "running" || job.status === "failed" || job.status === "stopped";
      const status = availableSnapshot ? active ? { ...job, snapshotAvailable:true } : { status:"ready" as const, key:input.cacheKey, snapshotAvailable:true } : job;
      return { snapshot:availableSnapshot, status:{ ...status, ...(availableSnapshot ? { updatedAt:new Date().toISOString() } : {}) } };
    }),
  },
  testRuns: {
    ingest: os.input(z.unknown()).handler(async ({input}) => ingestTestRun(input)),
    list: os.input(z.object({projectKey, limit:z.number().int().min(1).max(100).default(30)}).strict()).handler(async ({input}) => ({runs: await listProjectTestRuns(input.projectKey,input.limit)})),
    current: os.input(z.object({projectKey}).strict()).handler(async ({input}) => readCurrentProjectTestStatus(input.projectKey)),
    read: os.input(z.object({projectKey,runId:z.string().min(1)}).strict()).handler(async ({input}) => readProjectTestRun(input.projectKey,input.runId)),
  },
  roadmap: {
    versions: os.input(z.object({ projectKey, currentTag: z.string().optional(), beforeTag: z.string().optional(), tag: z.string().optional(), refresh: z.boolean().optional() }).strict()).handler(async ({input}) => {
      if (input.beforeTag) return listEarlierGitHubLaunchVersions(input.projectKey,input.beforeTag);
      if (input.currentTag !== undefined) return listPreviousGitHubLaunchVersion(input.projectKey,input.currentTag);
      if (input.tag) return readGitHubLaunchPlan(input.projectKey,input.tag);
      return listGitHubLaunchVersions(input.projectKey,input.refresh);
    }),
    read: os
      .input(z.object({ projectKey, includeFull: z.boolean().optional() }).strict())
      .handler(async ({ input }) => {
        const { document } = await readProjectRoadmap(input.projectKey);
        if (input.includeFull) return { document };
        return {
          projectKey: input.projectKey,
          milestones: document.roadmap.milestones.map(({ id, title, status }) => ({ id, title, status })),
          current: {
            tag: document.launchPlans.current.tag,
            summary: document.launchPlans.current.summary,
            milestoneIds: document.launchPlans.current.milestoneIds,
            tasks: document.launchPlans.current.tasks.map(({ id, title, status, milestoneIds }) => ({ id, title, status, milestoneIds })),
          },
        };
      }),
  },
};
