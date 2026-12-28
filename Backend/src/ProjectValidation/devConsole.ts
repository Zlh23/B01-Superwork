import { createReceiver, type Event } from "@a01/devconsole-node";
import { createReadStream, type ReadStream, mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TestRunReport } from "./testRunContract";

let current: ReturnType<typeof createReceiver> | undefined;
let serial: ReadStream | undefined;
let listeners: Server[] = [];
type Receiver = ReturnType<typeof createReceiver>;

// The receiver itself has no shared HTTP token: authentication is applied at
// the listener boundary so local senders can use the default loopback URL,
// while every LAN event must carry the configured bearer token.
export function createA01Listener(store: Receiver, access: "loopback" | "lan", token?: string) {
  return createServer((req, res) => {
    const localQuery = access === "loopback" && req.url === "/a01/query";
    const eventPost = req.url === "/a01/events" && req.method === "POST";
    if ((!localQuery && !eventPost) || req.method !== "POST" || req.headers.origin ||
        !req.headers["content-type"]?.startsWith("application/json")) {
      res.writeHead(403).end();
      return;
    }
    if (access === "lan" && (!token || req.headers.authorization !== `Bearer ${token}`)) {
      res.writeHead(401).end();
      return;
    }
    void store.handle(req, res);
  });
}
export function receiver() {
  if (!current) {
    const directory = process.env.A01_DIRECTORY || path.join(homedir(), ".local", "state", "superwork", "a01");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    current = createReceiver({ path: path.join(directory, "events.sqlite") });
  }
  return current;
}

// Separate ingestion listener keeps the workspace RPC and MCP routes off the LAN.
export function startDiagnostics() {
  if (listeners.length) return;
  const lanHost = process.env.A01_HOST;
  const port = Number(process.env.A01_PORT || 9671);
  const token = process.env.A01_TOKEN;
  try {
    const store = receiver();
    if (process.env.A01_SERIAL) {
      serial = createReadStream(process.env.A01_SERIAL);
      void store.ingestSerial(serial).then(invalid => {
        if (invalid) console.error("A01 invalid serial frames", invalid);
      }).catch(error => console.error("A01 serial", error.message));
    }
    const binds: Array<{ host: string; access: "loopback" | "lan" }> = [
      { host: "127.0.0.1", access: "loopback" },
    ];
    if (lanHost && lanHost !== "127.0.0.1" && lanHost !== "localhost") {
      if (token) binds.push({ host: lanHost, access: "lan" });
      else console.error("A01 LAN listener disabled: A01_TOKEN is required");
    }
    listeners = binds.map(({ host, access }) => {
      const server = createA01Listener(store, access, token);
      server.on("error", e => console.error(`A01 ${access} listener ${host}:${port}:`, e.message));
      server.listen(port, host);
      return server;
    });
  } catch (e) { console.error("A01 unavailable", e); }
}

export function stopDiagnostics() {
  serial?.destroy();
  serial = undefined;
  const closing = listeners;
  const store = current;
  listeners = [];
  for (const listener of closing) listener.closeAllConnections();
  void Promise.all(closing.map(listener => new Promise<void>(resolve => {
    if (!listener.listening) return resolve();
    listener.close(() => resolve());
  }))).then(() => store?.close());
  current = undefined;
}

export function publishTest(projectId: string, runId: string, kind: Event["kind"],
  message: string, data: Record<string, unknown>, ts = Date.now(), key = kind as string) {
  try {
    receiver().ingest({ v: 1, projectId, environmentId: "superwork-tests", sessionId: runId,
      runId, eventId: runId + "/" + key, ts, kind, message, data });
  } catch (error) {
    console.error("A01 could not record " + runId, error instanceof Error ? error.name : "error");
  }
}

export function publishReport(report: TestRunReport) {
  const { projectKey, runId, commit, summary, state, exitCode, startedAt, finishedAt } = report;
  publishTest(projectKey, runId, "test.start", "Test run", { commit }, Date.parse(startedAt));
  for (const [index, item] of report.cases.entries()) {
    publishTest(projectKey, runId, "test.output", item.title + " · " + item.state,
      { testId: item.testId, file: item.file, durationMs: item.durationMs, output: item.actualOutput,
        events: item.events }, Date.parse(finishedAt), "case/" + index);
  }
  publishTest(projectKey, runId, "test.end", state,
    { commit, summary, exitCode, durationMs: Date.parse(finishedAt) - Date.parse(startedAt) }, Date.parse(finishedAt));
}

export function registerDiagnostics(server: McpServer) {
  const id = z.string().min(1).max(512);
  server.registerTool("query_diagnostics", {
    description: "查项目日志与测试结果。after=now 获取操作前游标，之后传 nextCursor 增量读取。按 traceId 或 runId 关联，detail 展开输出。检查 gap 和 sources 后再判断日志是否完整。",
    inputSchema: z.object({
      source: id.optional(), from: z.number().int().optional(), to: z.number().int().optional(),
      projectKey: id, environmentId: id.optional(), traceId: id.optional(), runId: id.optional(),
      sessionId: id.optional(), eventId: id.optional(), text: id.optional(), after: id.optional(),
      kind: z.enum(["log", "test.start", "test.output", "test.end"]).optional(),
      level: z.enum(["log", "warning", "error"]).optional(), limit: z.number().int().min(1).max(50).optional(),
      detail: z.boolean().optional(),
    }).strict(),
  }, async ({projectKey, ...filter}) => {
    const result = receiver().query({ ...filter, projectId: projectKey, limit: filter.limit ?? (filter.detail ? 1 : 20) });
    return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
  });
}
