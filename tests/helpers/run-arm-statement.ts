/**
 * A statement arm's handler called as the registered tool calls it: with its arguments as the arm's own input schema
 * parses them. It reads no arm when it loads, so a test that mocks modules first can import it after its mocks.
 */
import type { AgentStatementArgument } from "@/lib/agent/agent-manifest";
import type { McpToolCall } from "@/lib/mcp/context";
import type { ToolResult } from "@/lib/mcp/output";
import { runStatement } from "@/lib/mcp/tools/run-statement";
import type { McpStatementArmsByArgument } from "@/lib/mcp/tools/statement-arms";

export function runArmStatement<A extends AgentStatementArgument>(
  arm: McpStatementArmsByArgument[A],
  args: unknown,
  call: McpToolCall,
): Promise<ToolResult> {
  return runStatement(arm, arm.inputSchema.parse(args), call);
}
