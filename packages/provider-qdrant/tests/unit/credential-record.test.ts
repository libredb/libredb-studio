/**
 * The Qdrant credential record (vector-family spec 3.12) as the package holds it: the manifest's two credential
 * warnings, and the record's own stage at the open, after Studio resolved the connection, which refuses a read-only
 * seed with no key before any request and refuses nothing for a JWT. The dialog's warning over a key and the seed
 * file's refusal at load are Studio's readers of the manifest's warnings, held by Studio's own tests.
 *
 * Every key and signing secret is made at run time; the record is served as Studio's host reaches it, over a
 * recording transport answering as an open 1.19.1 server with no collection.
 */
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { DatabaseConfigError } from "../../src/errors";
import { EDITOR, type Opening, rejection, servedProvider } from "../helpers/served";
import { okAnswer, recordingQdrantTransport } from "../helpers/transport";

const TEST_PASSWORD = crypto.randomUUID();
const TEST_JWT_SECRET = crypto.randomUUID();

const b64url = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
/** An HS256 JWT minted now from the stand-in secret, as the live harness mints its own from the admin key. */
function mint(claims: Record<string, unknown>): string {
  const head = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(claims)}`;
  return `${head}.${createHmac("sha256", TEST_JWT_SECRET).update(head).digest("base64url")}`;
}

const entries = manifest.engines[0].connection.credentialWarnings;
const jwtEntry = entries.find((entry) => entry.kind === "jwt");
const noSecret = entries.find((entry) => entry.kind === "no-secret");
if (jwtEntry === undefined || noSecret === undefined)
  throw new Error("the qdrant record declares no jwt or no no-secret");

const NO_SECRET_SENTENCE = `Credential warning: ${noSecret.message}`;

describe("the dialog's warning reads the real qdrant record", () => {
  test("the jwt entry warns on no expiry and on manage or absent access, as vector-family spec 3.12 declares", () => {
    expect(jwtEntry).toMatchObject({ kind: "jwt", noExp: true, access: ["m", "absent"] });
  });
});

/** A server that records the request lines it is sent, answering as an open 1.19.1 server with no collection. */
function openServer() {
  return recordingQdrantTransport((_request, line) =>
    line === "GET /"
      ? okAnswer('{"title":"qdrant - vector search engine","version":"1.19.1"}')
      : okAnswer('{"result":{"collections":[]},"status":"ok","time":0.000001}'),
  );
}

/** A read-only seed's open policy: the connection's read-only mode refuses writes, under no execution profile. */
const READ_ONLY_SEED = { ...EDITOR, refuseWrites: true };

function opened(opening: Opening) {
  const wire = openServer();
  return { wire, provider: servedProvider(opening, wire.factory) };
}

describe("connect(): the provider's own stage, after resolution (vector-family spec 3.12)", () => {
  test("a resolved read-only seed with no key is refused before any client exists", async () => {
    const { wire, provider } = opened({ seedId: "vectors", policy: READ_ONLY_SEED });
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toStartWith(NO_SECRET_SENTENCE);
    expect(wire.built).toEqual([]);
    expect(wire.calls).toEqual([]);
  });

  test("a resolved read-only seed with an empty key is refused the same way", async () => {
    const { wire, provider } = opened({ seedId: "vectors", policy: READ_ONLY_SEED, connection: { password: "" } });
    expect(((await rejection(provider.connect())) as Error).message).toStartWith(NO_SECRET_SENTENCE);
    expect(wire.built).toEqual([]);
  });

  test("a user's own connection with no key opens, with exactly GET / and GET /collections", async () => {
    const { wire, provider } = opened({});
    await provider.connect();
    expect(wire.calls.map((call) => call.method)).toEqual(["GET /", "GET /collections"]);
    await provider.disconnect();
  });

  test("a read-only seed holding a key opens", async () => {
    const { wire, provider } = opened({
      seedId: "vectors",
      policy: READ_ONLY_SEED,
      connection: { password: TEST_PASSWORD },
    });
    await provider.connect();
    expect(wire.calls.map((call) => call.method)).toEqual(["GET /", "GET /collections"]);
    await provider.disconnect();
  });

  test("a JWT refuses nothing at the seed: the jwt entry is the dialog's alone", async () => {
    const { wire, provider } = opened({
      seedId: "vectors",
      policy: READ_ONLY_SEED,
      connection: { password: mint({ access: "m" }) },
    });
    await provider.connect();
    expect(wire.calls.map((call) => call.method)).toEqual(["GET /", "GET /collections"]);
    await provider.disconnect();
  });
});
