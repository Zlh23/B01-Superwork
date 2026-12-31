"use client";

import { orpc } from "../../orpc/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LocalProjectOption, SuperworkProjectData } from "../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";
import type { ProjectDataArea } from "../../../../Backend/src/ProjectData/ProjectStorage/projectEventHub";

function validateProjectResponse(data: unknown): data is SuperworkProjectData {
  return Boolean(data && typeof data === "object" && "project" in data && "environments" in data
    && typeof (data as SuperworkProjectData).project?.id === "string"
    && typeof (data as SuperworkProjectData).project?.name === "string"
    && typeof (data as SuperworkProjectData).project?.purposeMarkdown === "string"
    && typeof (data as SuperworkProjectData).project?.startupInstructionsMarkdown === "string"
    && Array.isArray((data as SuperworkProjectData).environments));
}

function validateProjectList(data: unknown): data is { projects: LocalProjectOption[]; error?: string } {
  return Boolean(data && typeof data === "object" && "projects" in data
    && Array.isArray((data as { projects: unknown }).projects)
    && (data as { projects: unknown[] }).projects.every(item => Boolean(item && typeof item === "object"
      && typeof (item as LocalProjectOption).id === "string" && typeof (item as LocalProjectOption).name === "string")));
}

function isLocalDataUnavailableError(error: string) {
  return /本地项目数据|fetch failed|failed to fetch|ECONNREFUSED|ECONNRESET/i.test(error);
}

