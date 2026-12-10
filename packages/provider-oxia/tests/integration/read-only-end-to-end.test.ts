/**
 * A write never reaches Oxia, and the refusal names the read-only mode while it holds (O1, SB2-9.4, SB2-3.3): a `put`
 * through the console with the mode off and on by the connection, each refused with the record's sentence, and on a
 * session an execution profile opened, refused as every editor command is there; nothing is sent but the open's
 * snapshot read. The served record is reached as Studio's host reaches it.
 *
 * The dialog's fixed Read-only label, which every engine whose granted write reach is `none` shares, is Studio's; the
 * manifest's grant is what the package states.
 */
import { describe, expect, test } from "bun:test";
import type { OpenPolicy } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { writeCommandSentence } from "../../src/cli/commands";
import { QueryError } from "../../src/errors";
import { createFakeOxiaClient } from "../helpers/fake-client";
import {
  AGENT_METADATA,
  EDITOR,
  fakeWire,
  READ_ONLY_CONNECTION,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";

const READ_ONLY_SENTENCE =
  "put writes, and this connection is read-only. Studio's Oxia support also reads only in this version, so turning the mode off would not run it: write with the oxia CLI.";
const READS_ONLY_SENTENCE =
  "put writes, and Studio's Oxia support reads only in this version: write with the oxia CLI.";

async function refusalOf(policy: OpenPolicy, text = "put a b") {
  const fake = createFakeOxiaClient({ order: "hierarchical", records: [{ key: "a" }] });
  const provider = servedProvider({ policy }, served({ loadWire: fakeWire(fake).loadWire }));
  await provider.connect();
  const error = await rejection(provider.query(text));
  return { error, calls: fake.calls.map((call) => call.rpc) };
}

describe("a write through query", () => {
  test("with the mode off: refused, saying Studio's Oxia support reads only", async () => {
    const { error, calls } = await refusalOf(EDITOR);
    expect(error).toBeInstanceOf(QueryError);
    expect((error as QueryError).message).toBe(READS_ONLY_SENTENCE);
    expect(calls).toEqual(["GetShardAssignments"]);
  });

  test("with the connection's mode on: refused, naming the mode", async () => {
    const { error, calls } = await refusalOf(READ_ONLY_CONNECTION);
    expect((error as QueryError).message).toBe(READ_ONLY_SENTENCE);
    expect(calls).toEqual(["GetShardAssignments"]);
  });

  test("on a handle an execution profile opened: refused before the parser, since an agent-mode handle answers no editor command, a write included", async () => {
    const { error, calls } = await refusalOf(AGENT_METADATA);
    expect((error as QueryError).message).toBe(
      "An Oxia handle opened for agent mode answers only the agent's metadata reads, and lists no key or value: key names count as stored values.",
    );
    expect(calls).toEqual(["GetShardAssignments"]);
  });

  test.each(["delete a", "del a", "delete-range a b", "oxia client put a b"])(
    "%s is refused the same way, with nothing sent",
    async (text) => {
      const { error, calls } = await refusalOf(READ_ONLY_CONNECTION, text);
      const verb = text.replace("oxia client ", "").split(" ")[0] as string;
      expect((error as QueryError).message).toBe(writeCommandSentence(verb, true));
      expect(calls).toEqual(["GetShardAssignments"]);
    },
  );

  test("the two sentences are SB2-3.3's", () => {
    expect(writeCommandSentence("put", true)).toBe(READ_ONLY_SENTENCE);
    expect(writeCommandSentence("put", false)).toBe(READS_ONLY_SENTENCE);
  });
});

describe("the dialog's read-only label", () => {
  test("says that an Oxia connection is read-only, with no box to tick (SB2-9.4)", () => {
    expect(manifest.engines[0]?.grants.grants.writeReach).toBe("none");
  });
});
