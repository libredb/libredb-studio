/**
 * What a caller of /api/mcp gets from the two layers together (#246): the proxy's answer, or the
 * route's when the proxy lets the request through. A file of its own because it loads the route,
 * which not every suite that uses mcp-requests.ts wants.
 */
import type { NextRequest } from "next/server";
import * as route from "@/app/api/mcp/route";
import { MCP_ROUTE_METHODS } from "@/lib/mcp/config";
import { proxy } from "@/proxy";
import { routeServe } from "../../helpers/mcp-harness";

export interface McpAnswer {
  readonly by: "proxy" | "route";
  readonly response: Response;
}

export async function mcpAnswer(request: NextRequest): Promise<McpAnswer> {
  const response = await proxy(request);
  if (response.headers.get("x-middleware-next") !== "1") return { by: "proxy", response };
  if (!MCP_ROUTE_METHODS.has(request.method)) throw new Error(`the route serves no ${request.method}`);
  return { by: "route", response: await routeServe(route)(request) };
}
