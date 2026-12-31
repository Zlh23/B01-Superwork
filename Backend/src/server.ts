import { createServer, type IncomingMessage } from "node:http";
import { discoverGitHubProjects } from "./ProjectData/ProjectStorage/githubProjects";
import { startDiagnostics, stopDiagnostics } from "./ProjectValidation/TestRunner/devConsole";
import { RPCHandler } from "@orpc/server/fetch";
import { router } from "./orpcRouter";
import { Readable } from "node:stream";
import { GET as getMcp, POST as postMcp, DELETE as deleteMcp } from "./http/routes/mcp/route";
import { startFreePortLayoutService, stopFreePortLayoutService } from "./ProjectData/GraphLayout/freePortLayoutService";
import { readProjectRoadmap } from "./ProjectData/VersionManagement/roadmapService";
import { configurePlannedReleaseTagReader } from "./ProjectValidation/TestRunner/testRunService";

configurePlannedReleaseTagReader(async projectKey => (await readProjectRoadmap(projectKey)).document.launchPlans.current.tag ?? null);

type Handler = (request: Request) => Response | Promise<Response>;
const handlers: Record<string, Partial<Record<string, Handler>>> = {
  "/api/mcp": { GET: getMcp, POST: postMcp, DELETE: deleteMcp },
};

const orpcHandler = new RPCHandler(router);

const host = process.env.BACKEND_HOST || "127.0.0.1";
const port = Number(process.env.BACKEND_PORT || "9666");
const maxBodyBytes = 12 * 1024 * 1024;
let shutdownRequested = false;
async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += part.byteLength;
    if (total > maxBodyBytes) throw new Error("请求体超过 12 MB 限制");
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

async function dispatch(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  if (url.pathname.startsWith("/api/rpc/")) {
    const { matched, response } = await orpcHandler.handle(request, { prefix: "/api/rpc" });
    if (matched && response) return response;
  }
  const route = handlers[url.pathname]?.[method];
  if (route) return route(request);
  return Response.json({ error: "Backend 路由不存在" }, { status: 404 });
}

const server = createServer(async (incoming, outgoing) => {
  try {
    const pathname = new URL(incoming.url || "/", `http://${incoming.headers.host || `${host}:${port}`}`).pathname;
    if (pathname === "/health") {
      outgoing.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      outgoing.end(JSON.stringify({ service: "b01-superwork-backend", status: "ready" }));
      return;
    }
    const method = incoming.method || "GET";
    const body = method === "GET" || method === "HEAD" ? undefined : await readBody(incoming);
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    const request = new Request(`http://${incoming.headers.host || `${host}:${port}`}${incoming.url || "/"}`, {
      method,
      headers,
      ...(body?.byteLength ? { body: body.toString("utf8") } : {}),
    });
    const response = await dispatch(request);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    if (!response.body || method === "HEAD") {
      outgoing.end();
      return;
    }
    Readable.fromWeb(response.body as import("node:stream/web").ReadableStream).pipe(outgoing);
  } catch (error) {
    if (outgoing.headersSent) {
      outgoing.destroy(error instanceof Error ? error : undefined);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    const status = message.includes("12 MB") ? 413 : 500;
    outgoing.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    outgoing.end(JSON.stringify({ error: message }));
  }
});
// Leave headroom above the 2 hour persisted maximum test-run timeout so an
// awaited MCP acceptance/release call can finish and store its report.
server.requestTimeout = 7_260_000;
server.headersTimeout = 7_261_000;
server.timeout = 7_260_000;

server.listen(port, host, () => {
  process.stdout.write(`[backend] listening on http://${host}:${port}\n`);
  startFreePortLayoutService();
  startDiagnostics();
  void discoverGitHubProjects();
  const timer = setInterval(() => void discoverGitHubProjects(), 30_000).unref();
  server.once("close", () => clearInterval(timer));
});
server.on("error", error => {
  process.stderr.write(`[backend] ${error.message}\n`);
  // Keep systemd's Restart=always policy effective if the listener fails
  // after startup while workers or file watchers keep the process alive.
  process.exit(1);
});
server.on("close", () => {
  if (shutdownRequested) return;
  process.stderr.write("[backend] HTTP listener closed unexpectedly; exiting for service recovery.\n");
  process.exit(1);
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    shutdownRequested = true;
    stopFreePortLayoutService();
    stopDiagnostics();
    server.close(error => process.exit(error ? 1 : 0));
    server.closeAllConnections();
  });
}
