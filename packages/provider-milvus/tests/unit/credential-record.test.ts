/**
 * The `milvus` credential record (vector-family spec 3.12, E22) at the record's own stage: a read-only seed whose
 * resolved credential is the documented default pair, or no secret, is refused with the manifest's own sentence before
 * any client exists, and one with a user of its own reaches the client. The documented pair is read from the manifest
 * by reference and never written here; the dialog's warning, the seed file's load and the resolver are Studio's.
 */
import { describe, expect, test } from "bun:test";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { DatabaseConfigError } from "../../src/errors";
import { createFakeMilvusClient } from "../helpers/catalog-client";
import { fakeWire, READ_ONLY_CONNECTION, rejection, served, servedProvider } from "../helpers/served";

/** A password made at run time, for a user of its own. */
const TEST_PASSWORD = crypto.randomUUID();

type Warning = { readonly kind: string; readonly user?: string; readonly password?: string; readonly message: string };
const entries = (manifest.engines[0]?.connection.credentialWarnings ?? []) as readonly Warning[];
const pair = entries.find((entry) => entry.kind === "pair");
const noSecret = entries.find((entry) => entry.kind === "no-secret");
if (pair?.user === undefined || pair.password === undefined || noSecret === undefined) {
  throw new Error("the milvus manifest declares no pair or no no-secret");
}
const documented = { user: pair.user, password: pair.password };

const PAIR_SENTENCE = `Credential warning: ${pair.message}`;
const NO_SECRET_SENTENCE = `Credential warning: ${noSecret.message}`;

describe("connect(): the provider's own stage, after resolution", () => {
  /** A read-only seed connection on this machine, so the plaintext rule lets a secret through to the seed stage. */
  function seed(credential: Readonly<Record<string, string>>) {
    const wire = fakeWire(createFakeMilvusClient({ databases: { default: [] } }));
    const provider = servedProvider(
      { connection: credential, seedId: "vectors-read", policy: READ_ONLY_CONNECTION },
      served({ loadWire: wire.loadWire }),
    );
    return { provider, wire };
  }

  test.each([
    ["the pair as user and password", () => documented, PAIR_SENTENCE],
    [
      "the pair as the token user:password",
      () => ({ password: `${documented.user}:${documented.password}` }),
      PAIR_SENTENCE,
    ],
    ["a user with no password", () => ({ user: "reader" }), NO_SECRET_SENTENCE],
    ["no credential at all", () => ({}), NO_SECRET_SENTENCE],
  ])(
    "refuses a resolved read-only seed with %s before any client exists (E22)",
    async (_label, credential, sentence) => {
      const { provider, wire } = seed(credential());
      const error = await rejection(provider.connect());
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toContain(sentence);
      expect(wire.built()).toBe(0);
    },
  );

  test("a read-only seed with a user of its own reaches the client", async () => {
    const { provider, wire } = seed({ user: "reader", password: TEST_PASSWORD });
    await provider.connect();
    expect(wire.built()).toBe(1);
  });
});
