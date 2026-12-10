/**
 * The `influxdb` and `influxdb3` credential records (InfluxDB spec E12, SPEC-delivery A.9) as the package holds them:
 * each engine's manifest states one `no-secret` entry, worded by what the server does, and the options' seed stage
 * refuses a read-only seed with no secret by that entry's words before any client exists. The dialog's warning and the
 * seed file's refusal at load are Studio's readers of the manifest's warnings, held by Studio's own tests; the refusal
 * inside the open is the record's, held through the served record by influxql-provider.test.ts.
 */
import { describe, expect, test } from "bun:test";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { buildInfluxConnectionOptions, type InfluxType } from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/kinds";

// A stand-in made at run time: a credential in a test is never a literal.
const TEST_PASSWORD = crypto.randomUUID();
const TYPES: InfluxType[] = ["influxdb", "influxdb3"];

/** Each engine's credential warnings, as its manifest states them. */
function recordOf(type: InfluxType): readonly { readonly kind: string; readonly message: string }[] {
  const engine = manifest.engines.find((candidate) => candidate.id === type);
  if (engine === undefined) throw new Error(`The manifest declares no engine ${type}`);
  return engine.connection.credentialWarnings;
}

const MESSAGE: Readonly<Record<InfluxType, string>> = {
  influxdb:
    "An InfluxDB 1.x server with authentication off, its default, and an InfluxDB 3 server started with --without-auth accept any credential or none, so a read-only seed without a password or token promises a boundary the server does not keep.",
  influxdb3:
    "An InfluxDB 3 server started with --without-auth accepts any token or none, so a read-only seed without a token promises a boundary the server does not keep.",
};

const SEED_REFUSED =
  "This read-only seed connection is refused with this credential, because the mode would promise a boundary the server does not keep; nothing was sent.";

/** A resolved read-only seed: the connection's read-only mode refuses writes and it came from the seed `metrics`. */
const seedOptions = (type: InfluxType, connection: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
  buildInfluxConnectionOptions({
    engine: type,
    connection: { host: "127.0.0.1", ...connection } as never,
    seedId: "metrics",
    refuseWrites: true,
    ...overrides,
  });

describe.each(TYPES)("the %s record", (type) => {
  const sentence = `Credential warning: ${MESSAGE[type]}`;

  test("holds exactly one no-secret entry, in the words of SPEC-delivery A.9", () => {
    expect(recordOf(type)).toEqual([{ kind: "no-secret", message: MESSAGE[type] }]);
  });

  test("its wording names what the server does and the boundary it does not keep", () => {
    const message = recordOf(type)[0]?.message ?? "";
    expect(message).toContain("--without-auth");
    expect(message).toContain("accept");
    expect(message).toEndWith("promises a boundary the server does not keep.");
  });

  test("a read-only seed with no password, or an empty one, is refused; one holding a secret is not", () => {
    for (const connection of [{}, { password: "" }]) {
      expect(() => seedOptions(type, connection)).toThrow(`${sentence} ${SEED_REFUSED}`);
    }
    expect(seedOptions(type, { password: TEST_PASSWORD }).readOnlySeed).toBe(true);
  });

  test("the options' seed stage refuses a resolved read-only seed with no secret, before any client exists", () => {
    for (const connection of [{}, { password: "" }]) {
      expect(() => seedOptions(type, connection)).toThrow(DatabaseConfigError);
      expect(() => seedOptions(type, connection)).toThrow(sentence);
    }
    expect(seedOptions(type, { password: TEST_PASSWORD }).readOnlySeed).toBe(true);
    // The same connection as a user's own, or as a seed that is not read-only, opens with no secret.
    expect(seedOptions(type, {}, { seedId: undefined }).readOnlySeed).toBe(false);
    expect(seedOptions(type, {}, { refuseWrites: false }).readOnlySeed).toBe(false);
  });
});

describe("the InfluxDB 1.x credential warning", () => {
  test("the record declares a no-secret warning", () => {
    expect(recordOf("influxdb").find((entry) => entry.kind === "no-secret")).toBeDefined();
  });
});

describe("the InfluxDB 3 credential warning", () => {
  test("the record declares a no-secret warning", () => {
    expect(recordOf("influxdb3").find((entry) => entry.kind === "no-secret")).toBeDefined();
  });
});
