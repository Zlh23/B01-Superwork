import { BatchError, PathError, commit, resolveInside, stage, type Staged } from "@a02/filekit";
import { createHash } from "node:crypto";
import {
  mkdir as fsMkdir,
  readFile as fsReadFile,
  realpath as fsRealpath,
  rename as fsRename,
  unlink as fsUnlink,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import path from "node:path";
import { DocumentCommitError, DocumentPathError, DocumentValidationError } from "./documentWriteErrors";

/** Injectable filesystem hooks for deterministic commit/rollback verification. */
export type DocumentFsHooks = {
  writeFile?: typeof fsWriteFile;
  rename?: typeof fsRename;
  readFile?: typeof fsReadFile;
  unlink?: typeof fsUnlink;
  mkdir?: typeof fsMkdir;
  realpath?: typeof fsRealpath;
};

let fsHooks: DocumentFsHooks = {};

export function setDocumentFsHooks(hooks: DocumentFsHooks | null): void {
  fsHooks = hooks ?? {};
}

const writeFile = ((...args: Parameters<typeof fsWriteFile>) =>
  (fsHooks.writeFile ?? fsWriteFile)(...args)) as typeof fsWriteFile;
const rename: typeof fsRename = async (...args) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await (fsHooks.rename ?? fsRename)(...args);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code !== "EPERM" || attempt >= 4) throw error;
      await new Promise(resolve => setTimeout(resolve, 25 * 2 ** attempt));
    }
  }
};
const readFile = ((...args: Parameters<typeof fsReadFile>) =>
  (fsHooks.readFile ?? fsReadFile)(...args)) as typeof fsReadFile;
const unlink = ((...args: Parameters<typeof fsUnlink>) =>
  (fsHooks.unlink ?? fsUnlink)(...args)) as typeof fsUnlink;
const mkdir = ((...args: Parameters<typeof fsMkdir>) =>
  (fsHooks.mkdir ?? fsMkdir)(...args)) as typeof fsMkdir;
const realpath = ((...args: Parameters<typeof fsRealpath>) =>
  (fsHooks.realpath ?? fsRealpath)(...args)) as typeof fsRealpath;

const io = { readFile, writeFile, mkdir, unlink, rename, realpath };

export type StagedDocumentWrite = Staged & {
  relativePath: string;
  content: unknown;
  remove?: boolean;
};

export function documentContentRevision(value: unknown): string {
  const normalized = JSON.stringify(value);
  return createHash("sha256").update(normalized).digest("hex");
}

export function documentRelativePath(kind: "project" | "environment" | "domain" | "test", id: string): string {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("\0") || id.includes("..")) {
    throw new DocumentPathError(`非法文档 ID: ${id}`);
  }
  if (kind === "project") {
    if (id !== "project") throw new DocumentPathError("项目文档 ID 必须为 project");
    return "project.json";
  }
  if (kind === "test") {
    if (id !== "test") throw new DocumentPathError("Test 文档 ID 必须为 test");
    return "test.json";
  }
  if (kind === "environment") return `environments/${id}.json`;
  return `domains/${id}.json`;
}

async function resolveSuperworkFile(projectDir: string, relativePath: string): Promise<string> {
  const dataDir = await realpath(path.join(projectDir, ".Superwork"));
  const candidate = path.resolve(dataDir, relativePath);
  if (candidate !== dataDir && !candidate.startsWith(`${dataDir}${path.sep}`)) {
    throw new DocumentPathError(`路径越出 .Superwork: ${relativePath}`);
  }
  const resolved = await realpath(candidate);
  if (resolved !== dataDir && !resolved.startsWith(`${dataDir}${path.sep}`)) {
    throw new DocumentPathError(`路径越出 .Superwork: ${relativePath}`);
  }
  return resolved;
}

export async function readRawDocument(projectDir: string, relativePath: string): Promise<unknown> {
  const resolved = await resolveSuperworkFile(projectDir, relativePath);
  const raw = await readFile(resolved, "utf8");
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new DocumentValidationError(`JSON 无效 ${relativePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function readRawDocumentIfExists(projectDir: string, relativePath: string): Promise<unknown | undefined> {
  try {
    return await readRawDocument(projectDir, relativePath);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function prepare(projectDir: string, relativePath: string, content: unknown, remove: boolean): Promise<StagedDocumentWrite> {
  try {
    const target = await resolveInside(path.join(projectDir, ".Superwork"), relativePath, io);
    const data = remove ? null : JSON.stringify(content, null, 2) + "\n";
    return { ...await stage(target, data, io), relativePath, content, remove };
  } catch (error) {
    if (error instanceof PathError) throw new DocumentPathError(`路径越出 .Superwork: ${relativePath}`);
    throw error;
  }
}

export function prepareStagedDocumentWrite(projectDir: string, relativePath: string, content: unknown) {
  return prepare(projectDir, relativePath, content, false);
}

export function prepareStagedDocumentDelete(projectDir: string, relativePath: string) {
  return prepare(projectDir, relativePath, null, true);
}

export async function cleanupStagedDocumentWrite(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch {
    // Best-effort cleanup after a failed transaction.
  }
}

/** Commit staged document changes as one transaction, restoring prior bytes after a failed rename. */
export async function commitStagedDocumentWrites(staged: StagedDocumentWrite[]): Promise<void> {
  try {
    await commit(staged, io);
  } catch (error) {
    if (!(error instanceof BatchError)) throw error;
    const detail = error.cause instanceof Error ? error.cause.message : String(error.cause);
    const failures = error.failures.map(f => {
      const item = staged.find(s => s.target === f.path || s.temp === f.path);
      return `${item?.relativePath ?? f.path}: ${String(f.error)}`;
    });
    const note = failures.length ? `；回滚亦不完整：${failures.join("; ")}` : "；已回滚到提交前内容";
    throw new DocumentCommitError(`批量文档提交失败（${detail}）${note}`, error.cause);
  }
}
