/**
 * OPC UA's MCP statement tool description: the title "the tool descriptions > run_opcua_read names OPC UA, its three
 * reads, the units, the read roots and the two facts an answer reveals" moved out of the shared test
 * tests/unit/mcp/descriptions.test.ts, its describe path, title and assertions kept. The arm is read in the case rather
 * than when the file loads. The rules over every arm stay in that file, read from the served arms. OPC UA's switch
 * removes tests/unit/db/opcua/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";
import { pinMcpTestEnvironment } from "../../../helpers/mcp-fixtures";

pinMcpTestEnvironment();

describe("the tool descriptions", () => {
  test("run_opcua_read names OPC UA, its three reads, the units, the read roots and the two facts an answer reveals", () => {
    const description = mcpStatementArm("run_opcua_read").description;
    expect(description.length).toBeLessThanOrEqual(2_048);
    expect(description).toContain("Runs on OPC UA; other engines refuse it.");
    expect(description).toContain('{"read": ["ns=3;s=SlowUInt1", ...]}');
    expect(description).toContain('{"history": "<node id>"');
    expect(description).toContain('{"browse": "<node id>"}');
    expect(description).toContain("Each value carries its engineering units and EU range, or no units published");
    expect(description).toContain("never assume a unit");
    expect(description).toContain("It reads only beneath the read roots the connection's operator declared");
    expect(description).toContain('{"browse": "i=85"} lists them');
    expect(description).toContain(
      "answers exactly as a node the server does not hold (statusCode BadNodeIdUnknown, no value), and nothing is sent for it",
    );
    expect(description).toContain("a browse of a node says how many of its references lead outside, naming none");
    expect(description).toContain("a value whose units property lies outside answers that its units were not read");
    expect(description).toContain("The session's identity is no boundary");
    expect(description).toContain("inspect_schema refuses an OPC UA connection");
    expect(description).toContain("Only Browse, BrowseNext, Read and HistoryRead are sent");
    expect(description).toContain("this tool takes no offset");
    expect(description).not.toContain("ithheld");
  });
});
