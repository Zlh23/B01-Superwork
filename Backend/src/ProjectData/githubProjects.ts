import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { runGit } from "./gitRunner";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const API = "https://api.github.com";

type Project = {
  id: string;
  name: string;
  repository: { owner: string; name: string };
  commitSha: string;
};

type Page = {
  errors?: unknown[];
  data: { viewer: { repositories: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: Array<{ name: string; owner: { login: string }; defaultBranchRef: { target: { oid: string } } | null;
      object: { text?: string | null } | null }>;
  } } };
};

const query = `query($cursor: String) {
  viewer {
    repositories(first: 50, after: $cursor, ownerAffiliations: [OWNER], orderBy: {field: NAME, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        name
        owner { login }
        defaultBranchRef { target { oid } }
        object(expression: "HEAD:.Superwork/project.json") { ... on Blob { text } }
      }
    }
  }
}`;

async function githubToken() {
  const auth = process.env.SUPERWORK_GITHUB_TOKEN?.trim() ||
    (await execFileAsync("gh", ["auth", "token", "--hostname", "github.com"], { timeout: 5000 })).stdout.trim();
  if (!auth) throw new Error("需要 GitHub 登录");
  return auth;
}

async function request<T>(auth: string, route: string, body?: string): Promise<T> {
  const response = await fetch(API + route, {
    method: body ? "POST" : "GET", body, signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + auth, Accept: "application/vnd.github+json",
      ...(body ? { "Content-Type": "application/json" } : {}) },
  });
  if (!response.ok) throw new Error("GitHub 项目读取失败 HTTP " + response.status);
  return await response.json() as T;
}

async function scan(): Promise<Project[]> {
  const auth = await githubToken();
  const projects = new Map<string, Project>();
  let cursor: string | null = null;
  do {
    const page: Page = await request<Page>(auth, "/graphql", JSON.stringify({ query, variables: { cursor } }));
    if (page.errors?.length) throw new Error("GitHub 项目目录查询不完整");
    const { nodes, pageInfo } = page.data.viewer.repositories;
    for (const item of nodes) {
      if (!item.object?.text || !item.defaultBranchRef) continue;
      let manifest;
      try { manifest = JSON.parse(item.object.text); } catch { continue; }
      if (typeof manifest?.name !== "string" || !manifest.name.trim()) continue;
      const owner = item.owner.login;
      projects.set(item.name.toLowerCase(), { id: item.name, name: manifest.name.trim(),
        repository: { owner, name: item.name }, commitSha: item.defaultBranchRef.target.oid });
    }
    if (!pageInfo.hasNextPage) break;
    if (!pageInfo.endCursor || pageInfo.endCursor === cursor) throw new Error("GitHub 分页游标无效");
    cursor = pageInfo.endCursor;
  } while (cursor);
  return [...projects.values()];
}

const listeners = new Set<() => void>();
let cache: Project[] = [];
let expires = 0;
let pending: Promise<Project[]> | undefined;

export async function discoverGitHubProjects(refresh = false): Promise<Project[]> {
  if (!refresh && Date.now() < expires) return cache;
  if (!pending) pending = scan().then(projects => {
    const changed = JSON.stringify(projects) !== JSON.stringify(cache);
    cache = projects;
    expires = Date.now() + 300_000;
    if (changed) listeners.forEach(notify => notify());
    return cache;
  }).catch(() => {
    expires = Date.now() + 30_000;
    console.warn("[catalog] GitHub 目录暂不可用，保留上次结果，稍后重试");
    return cache;
  }).finally(() => { pending = undefined; });
  return pending;
}

export function watchGitHubProjects(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export async function localGitHubOrigin(directory: string) {
  try {
    const { stdout } = await runGit(directory, ["rev-parse", "--show-toplevel"]);
    if (path.resolve(stdout.trim()) !== directory) return;
    const url = (await runGit(directory, ["remote", "get-url", "origin"])).stdout.trim();
    const match = url.match(/^(?:(?:https?|ssh|git):\/\/(?:[^/]*@)?github\.com(?::\d+)?\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/iu);
    if (match) return { owner: match[1], name: match[2] };
  } catch { /* A local project may have no GitHub remote. */ }
}

export function projectFolders(name: string) {
  return /^[A-Za-z]/u.test(name) ? [name[0].toUpperCase()] : [];
}

function cacheRoot(): string {
  return path.resolve(process.env.XDG_CACHE_HOME || path.join(homedir(), ".cache"), "superwork", "remote-documents");
}

export async function materializeGitHubDocuments(projectKey: string) {
  const projects = await discoverGitHubProjects();
  const reference = projects.find(item => item.id === projectKey || item.repository.owner + "/" + item.id === projectKey);
  if (!reference) throw new Error("未发现 GitHub Superwork 项目");
  const { owner, name: repo } = reference.repository;
  const { commitSha } = reference;
  const auth = await githubToken();
  const tree = await request<{ truncated?: boolean; tree?: Array<{ path: string; type: string; sha: string }> }>(
    auth, "/repos/" + owner + "/" + repo + "/git/trees/" + commitSha + "?recursive=1",
  );
  if (tree.truncated) throw new Error("远端项目 Git 文件树超过 GitHub API 限制，未加载不完整文档");
  const prefix = ".Superwork/";
  const files = (tree.tree || []).filter(item => item.type === "blob" && item.path.startsWith(prefix));
  if (!files.some(item => item.path === prefix + "project.json")) throw new Error("远端分支没有 " + prefix + "project.json");

  const root = cacheRoot();
  const directory = path.resolve(root, reference.repository.owner, reference.repository.name, commitSha);
  if (directory !== root && !directory.startsWith(root + path.sep)) throw new Error("远程文档缓存路径无效");
  const missing: Array<{ file: typeof files[number]; relative: string }> = [];
  for (const file of files) {
    const relative = file.path.slice(prefix.length);
    if (!relative || relative.split("/").some(part => !part || part === "." || part === ".." || part.includes("\\") || part.includes("\0"))) {
      throw new Error("远端 Superwork 文件路径无效");
    }
    try { await readFile(path.join(directory, ".Superwork", relative)); }
    catch { missing.push({ file, relative }); }
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700).catch(() => undefined);
  let next = 0;
  const materializeWorker = async () => {
    while (true) {
      const index = next++;
      if (index >= missing.length) return;
      const { file, relative } = missing[index];
      const blob = await request<{ encoding?: string; content?: string }>(auth, "/repos/" + owner + "/" + repo + "/git/blobs/" + file.sha);
      if (blob.encoding !== "base64" || typeof blob.content !== "string") throw new Error("无法读取远端 Superwork 文件");
      const target = path.join(directory, ".Superwork", relative);
      const metadataRoot = path.join(directory, ".Superwork");
      if (!target.startsWith(metadataRoot + path.sep)) throw new Error("远程 Superwork 文件路径越界");
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, Buffer.from(blob.content.replace(/\s/gu, ""), "base64"), { mode: 0o600 });
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, missing.length) }, () => materializeWorker()));
  return { directory, reference, commitSha };
}
