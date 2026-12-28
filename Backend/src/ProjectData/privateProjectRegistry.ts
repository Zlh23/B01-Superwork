import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const API = "https://api.github.com";
const DEFAULT_REPOSITORY = "Zlh23/superwork-data";

export type PrivateProjectReference = {
  id: string;
  name: string;
  folders: string[];
  repository: { owner: string; name: string };
  branch: string;
  superworkPath: ".Superwork";
};
export type PrivateProjectRegistry = { schemaVersion: 1; projects: PrivateProjectReference[] };
export type PrivateProjectRegistrySnapshot = {
  repository: string;
  branch: "main";
  registry: PrivateProjectRegistry;
  blobSha: string;
  commitSha: string;
};

let tokenPromise: Promise<string> | undefined;
let cached: { expiresAt: number; snapshot: PrivateProjectRegistrySnapshot } | undefined;

function slug(): string {
  const value = process.env.SUPERWORK_DATA_REPOSITORY || DEFAULT_REPOSITORY;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(value)) throw new Error("SUPERWORK_DATA_REPOSITORY 必须是 owner/repository");
  return value;
}

async function token(): Promise<string> {
  if (process.env.SUPERWORK_GITHUB_TOKEN?.trim()) return process.env.SUPERWORK_GITHUB_TOKEN.trim();
  if (!tokenPromise) tokenPromise = execFileAsync("gh", ["auth", "token", "--hostname", "github.com"], { maxBuffer: 16 * 1024 })
    .then(result => result.stdout.trim()).catch(() => "");
  const value = await tokenPromise;
  if (!value) throw new Error("私有登记不可用：配置 SUPERWORK_GITHUB_TOKEN 或登录本机 GitHub CLI");
  return value;
}

async function request<T>(route: string, init: RequestInit = {}): Promise<T> {
  const auth = await token();
  const response = await fetch(API + route, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + auth,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) {
    let detail = "";
    try { detail = String((await response.json() as { message?: unknown }).message || ""); } catch { /* omit body */ }
    if (response.status === 404) throw new Error("GitHub 私有登记仓库或文件不存在");
    if (response.status === 401 || response.status === 403) throw new Error("GitHub 私有登记认证失败或访问权限不足");
    if (response.status === 409 || response.status === 422) throw new Error("GitHub 私有登记发生并发冲突或校验失败");
    if (response.status === 429) throw new Error("GitHub API 请求过于频繁，请稍后重试");
    throw new Error("GitHub 私有登记请求失败：HTTP " + response.status + (detail ? " · " + detail : ""));
  }
  return await response.json() as T;
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validId(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u.test(value) || value.split("/").some(part => !part || part === "..")) {
    throw new Error(label + " 必须是安全的项目 ID");
  }
  return value;
}

export function parsePrivateProjectRegistry(value: unknown): PrivateProjectRegistry {
  if (!record(value) || value.schemaVersion !== 1 || !Array.isArray(value.projects)) {
    throw new Error("registry.json 必须使用 schemaVersion 1 和 projects 数组");
  }
  const ids = new Set<string>();
  const repositories = new Set<string>();
  const projects = value.projects.map((raw, index): PrivateProjectReference => {
    if (!record(raw) || !record(raw.repository)) throw new Error("projects[" + index + "] 格式无效");
    const id = validId(raw.id, "projects[" + index + "].id");
    if (ids.has(id)) throw new Error("项目 ID 重复：" + id);
    ids.add(id);
    if (typeof raw.name !== "string" || !raw.name.trim() || raw.name.length > 200) throw new Error("项目 " + id + " 的 name 无效");
    const owner = raw.repository.owner;
    const name = raw.repository.name;
    if (typeof owner !== "string" || !/^[A-Za-z0-9_.-]+$/u.test(owner) || typeof name !== "string" || !/^[A-Za-z0-9_.-]+$/u.test(name)) {
      throw new Error("项目 " + id + " 的 repository 必须包含有效 owner 和 name");
    }
    const repoKey = owner.toLowerCase() + "/" + name.toLowerCase();
    if (repositories.has(repoKey)) throw new Error("仓库重复登记：" + repoKey);
    repositories.add(repoKey);
    if (typeof raw.branch !== "string" || !/^[A-Za-z0-9._/-]+$/u.test(raw.branch) || raw.branch.split("/").some(part => !part || part === "..")) {
      throw new Error("项目 " + id + " 的 branch 无效");
    }
    if (raw.superworkPath !== ".Superwork") throw new Error("项目 " + id + " 的 superworkPath 必须是 .Superwork");
    if (!Array.isArray(raw.folders) || raw.folders.length > 2 || raw.folders.some(folder =>
      typeof folder !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/u.test(folder) || folder === "." || folder === "..")) {
      throw new Error("项目 " + id + " 的 folders 必须是最多两层的安全目录名");
    }
    return {
      id, name: raw.name.trim(), folders: raw.folders as string[],
      repository: { owner, name }, branch: raw.branch, superworkPath: ".Superwork",
    };
  });
  return { schemaVersion: 1, projects };
}

