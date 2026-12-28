import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { router } from "../../../Backend/src/orpcRouter";

export function createBackendClient(origin: string): RouterClient<typeof router> {
  return createORPCClient(new RPCLink({ origin, url: "/api/rpc" }));
}

const link = new RPCLink({ origin: () => typeof window === "undefined" ? "http://127.0.0.1:9666" : window.location.origin, url: "/api/rpc" });
export const orpc: RouterClient<typeof router> = createORPCClient(link);