function waitForEventStreamRetry(signal: AbortSignal, attempt: number) {
  const delay = Math.min(8_000, 500 * 2 ** Math.min(attempt, 4));
  return new Promise<void>(resolve => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = window.setTimeout(finish, delay);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export function useProjectWorkspace(initialProjects: LocalProjectOption[], initialListError = "") {
  const [projects, setProjects] = useState(initialProjects);
  const [projectListError, setProjectListError] = useState(initialListError);
  const [catalogRetryAttempt, setCatalogRetryAttempt] = useState(0);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  const [project, setProject] = useState<SuperworkProjectData | null>(null);
  const [error, setError] = useState("");
  const [liveRevision, setLiveRevision] = useState(0);
  const [roadmapRevision, setRoadmapRevision] = useState(0);
  const [testRunsRevision, setTestRunsRevision] = useState(0);
  const [projectStreamStatus, setProjectStreamStatus] = useState<"connecting" | "connected" | "reconnecting" | "inactive">("inactive");
  const [catalogStreamStatus, setCatalogStreamStatus] = useState<"connecting" | "connected" | "reconnecting">("connecting");
  const [projectRetryAttempt, setProjectRetryAttempt] = useState(0);
  const generation = useRef(0);
  const initialCatalogRequestStarted = useRef(false);
  const projectRefreshTimer = useRef<number | null>(null);
  const catalogRefreshTimer = useRef<number | null>(null);
  const catalogGeneration = useRef(0);
  const selectedRef = useRef("");
  const initialized = useRef(false);
  const projectListKey = projects.map(item => item.id).join("\0");
  const stableProjects = useMemo(() => projectListKey ? projectListKey.split("\0") : [], [projectListKey]);

  const loadProject = useCallback(async (name: string) => {
    const data: unknown = await orpc.project.read({ name });
    if (!validateProjectResponse(data)) throw new Error("Superwork 项目数据格式无效");
    return data;
  }, []);

  const requestProjectSnapshot = useCallback(async (name: string) => {
    const request = ++generation.current;
    const url = new URL(window.location.href);
    const previousProject = url.searchParams.get("project");
    selectedRef.current = name;
    setSelected(name);
    setLoading(Boolean(name));
    setError("");
    setProject(null);
    if (name) url.searchParams.set("project", name); else url.searchParams.delete("project");
    if (previousProject !== name) url.searchParams.delete("focus");
    url.searchParams.delete("view");
    window.history.replaceState(null, "", url.pathname + url.search);
    if (!name) { setLoading(false); return; }
    try {
      const data = await loadProject(name);
      if (request !== generation.current) return;
      setProject(data);
      setProjectRetryAttempt(0);
    } catch (caught) {
      if (request === generation.current) {
        const message = caught instanceof Error ? caught.message : "读取失败";
        setError(message);
        if (isLocalDataUnavailableError(message)) setProjectRetryAttempt(attempt => attempt + 1);
      }
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [loadProject]);

  const refreshProjectSnapshot = useCallback(async (name = selectedRef.current) => {
    if (!name || name !== selectedRef.current) return;
    const request = ++generation.current;
    try {
      const data = await loadProject(name);
      if (request !== generation.current || name !== selectedRef.current) return;
      setProject(data);
      setError("");
      setLoading(false);
      setProjectRetryAttempt(0);
    } catch (caught) {
      if (request === generation.current && name === selectedRef.current) {
        const message = caught instanceof Error ? caught.message : "读取失败";
        setError(message);
        if (isLocalDataUnavailableError(message)) setProjectRetryAttempt(attempt => attempt + 1);
        setLoading(false);
      }
    }
  }, [loadProject]);

  const readProjectList = useCallback(async () => {
    const data: unknown = await orpc.projects.list();
    if (!validateProjectList(data)) throw new Error("项目目录响应格式无效");
    return data.projects;
  }, []);

  const refreshProjectCatalog = useCallback(async () => {
    const request = ++catalogGeneration.current;
    try {
      const nextProjects = await readProjectList();
      if (request !== catalogGeneration.current) return;
      setProjects(nextProjects);
      setProjectListError("");
      setCatalogRetryAttempt(0);
      if (selectedRef.current && !nextProjects.some(item => item.id === selectedRef.current)) await requestProjectSnapshot("");
    } catch (caught) {
      if (request !== catalogGeneration.current) return;
      setProjectListError(caught instanceof Error ? caught.message : "项目目录读取失败");
      setCatalogRetryAttempt(attempt => attempt + 1);
    }
  }, [readProjectList, requestProjectSnapshot]);

  useEffect(() => {
    if (projects.length > 0 || projectListError || initialCatalogRequestStarted.current) return;
    initialCatalogRequestStarted.current = true;
    void refreshProjectCatalog();
  }, [projects.length, projectListError, refreshProjectCatalog]);

  useEffect(() => {
    if (initialized.current) return;
    const requested = new URLSearchParams(window.location.search).get("project");
    if (requested && stableProjects.includes(requested)) {
      initialized.current = true;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Initialization turns the external URL project into the active fetched snapshot.
      void requestProjectSnapshot(requested);
    } else if (stableProjects[0]) {
      initialized.current = true;
      void requestProjectSnapshot(stableProjects[0]);
    }
  }, [stableProjects, requestProjectSnapshot]);

  useEffect(() => {
    if (!projectListError) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(catalogRetryAttempt, 5));
    const timer = window.setTimeout(() => void refreshProjectCatalog(), delay);
    return () => window.clearTimeout(timer);
  }, [catalogRetryAttempt, projectListError, refreshProjectCatalog]);

  useEffect(() => {
    if (!selected || !isLocalDataUnavailableError(error)) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(projectRetryAttempt, 5));
    const timer = window.setTimeout(() => void refreshProjectSnapshot(selected), delay);
    return () => window.clearTimeout(timer);
  }, [error, projectRetryAttempt, refreshProjectSnapshot, selected]);

  useEffect(() => {
    const controller = new AbortController();
    let closed = false;
    let hasConnected = false;
    let retryAttempt = 0;
    const refreshCatalogSoon = () => {
      if (catalogRefreshTimer.current !== null) window.clearTimeout(catalogRefreshTimer.current);
      catalogRefreshTimer.current = window.setTimeout(() => {
        catalogRefreshTimer.current = null;
        if (!closed) void refreshProjectCatalog();
      }, 100);
    };
    void (async () => {
      while (!closed && !controller.signal.aborted) {
        try {
          setCatalogStreamStatus(hasConnected ? "reconnecting" : "connecting");
          const events = await orpc.events.subscribe({ catalog: true }, { signal: controller.signal });
          for await (const event of events) {
            if (closed) break;
            if (event.type === "snapshot") {
              setCatalogStreamStatus("connected");
              if (hasConnected) refreshCatalogSoon();
              hasConnected = true;
              retryAttempt = 0;
            } else if (event.type === "change" && event.areas.includes("catalog")) refreshCatalogSoon();
          }
        } catch {
          if (closed || controller.signal.aborted) break;
        }
        if (!closed && !controller.signal.aborted) {
          setCatalogStreamStatus("reconnecting");
          await waitForEventStreamRetry(controller.signal, retryAttempt++);
        }
      }
    })();
    return () => {
      closed = true;
      controller.abort();
      if (catalogRefreshTimer.current !== null) window.clearTimeout(catalogRefreshTimer.current);
      catalogRefreshTimer.current = null;
    };
  }, [refreshProjectCatalog]);

  useEffect(() => {
    const name = selected;
    if (!name) return;
    const controller = new AbortController();
    let closed = false;
    let hasConnected = false;
    let retryAttempt = 0;
    let pendingAreas = new Set<ProjectDataArea>();
    const scheduleRefresh = (areas: ProjectDataArea[]) => {
      for (const area of areas) pendingAreas.add(area);
      if (projectRefreshTimer.current !== null) window.clearTimeout(projectRefreshTimer.current);
      projectRefreshTimer.current = window.setTimeout(() => {
        projectRefreshTimer.current = null;
        if (closed || selectedRef.current !== name) return;
        const changedAreas = pendingAreas;
        pendingAreas = new Set();
        if (changedAreas.has("workspace")) {
          setLiveRevision(current => current + 1);
          void refreshProjectSnapshot(name);
        }
        if (changedAreas.has("roadmap")) setRoadmapRevision(current => current + 1);
        if (changedAreas.has("tests")) setTestRunsRevision(current => current + 1);
        if (changedAreas.has("catalog")) void refreshProjectCatalog();
      }, 120);
    };
    void (async () => {
      while (!closed && !controller.signal.aborted) {
        try {
          setProjectStreamStatus(hasConnected ? "reconnecting" : "connecting");
          const events = await orpc.events.subscribe({ project: name }, { signal: controller.signal });
          for await (const event of events) {
            if (closed) break;
            if (event.project !== name || event.type === "ready") continue;
            if (event.type === "snapshot") {
              setProjectStreamStatus("connected");
              if (hasConnected) scheduleRefresh(["workspace", "roadmap", "tests", "catalog"]);
              hasConnected = true;
              retryAttempt = 0;
            } else if (event.type === "change") {
              scheduleRefresh(event.areas);
            }
          }
        } catch {
          if (closed || controller.signal.aborted) break;
        }
        if (!closed && !controller.signal.aborted) {
          setProjectStreamStatus("reconnecting");
          await waitForEventStreamRetry(controller.signal, retryAttempt++);
        }
      }
    })();
    return () => {
      closed = true;
      controller.abort();
      if (projectRefreshTimer.current !== null) {
        window.clearTimeout(projectRefreshTimer.current);
        projectRefreshTimer.current = null;
      }
    };
  }, [selected, refreshProjectCatalog, refreshProjectSnapshot]);

  useEffect(() => () => {
    generation.current += 1;
    selectedRef.current = "";
    // React Strict Mode replays effect setup/cleanup in development. Treat that
    // cleanup like a fresh mount so the replayed initializer can issue a request
    // that is not rejected as stale by the generation increment above.
    initialized.current = false;
    if (projectRefreshTimer.current !== null) window.clearTimeout(projectRefreshTimer.current);
  }, []);

  const retryable = isLocalDataUnavailableError(error);
  return {
    projects, projectListError, selected, loading, project, error, liveRevision, roadmapRevision, testRunsRevision, retryable,
    liveStatus: projectStreamStatus === "reconnecting" || catalogStreamStatus === "reconnecting" ? "reconnecting" : selected ? projectStreamStatus : catalogStreamStatus,
    requestProjectSnapshot,
  };
}