async function readRegistryUncached(): Promise<PrivateProjectRegistrySnapshot> {
  const repository = slug();
  const file = await request<{ sha: string; content: string; encoding: string }>("/repos/" + repository + "/contents/registry.json?ref=main");
  if (!file.sha || file.encoding !== "base64") throw new Error("registry.json 的 GitHub 响应格式无效");
  let decoded: unknown;
  try { decoded = JSON.parse(Buffer.from(file.content.replace(/\s/gu, ""), "base64").toString("utf8")); }
  catch { throw new Error("registry.json 不是有效 JSON"); }
  const commit = await request<{ sha: string }>("/repos/" + repository + "/commits/main");
  if (!commit.sha) throw new Error("无法确定 superwork-data main 提交");
  return { repository, branch: "main", registry: parsePrivateProjectRegistry(decoded), blobSha: file.sha, commitSha: commit.sha };
}

export async function readPrivateProjectRegistry(refresh = false): Promise<PrivateProjectRegistrySnapshot> {
  if (!refresh && cached && cached.expiresAt > Date.now()) return cached.snapshot;
  const snapshot = await readRegistryUncached();
  cached = { expiresAt: Date.now() + 5_000, snapshot };
  return snapshot;
}

export async function writePrivateProjectRegistry(input: {
  expectedBlobSha: string;
  registry: unknown;
  message: string;
}): Promise<{ repository: string; branch: "main"; blobSha: string; commitSha: string; registry: PrivateProjectRegistry }> {
  if (typeof input.message !== "string" || !input.message.trim() || input.message.length > 200) throw new Error("登记提交说明必须是 1 到 200 个字符");
  const current = await readRegistryUncached();
  if (input.expectedBlobSha !== current.blobSha) throw new Error("superwork-data 已被其他操作更新；请重新读取后再提交");
  const registry = parsePrivateProjectRegistry(input.registry);
  const repository = slug();
  const result = await request<{ content?: { sha?: string }; commit?: { sha?: string } }>("/repos/" + repository + "/contents/registry.json", {
    method: "PUT",
    body: JSON.stringify({
      message: input.message.trim(),
      content: Buffer.from(JSON.stringify(registry, null, 2) + "\n", "utf8").toString("base64"),
      sha: current.blobSha,
      branch: "main",
    }),
  });
  if (!result.content?.sha || !result.commit?.sha) throw new Error("GitHub 没有返回登记提交证据");
  cached = undefined;
  return { repository, branch: "main", registry, blobSha: result.content.sha, commitSha: result.commit.sha };
}

function cacheRoot(): string {
  return path.resolve(process.env.XDG_CACHE_HOME || path.join(homedir(), ".cache"), "superwork", "remote-documents");
}

export async function materializeRegisteredSuperworkDocuments(projectKey: string): Promise<{
  directory: string;
  reference: PrivateProjectReference;
  commitSha: string;
}> {
  const snapshot = await readPrivateProjectRegistry();
  const reference = snapshot.registry.projects.find(project => project.id === projectKey);
  if (!reference) throw new Error("私有 superwork-data 未登记项目 " + projectKey);
  const owner = encodeURIComponent(reference.repository.owner);
  const repo = encodeURIComponent(reference.repository.name);
  const branch = reference.branch.split("/").map(encodeURIComponent).join("/");
  const ref = await request<{ object?: { sha?: string } }>("/repos/" + owner + "/" + repo + "/git/ref/heads/" + branch);
  const commitSha = ref.object?.sha;
  if (!commitSha) throw new Error("无法读取登记项目的远端分支");
  const tree = await request<{ truncated?: boolean; tree?: Array<{ path: string; type: string; sha: string }> }>(
    "/repos/" + owner + "/" + repo + "/git/trees/" + commitSha + "?recursive=1",
  );
  if (tree.truncated) throw new Error("远端项目 Git 文件树超过 GitHub API 限制，未加载不完整文档");
  const prefix = reference.superworkPath + "/";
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
      const blob = await request<{ encoding?: string; content?: string }>("/repos/" + owner + "/" + repo + "/git/blobs/" + file.sha);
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
