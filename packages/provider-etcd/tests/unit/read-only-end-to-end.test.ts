/**
 * E6 end to end (#1089, section 3.6 E6): a write never reaches etcd while read-only mode holds, wherever it was set:
 * through the record served as Studio's host reaches it, over the real gRPC client on a recorded channel
 * (tests/helpers/fixtures.ts), so a request the policy let through would be one the channel records. Under a seed's,
 * the connection's own and an execution profile's read-only mode, the console's writes, the value edit's plan and
 * apply and every maintenance operation are refused, each with its source's sentence, and the channel records nothing
 * after the open; the same write with the mode off is sent, so the refusals above are the mode's.
 *
 * Studio's half, a seed's `readOnly` surviving the load, the mapper and the resolver into the open's policy, is the
 * host's and held by Studio's own tests; the package reads the policy the host hands it.
 */
import { describe, expect, test } from "bun:test";
import type { EditApplyRequest, OpenPolicy } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { QueryError, RefusedBeforeSendError } from "../../src/kinds";
import { type ReadOnlySource, readOnlySentence } from "../../src/write-policy";
import { createFakeEtcdClient } from "../helpers/fake-client";
import { recordedEtcdWire } from "../helpers/fixtures";
import { KEY_SPACE_HEADER, keySpaceRange } from "../helpers/key-space";
import {
  AGENT_METADATA,
  EDITOR,
  fakeWire,
  type Opening,
  READ_ONLY_CONNECTION,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";

const OPERATIONS = manifest.engines[0].facets.maintenance as readonly ("compact" | "defragment" | "disarm")[];
const AGENT_SURFACE_REFUSED =
  "An etcd handle opened for agent mode answers only the agent's metadata reads, through queryReadOnly, and lists no key, value or key range.";
/** The writes the console runs: a guarded put, a delete of a prefix, and the lease writes (spec E6). */
const WRITES = [
  "put /app/cfg value",
  "del /libredb-evidence/ --prefix",
  "lease grant 60",
  "lease revoke 694d8147df1dc4c8",
];
const VALUE_EDIT = { path: ["/app/cfg"], kind: "key", partId: "value", text: "new" } as const;

/** A plan a writable session built, as Studio seals it and hands its members back to an apply. */
async function writablePlan(): Promise<Omit<EditApplyRequest, "action">> {
  const client = createFakeEtcdClient({
    authStatus: async () => ({ enabled: false, authRevision: "1" }),
    status: async () => ({
      header: KEY_SPACE_HEADER,
      version: "3.7.2",
      dbSize: "1",
      dbSizeInUse: "1",
      dbSizeQuota: "0",
      leader: "1",
      raftIndex: "1",
      raftTerm: "1",
      raftAppliedIndex: "1",
      errors: [],
      isLearner: false,
      storageVersion: "3.7.0",
    }),
    range: keySpaceRange([{ key: "/app/cfg", value: "old" }]),
    close: async () => {},
  });
  const provider = servedProvider({}, served({ loadWire: fakeWire(client).loadWire }));
  await provider.connect();
  const built = await provider.buildObjectEdit(VALUE_EDIT);
  if (!built.built) throw new Error(`the writable session did not build the value edit: ${JSON.stringify(built)}`);
  return {
    path: VALUE_EDIT.path,
    kind: VALUE_EDIT.kind,
    partId: VALUE_EDIT.partId,
    strategy: built.strategy,
    unit: built.unit,
    session: built.session,
    revision: built.revision,
    consequences: built.consequences,
  };
}

/** A session of `policy` over the real client on a recorded channel answered from etcd's own captures. */
async function recorded(opening: Opening, policy: OpenPolicy) {
  const wire = recordedEtcdWire();
  const provider = servedProvider({ ...opening, policy }, served({ transport: wire.transport }));
  await provider.connect();
  return { provider, wire };
}

const SOURCES: ReadonlyArray<readonly [string, Opening, OpenPolicy, ReadOnlySource]> = [
  ["a seed", { seedId: "cluster-read" }, READ_ONLY_CONNECTION, "seed"],
  ["the connection's own switch", {}, READ_ONLY_CONNECTION, "connection"],
  ["an execution profile", {}, AGENT_METADATA, "execution-profile"],
];

describe("every etcd write path under every read-only source", () => {
  test.each(SOURCES)(
    "set by %s: the editor, the value edit and maintenance are refused and nothing is sent",
    async (_label, opening, policy, source) => {
      const plan = await writablePlan();
      const { provider, wire } = await recorded(opening, policy);
      const mark = wire.calls.length;
      const sentence = readOnlySentence(source);
      // An execution profile's session answers no editor command at all, before the write policy is asked.
      const editorRefusal =
        source === "execution-profile" ? new RefusedBeforeSendError(AGENT_SURFACE_REFUSED) : new QueryError(sentence);
      const commands = await Promise.all(WRITES.map((text) => rejection(provider.query(text))));
      expect(commands).toEqual(WRITES.map(() => editorRefusal));
      const refusal = { refusal: "privilege", sentence, at: { within: "none" } } as const;
      expect(await provider.buildObjectEdit(VALUE_EDIT)).toEqual({ built: false, refusal });
      expect(await provider.applyObjectEdit(plan)).toEqual({ outcome: "refused", refusal });
      const maintenance = await Promise.all(
        OPERATIONS.map((operation) => rejection(provider.runMaintenance(operation))),
      );
      expect(maintenance).toEqual(OPERATIONS.map(() => new QueryError(sentence)));
      expect(wire.calls.slice(mark)).toEqual([]);
    },
  );

  test("the same write with the mode off is sent, so the refusals above are the mode's", async () => {
    const { provider, wire } = await recorded({}, EDITOR);
    const mark = wire.calls.length;
    const result = await provider.query("del /libredb-evidence/ --prefix");
    expect(result.rowCount).toBeGreaterThan(0);
    expect(wire.calls.slice(mark).map((call) => call.rpc)).toEqual(["KV/DeleteRange"]);
  });
});
