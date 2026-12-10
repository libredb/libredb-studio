/**
 * The object tree, served by the record, held to the legacy provider's answers.
 *
 * `legacy-tree-answers.json` was written from Studio's tree at the parent of the move (a2b360bb6) by a generator kept
 * outside the repository: every request below, for a map of seven points over two units, an empty map, an absent map
 * and a malformed one, sent to the legacy `ModbusProvider` through Studio's legacy bridge (src/lib/provider-host/
 * legacy-bridge.ts, the bridge's tree), each answer kept as JSON and each refusal as its error kind and message. The
 * package imports nothing of Studio's core, so the legacy answers are data here.
 */
import { describe, expect, test } from "bun:test";
import type { TreeRequest } from "@libredb/provider-sdk/calls";
import fixture from "../fixtures/legacy-tree-answers.json" with { type: "json" };
import { callContext, openContext, refusalOf, served } from "../helpers/served";
import { modbusProviderImpl } from "../../src/provider";

/** The maps the fixture's cases name, as the connection keeps them; absent keeps none. */
const MAPS: Record<string, string | undefined> = {
  mapped: JSON.stringify(fixture.map),
  empty: "[]",
  absent: undefined,
  malformed: "[{",
};

/** An implementation whose open dials nothing, so the tree is served with no device: the tree sends nothing either. */
function treeOnly() {
  return served(
    modbusProviderImpl({
      dial: async () => ({ destroy: () => undefined }) as never,
    }) as never,
  );
}

/** A session on the map `name`: the open of a malformed map is refused, so its handle is opened on an empty one. */
async function sessionOf(name: string) {
  const provider = treeOnly();
  const registerMap = MAPS[name];
  const answer = await provider.open(openContext({ port: 502, ...(registerMap === undefined ? {} : { registerMap }) }));
  return { provider, handle: answer.handle };
}

describe("the tree", () => {
  test("every tree request answers as the legacy provider answered it through the legacy bridge", async () => {
    // The implementation's own tree, called as the record's function: Studio's host and the SDK's `serve` refuse a
    // container path of a length the object model does not state before the package is called (the next test), so
    // the package's own check of the path answers a caller that reaches the implementation directly, as the legacy
    // provider's did for MCP and an embedded host. The open refuses a malformed map, so that map's session is the
    // handle the open would have built.
    const impl = modbusProviderImpl({ dial: async () => ({ destroy: () => undefined }) as never });
    const outcomes = [];
    for (const entry of fixture.cases) {
      const request = entry.request as TreeRequest;
      const registerMap = MAPS[entry.map];
      let outcome: unknown;
      try {
        const session =
          entry.map === "malformed"
            ? { endpoint: { host: "10.0.0.5", port: 502 }, registerMap, agentMode: false }
            : // oxlint-disable-next-line no-await-in-loop -- one request at a time, in the fixture's order.
              (await impl.open(openContext({ port: 502, ...(registerMap === undefined ? {} : { registerMap }) })))
                .handle;
        // oxlint-disable-next-line no-await-in-loop -- one request at a time, in the fixture's order.
        outcome = { answer: JSON.parse(JSON.stringify(await impl.objects?.tree?.(session, request, callContext()))) };
      } catch (error) {
        const { kind, message } = refusalOf(error);
        outcome = { refusal: { kind, message } };
      }
      outcomes.push({ map: entry.map, request, ...(outcome as object) });
    }
    expect(outcomes).toEqual(fixture.cases as never);
    expect(fixture.cases.length).toBe(104);
  });

  test("a container path of a length the object model does not state is refused before the package is called", async () => {
    const { provider, handle } = await sessionOf("mapped");
    const error = await provider.objects
      ?.tree?.(handle, { action: "list", container: ["1", "x"], kind: "coil" }, callContext())
      .catch((caught: unknown) => caught);
    expect((error as Error).message).toContain(
      "a container path whose levels the engine's object model does not state",
    );
  });

  test("an empty map answers no unit and says why on a top-level listing only", async () => {
    const { provider, handle } = await sessionOf("empty");
    expect(await provider.objects?.tree?.(handle, { action: "containers" }, callContext())).toEqual({
      containers: [],
      needsConfiguration:
        "this connection keeps no register map, and Modbus has no request that lists what a device holds, so none of its points can be listed",
    });
    expect(await provider.objects?.tree?.(handle, { action: "containers", parent: [] }, callContext())).toEqual({
      containers: [],
    });
  });
});
