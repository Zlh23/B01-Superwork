import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RPCHandler } from "@orpc/server/fetch";
import { router } from "../../../Backend/src/orpcRouter.ts";

test("project event stream sends an initial snapshot and broadcasts roadmap changes", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "superwork-events-"));
  const previousRoot = process.env.SUPERWORK_PROJECTS_ROOT;
  process.env.SUPERWORK_PROJECTS_ROOT = root;
  await mkdir(path.join(root, "fixture/.Superwork/environments"), { recursive: true });
  await mkdir(path.join(root, "fixture/.Superwork/domains"), { recursive: true });
  await writeFile(path.join(root, "fixture/.Superwork/project.json"), JSON.stringify({ id: "fixture", name: "Fixture" }));
  await mkdir(path.join(root, "fixture/App/src"), { recursive: true });
  await writeFile(path.join(root, "fixture/.Superwork/environments/app.json"), JSON.stringify({ name: "App" }));
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.SUPERWORK_PROJECTS_ROOT;
    else process.env.SUPERWORK_PROJECTS_ROOT = previousRoot;
    await rm(root, { recursive: true, force: true });
  });

  const handler = new RPCHandler(router);
  const controller = new AbortController();
  const { matched, response } = await handler.handle(new Request("http://localhost/api/rpc/events/subscribe", {
    method: "POST",
    signal: controller.signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ json: { project: "fixture" } }),
  }), { prefix: "/api/rpc" });
  assert.equal(matched, true);
  assert.ok(response);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/event-stream/u);
  const reader = response.body.getReader();
  t.after(async () => {
    controller.abort();
    await reader.cancel().catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 25));
  });
  const decoder = new TextDecoder();
  let initial = "";
  while (!initial.includes('"type":"snapshot"')) {
    const { done, value } = await reader.read();
    assert.equal(done, false, "event stream ended early");
    initial += decoder.decode(value);
  }
  assert.match(initial, /"type":"ready"/u);
  assert.match(initial, /"type":"snapshot"/u);
  assert.match(initial, /"areas":\["workspace","roadmap","tests"\]/u);

  await writeFile(path.join(root, "fixture/.Superwork/roadmap.json"), JSON.stringify({ schemaVersion: 1 }));
  let change = "";
  while (!change.includes('"type":"change"')) {
    const { done, value } = await reader.read();
    assert.equal(done, false, "event stream ended early");
    change += decoder.decode(value);
  }
  assert.match(change, /"type":"change"/u);
  assert.match(change, /"areas":\["workspace","roadmap","tests"\]/u);
});
