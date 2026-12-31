import { createMcpHandler } from "mcp-handler";
import { registerDiagnostics } from "../../../ProjectValidation/TestRunner/devConsole";
import { assertLocalhostMcpRequest } from "../../../ProjectData/ProjectService/localhostGuard";
import { registerSuperworkMcpTools } from "../../../ProjectData/ProjectService/superworkMcp";
import { registerProjectRoadmapMcpTools } from "../../../ApplicationComposition/McpComposition/roadmapMcp";
import { registerProjectValidationTestTools } from "../../../ProjectValidation/TestRunner/testMcp";
import { resolveRoadmapTestIds } from "../../../ProjectData/VersionManagement/roadmapTestSelection";
import { runAcceptanceGate, runTaskAcceptanceGate } from "../../../ProjectValidation/TestRunner/testRunService";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 7_260;

const mcpHandler = createMcpHandler(
  async server => {
    registerSuperworkMcpTools(server);
    registerProjectRoadmapMcpTools(server, { runAcceptanceGate, runTaskAcceptanceGate });
    registerProjectValidationTestTools(server, resolveRoadmapTestIds);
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
