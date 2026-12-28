import { createMcpHandler } from "mcp-handler";
import { registerDiagnostics } from "../../../ProjectValidation/devConsole";
import { assertLocalhostMcpRequest } from "../../../ProjectData/localhostGuard";
import { registerSuperworkMcpTools } from "../../../ProjectData/superworkMcp";
import { registerProjectRoadmapMcpTools } from "../../../ProjectData/roadmapMcp";
import { registerProjectValidationTestTools } from "../../../ProjectValidation/testMcp";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const mcpHandler = createMcpHandler(
  async server => {
    registerSuperworkMcpTools(server);
    registerProjectRoadmapMcpTools(server);
    registerProjectValidationTestTools(server);
    registerDiagnostics(server);
  },
  {
    serverInfo: {
      name: "b01-superwork-backend",
      version: "1.9.0-alpha",
    },
  },
);

async function handle(request: Request): Promise<Response> {
  const blocked = assertLocalhostMcpRequest(request);
  if (blocked) return blocked;
  return mcpHandler(request);
}

export { handle as GET, handle as POST, handle as DELETE };
