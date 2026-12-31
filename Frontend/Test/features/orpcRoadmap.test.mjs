import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, rename, writeFile, unlink } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { RPCHandler } from "../../../Backend/node_modules/@orpc/server/dist/adapters/fetch/index.js";
import { router } from "../../../Backend/src/orpcRouter.ts";
import { registerProjectRoadmapMcpTools } from "../../../Backend/src/ApplicationComposition/McpComposition/roadmapMcp.ts";
import { readArchivePreview } from "../../../Backend/src/ProjectData/VersionManagement/archivePreview.ts";

const execFileAsync = promisify(execFile);

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "orpc-roadmap-"));
  const previous = process.env.SUPERWORK_PROJECTS_ROOT;
  process.env.SUPERWORK_PROJECTS_ROOT = root;
  const dir = path.join(root, "fixture", ".Superwork");
  await mkdir(path.join(dir, "environments"), { recursive: true });
  await writeFile(path.join(dir, "project.json"), JSON.stringify({schemaVersion:8,id:"fixture",name:"Fixture",purposeMarkdown:"Fixture",startupInstructionsMarkdown:"Fixture",environmentIds:["core"],projectGraph:{environments:[{id:"core",name:"Core"}],externalEnvironments:[],domains:[],interfaces:[],callbackRelations:[]}}));
  await writeFile(path.join(dir,"environments/core.json"), JSON.stringify({id:"core",name:"Core",file:"environments/core.json",introduction:"Fixture",deploymentConfigs:[],domainIds:[]}));
  const document={schemaVersion:6,roadmap:{milestones:[{id:"example",title:"Example",details:"",status:"current"}]},launchPlans:{current:{tag:"alpha-1.0",summary:"Summary",overview:"Overview",milestoneIds:["example"],tasks:[]}}};
  await writeFile(path.join(dir,"roadmap.json"),JSON.stringify(document));
  t.after(async()=>{if(previous===undefined)delete process.env.SUPERWORK_PROJECTS_ROOT;else process.env.SUPERWORK_PROJECTS_ROOT=previous;await rm(root,{recursive:true,force:true});});
  return document;
}

test("oRPC and MCP Roadmap contracts return matching summary and full documents", async t => {
  const document=await fixture(t); const tools=new Map();
  registerProjectRoadmapMcpTools({registerTool(name,_definition,handler){tools.set(name,handler);}});
  const handler=new RPCHandler(router);
  async function rpc(input){const r=await handler.handle(new Request("http://localhost/rpc/roadmap/read",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({json:input})}),{prefix:"/rpc"});return r.response;}
  const mcpSummary=JSON.parse((await tools.get("read_roadmap")({projectKey:"fixture"})).content[0].text);
  const read = async args => {
    const result = await tools.get("read_roadmap")({ projectKey: "fixture", ...args });
    assert.equal(result.isError, false);
    return JSON.parse(result.content[0].text);
  };
  assert.deepEqual(await read({ includeFull: true }), document);
  assert.deepEqual(await read({ milestoneId: "example" }), document.roadmap.milestones[0]);
  assert.ok((await tools.get("read_roadmap")({ projectKey: "fixture", milestoneId: "absent" })).isError);
  assert.deepEqual(mcpSummary.current.tasks, []);
  const httpSummary=await (await rpc({projectKey:"fixture"})).json();
  assert.deepEqual(httpSummary.json,mcpSummary);
  assert.deepEqual(mcpSummary.milestones,[{id:"example",title:"Example",status:"current"}]);
  const full=await (await rpc({projectKey:"fixture",includeFull:true})).json();
  assert.deepEqual(full.json.document,document);
  const invalid=await rpc({projectKey:""});assert.equal(invalid.status,400);
});

test("archivePreview reports only the project Git worktree, including rename and Unicode paths", async t => {
  await fixture(t);
  const projectDir = path.join(process.env.SUPERWORK_PROJECTS_ROOT, "fixture");
  const git = async (...args) => execFileAsync("git", ["-C", projectDir, ...args]);
  await git("init", "-q");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await writeFile(path.join(projectDir, "rename-source.txt"), "rename contents\n");
  await writeFile(path.join(projectDir, "delete-me.txt"), "delete contents\n");
  await git("add", "-A");
  await git("commit", "-qm", "fixture");
  const head = (await git("rev-parse", "HEAD")).stdout.trim();
  await rename(path.join(projectDir, "rename-source.txt"), path.join(projectDir, "rename-target.txt"));
  await unlink(path.join(projectDir, "delete-me.txt"));
  await writeFile(path.join(projectDir, "未跟踪 文件.txt"), "new\n");
  await git("add", "-A", "--", "rename-source.txt", "rename-target.txt");
  const preview = await readArchivePreview("fixture");
  assert.equal(preview.head, head);
  assert.ok(preview.branch);
  assert.deepEqual(preview.changes, [
    { status: " D", path: "delete-me.txt" },
    { status: "R ", path: "rename-target.txt", previousPath: "rename-source.txt" },
    { status: "??", path: "未跟踪 文件.txt" },
  ]);
});

test("archivePreview rejects a project without its own Git repository", async t => {
  await fixture(t);
  await assert.rejects(readArchivePreview("fixture"), /不是可用的 Git 仓库/);
});

test("archivePreview supports an unborn repository and keeps uncommitted paths", async t => {
  await fixture(t);
  const projectDir = path.join(process.env.SUPERWORK_PROJECTS_ROOT, "fixture");
  await execFileAsync("git", ["-C", projectDir, "init", "-q"]);
  await writeFile(path.join(projectDir, "uncommitted file.txt"), "new\n");
  const preview = await readArchivePreview("fixture");
  assert.equal(preview.head, "");
  assert.deepEqual(preview.changes, [
    { status: "??", path: ".Superwork/environments/core.json" },
    { status: "??", path: ".Superwork/project.json" },
    { status: "??", path: ".Superwork/roadmap.json" },
    { status: "??", path: "uncommitted file.txt" },
  ]);
});

test("archivePreview refuses to read a parent repository", async t => {
  await fixture(t);
  const root = process.env.SUPERWORK_PROJECTS_ROOT;
  const git = async (...args) => execFileAsync("git", ["-C", root, ...args]);
  await git("init", "-q");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await writeFile(path.join(root, "parent-only.txt"), "parent\n");
  await git("add", "-A");
  await git("commit", "-qm", "parent");
  await assert.rejects(readArchivePreview("fixture"), /不会读取父级仓库/);
});
