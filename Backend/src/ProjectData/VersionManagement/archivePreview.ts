import { realpath } from "node:fs/promises";
import path from "node:path";
import { resolveProjectDirectory } from "../ProjectStorage/localWorkspaceData";
import { runGit } from "../ProjectStorage/gitRunner";

export type ArchivePreview = {
  branch: string;
  head: string;
  changes: Array<{ status: string; path: string; previousPath?: string }>;
};

export async function readArchivePreview(projectKey: string): Promise<ArchivePreview> {
  const projectDir = await realpath(await resolveProjectDirectory(projectKey));
  const git = async (args: string[]) => runGit(projectDir, args);
  let topLevel: string;
  try {
    topLevel = await git(["rev-parse", "--show-toplevel"]).then(result => result.stdout.trim());
  } catch {
    throw new Error("项目目录不是可用的 Git 仓库");
  }
  if (!topLevel || await realpath(topLevel) !== projectDir) {
    throw new Error("项目目录必须是 Git 仓库根目录；不会读取父级仓库");
  }
  const [{ stdout: branch }, head, { stdout: rawStatus }] = await Promise.all([
    git(["branch", "--show-current"]),
    git(["rev-parse", "--verify", "HEAD"]).then(result => result.stdout.trim(), () => ""),
    git(["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--find-renames"]),
  ]);
  const records = rawStatus.split("\0");
  const changes: ArchivePreview["changes"] = [];
  for (let index = 0; index < records.length && records[index]; index++) {
    const record = records[index];
    if (record.length < 4 || record[2] !== " ") throw new Error("无法解析 Git 工作区状态");
    const status = record.slice(0, 2);
    const filePath = record.slice(3);
    if (status.includes("R") || status.includes("C")) {
      const previousPath = records[++index];
      if (!previousPath) throw new Error("Git 重命名状态缺少原路径");
      changes.push({ status, path: filePath, previousPath });
    } else changes.push({ status, path: filePath });
  }
  return { branch: branch.trim(), head, changes };
}
