/**
 * Every socket the record opens dials through the call's egress service (`ctx.socketEgress`): an open without the
 * service is refused before any transport is built, every request resolves its host through the lookup the service
 * answered, and a refusal of the service, thrown for a literal when the transport is built or handed a socket by the
 * lookup it answered, reaches the caller as the very object, never worded as the agent's or the transport's failure.
 *
 * The requests go to a local node:http agent through the SDK's real text transport; the service stand-ins answer
 * 127.0.0.1 for any name, so a name no resolver knows reaches the agent only through the service's lookup. The agent
 * closes every connection after its answer, so each request dials anew through the lookup.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { MTCONNECT_NO_EGRESS_SERVICE } from "../../src/egress";
import { type AgentServer, startAgentServer } from "../helpers/agent-server";
import { capture } from "../helpers/captures";
import { loopbackEgress, throwingEgress } from "../helpers/egress";
import { AGENT_STATEMENTS, kindOf, rejection, servedProvider } from "../helpers/served";

const NAME = "mtconnect.invalid";
const ANSWERS: ReadonlyMap<string, string> = new Map([
  ["/probe", capture("probe")],
  ["/current", capture("current")],
  ["/asset/TOOL-1722", capture("asset-tool")],
]);

let agent: AgentServer;

beforeAll(async () => {
  agent = await startAgentServer((line) => {
    const body = ANSWERS.get(line);
    if (body === undefined) return undefined;
    return (_request, response) => {
      response.writeHead(200, { "content-type": "application/xml", connection: "close" });
      response.end(body);
    };
  });
});

afterAll(async () => {
  await agent.stop();
});

/**
 * A service that admits every host and answers 127.0.0.1 for it until `refuse` is called, after which the lookup it
 * answered hands every socket `refusal`, as the service does for a resolved address it refuses.
 */
function switchingEgress(refusal: Error): SocketEgress & { refuse(): void } {
  let refusing = false;
  return {
    refuse() {
      refusing = true;
    },
    lookup() {
      return ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
        if (refusing) callback(refusal);
        else if (options?.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
        else callback(null, "127.0.0.1", 4);
      }) as ReturnType<SocketEgress["lookup"]>;
    },
  };
}

describe("the call's socket egress service", () => {
  test("a context without the egress service is refused before any request", async () => {
    agent.seen.length = 0;
    const provider = servedProvider({ connection: { host: NAME, port: agent.port() }, socketEgress: null });
    const refused = await rejection(provider.connect());
    expect({ kind: kindOf(refused), message: (refused as Error).message }).toEqual({
      kind: "config",
      message: MTCONNECT_NO_EGRESS_SERVICE,
    });
    expect(agent.seen).toEqual([]);
  });

  test("every request dials through the lookup the service answered for its host", async () => {
    agent.seen.length = 0;
    const egress = loopbackEgress();
    const provider = servedProvider({ connection: { host: NAME, port: agent.port() }, socketEgress: egress });
    await provider.connect();
    await provider.query("GET /current");
    await provider.disconnect();
    // Asked once, for the origin's host, and every socket resolved that name through the lookup it answered.
    expect(egress.asked).toEqual([NAME]);
    expect(agent.seen).toEqual(["/current", "/probe", "/current"]);
    expect(egress.resolved.length).toBeGreaterThanOrEqual(1);
    expect(new Set(egress.resolved)).toEqual(new Set([NAME]));
  });

  test("a refusal the service throws reaches the caller as the very object, on the open", async () => {
    agent.seen.length = 0;
    const refusal = new Error("refused by the egress rule");
    const egress = throwingEgress(refusal);
    const provider = servedProvider({ connection: { host: NAME, port: agent.port() }, socketEgress: egress });
    expect(await rejection(provider.connect())).toBe(refusal);
    expect(egress.asked).toEqual([NAME]);
    expect(agent.seen).toEqual([]);
  });

  test("a refusal the answered lookup hands a socket reaches the caller as the very object, on the open, the editor read, the tree, the source and the agent read", async () => {
    const refusal = new Error("refused by the egress rule after resolving");
    const refusing = switchingEgress(refusal);
    refusing.refuse();
    const opening = servedProvider({ connection: { host: NAME, port: agent.port() }, socketEgress: refusing });
    expect(await rejection(opening.connect())).toBe(refusal);

    const editorEgress = switchingEgress(refusal);
    const editor = servedProvider({ connection: { host: NAME, port: agent.port() }, socketEgress: editorEgress });
    await editor.connect();
    editorEgress.refuse();
    agent.seen.length = 0;
    expect(await rejection(editor.query("GET /current"))).toBe(refusal);
    expect(await rejection(editor.listContainers())).toBe(refusal);
    expect(await rejection(editor.readObjectSource(["LIBREDB-LATHE-1722", "TOOL-1722"], "asset"))).toBe(refusal);
    expect(agent.seen).toEqual([]);

    const agentEgress = switchingEgress(refusal);
    const agentMode = servedProvider({
      connection: { host: NAME, port: agent.port() },
      socketEgress: agentEgress,
      policy: AGENT_STATEMENTS,
    });
    await agentMode.connect();
    agentEgress.refuse();
    agent.seen.length = 0;
    const budget = { statementTimeoutMs: 10_000, maxResultRows: 200, maxResultBytes: 1_000_000 };
    expect(await rejection(agentMode.queryReadOnly("/current", budget))).toBe(refusal);
    expect(agent.seen).toEqual([]);
  });
});
