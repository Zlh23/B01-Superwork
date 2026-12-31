import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RPCHandler } from "../../../Backend/node_modules/@orpc/server/dist/adapters/fetch/index.js";
import { router } from "../../../Backend/src/orpcRouter.ts";
import { writeFreePortLayout } from "../../../Backend/src/ProjectData/GraphLayout/freePortLayoutStore.ts";
import { superworkTest } from "../testKit.mjs";

const projectRoot = path.resolve(process.cwd(), "..");

async function readJsonFiles(directory, prefix = "") {
  const result = new Map();
  for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) {
      for (const [key, value] of await readJsonFiles(directory, relative)) result.set(key, value);
    } else if (entry.isFile() && entry.name.endsWith(".json")) {
      result.set(relative, await readFile(path.join(directory, relative), "utf8"));
    }
  }
  return result;
}

superworkTest(
  { testId: "test-interface-previous-project-document-snapshot-api", targetIds: ["previous-project-document-snapshot-api"], requiresReview: false, expectedOutput: "指定已发布 Tag 时返回该 Tag 的 Project、Environment 与 Domain 文档快照；历史 Roadmap 使用旧状态值时不影响文档比较，GitHub Tag 不存在时返回明确错误。" },
  import.meta.url,
  "previous project document snapshot API loads a complete selected Tag snapshot",
  async t => {
    const projectsRoot = await mkdtemp(path.join(os.tmpdir(), "superwork-document-snapshot-"));
    const projectKey = `snapshot-${randomUUID()}`;
    const fixtureRoot = path.join(projectsRoot, projectKey);
    const oldRoot = process.env.SUPERWORK_PROJECTS_ROOT;
    const oldFetch = globalThis.fetch;
    const oldRunner = process.env.SUPERWORK_GIT_RUNNER;
    const oldFake = process.env.SUPERWORK_GIT_FAKE;
    const commit = "a".repeat(40);
    await cp(path.join(projectRoot, ".Superwork"), path.join(fixtureRoot, ".Superwork"), { recursive: true });
    process.env.SUPERWORK_PROJECTS_ROOT = projectsRoot;
    process.env.SUPERWORK_GIT_RUNNER = path.join(projectRoot, "Frontend/Test/support/fakeGitRunner.mjs");
    process.env.SUPERWORK_GIT_FAKE = JSON.stringify({
      remote: "git@github.com:owner/repo.git\n",
      refs: `${commit} refs/tags/alpha-1.0\n`,
      failCatFile: true,
      delegate: false,
    });
    const historicalFiles = await readJsonFiles(path.join(fixtureRoot, ".Superwork"));
    const historicalRoadmap = JSON.parse(historicalFiles.get("roadmap.json"));
    historicalRoadmap.roadmap.milestones[0].status = "in_progress";
    historicalFiles.set("roadmap.json", JSON.stringify(historicalRoadmap));
    globalThis.fetch = async input => {
      const url = new URL(String(input));
      const relativePath = url.pathname.split(`/${commit}/`)[1];
      const value = historicalFiles.get(relativePath.replace(/^\.Superwork\//u, ""));
      return value === undefined
        ? new Response("not found", { status: 404 })
        : new Response(value, { status: 200, headers: { "content-type": "application/json" } });
    };
    t.after(async () => {
      globalThis.fetch = oldFetch;
      if (oldRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
      else process.env.SUPERWORK_PROJECTS_ROOT = oldRoot;
      if (oldRunner === undefined) delete process.env.SUPERWORK_GIT_RUNNER;
      else process.env.SUPERWORK_GIT_RUNNER = oldRunner;
      if (oldFake === undefined) delete process.env.SUPERWORK_GIT_FAKE;
      else process.env.SUPERWORK_GIT_FAKE = oldFake;
      await rm(projectsRoot, { recursive: true, force: true });
    });

    const handler = new RPCHandler(router);
    const rpc = async (method, args, status = 200) => {
      const { response } = await handler.handle(new Request("http://localhost/api/rpc/" + method, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: args }),
      }), { prefix: "/api/rpc" });
      assert.equal(response.status, status, method);
      return (await response.json()).json;
    };
    const project = await rpc("project/read", { name: projectKey });
    assert.equal(project.project.id, "B01-Superwork");
    const snapshot = { key: "snapshot", result: { initial: {}, optimized: {} } };
    await writeFreePortLayout(projectKey, "project", { cacheKey: "fixture", snapshot });
    const layout = await rpc("project/layoutCache", { projectKey, scope: "project", cacheKey: "fixture", snapshotKey: snapshot.key });
    assert.deepEqual(layout.snapshot, snapshot);
    const history = await rpc("roadmap/versions", { projectKey, beforeTag: "alpha-2.0" });
    assert.equal(history.versions[0].tag, "alpha-1.0");
    const payload = await rpc("project/documentComparison", { projectKey, tag: "alpha-1.0" });
    assert.equal(payload.previous.tag, "alpha-1.0");
    assert.equal(payload.previous.commit, commit);
    assert.equal(payload.previous.project.id, "B01-Superwork");
    assert.ok(payload.previous.environments.length > 0);
    assert.ok(payload.previous.environments.some(environment => environment.domains.length > 0));
    assert.equal(Object.hasOwn(payload.previous, "roadmap"), false);
    assert.equal(Object.hasOwn(payload.previous, "launchPlan"), false);

    const missing = await rpc("project/documentComparison", { projectKey, tag: "alpha-9.9" }, 500);
    assert.equal(missing.code, "INTERNAL_SERVER_ERROR");
  },
);
