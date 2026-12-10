/**
 * The package's function table as Studio's host calls it on its server: the seed check of an OPC UA seed entry's read
 * roots, held to the package's own grammar, one refusal per fragment at the field, naming the element by its index and
 * never quoting a root.
 */
import { describe, expect, test } from "bun:test";
import type { SeedCheckEntry } from "@libredb/provider-sdk/calls";
import { OPCUA_FUNCTIONS, opcuaSeedCheck } from "../../src/functions";

const entry = (fields: Readonly<Record<string, unknown>>): SeedCheckEntry => ({
  fields,
  unjudged: [],
  nonBlankSecrets: [],
});

describe("the seed check", () => {
  test("is the function the manifest names at the connection string's seed check slot", () => {
    expect(OPCUA_FUNCTIONS.opcua.seedCheck).toBe(opcuaSeedCheck);
  });

  test("an entry that declares no read roots, or roots in the grammar, is not refused", () => {
    expect(opcuaSeedCheck(entry({ host: "opc.tcp://plc:4840/" }))).toEqual([]);
    expect(opcuaSeedCheck(entry({ agentReadRoots: ["nsu=urn:plant;s=Line1", "i=2256"] }))).toEqual([]);
  });

  test("each root outside the grammar is refused at the field, by its index, quoting no root", () => {
    const secretish = `nsu=urn:${crypto.randomUUID()};s=X`;
    const refusals = opcuaSeedCheck(entry({ agentReadRoots: ["ns=3;s=Telemetry", secretish, secretish, "x"] }));
    expect(refusals).toEqual([
      {
        field: "agentReadRoots",
        sentence:
          "agentReadRoots[0] names its namespace by index, which a server restart can move to another namespace: write it with the namespace URI, nsu=<uri>;..., as the server's NamespaceArray lists it.",
      },
      { field: "agentReadRoots", sentence: "agentReadRoots[2] names the same node as agentReadRoots[1]." },
      {
        field: "agentReadRoots",
        sentence:
          "agentReadRoots[3] is not a node id: write nsu=<namespace URI>;s=<name>, or i=, g= or b= for the identifier.",
      },
    ]);
    expect(JSON.stringify(refusals)).not.toContain(secretish);
  });
});
