/**
 * Snowflake's seed check, which the function table exports at the manifest's seed check slot: the open's checks
 * before any socket, made on a seed entry as the SDK hands it, a field Studio resolves only after the load skipped,
 * and the two secrets read by whether the entry writes them not blank. The legacy load check's cases
 * (`snowflakeLoadRefusals`, src/lib/db/providers/sql/snowflake/connection-string.ts at fd6431523), each over the SDK's
 * entry in place of the core seed's fields.
 */
import { describe, expect, test } from "bun:test";
import { defineProvider, type SeedCheckEntry } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { checkSnowflakeAccount, SNOWFLAKE_FIELD_SENTENCES } from "../../src/account-host";
import { readSettings, SNOWFLAKE_FUNCTIONS, snowflakeSeedCheck } from "../../src/connection";
import { pasteReader } from "../../src/paste";
import { snowflakeProviderImpl } from "../../src/provider";
import { snowflakeProductionDeps } from "../../src/transport";

/** A seed entry that passes every check: a key pair under the default method, the key written. */
function entry(
  fields: Record<string, unknown> = {},
  unjudged: readonly string[] = [],
  nonBlankSecrets: readonly string[] = ["privateKey"],
): SeedCheckEntry {
  return {
    fields: { host: "myorg-myacct", user: "studio_svc", role: "STUDIO_RO", ...fields },
    unjudged,
    nonBlankSecrets,
  };
}

const refusedFields = (found: ReturnType<typeof snowflakeSeedCheck>) => found.map((refusal) => refusal.field);

describe("the seed check", () => {
  test("a complete key-pair entry and a complete token entry are refused nothing", () => {
    expect(snowflakeSeedCheck(entry())).toEqual([]);
    expect(snowflakeSeedCheck(entry({ authMethod: "pat" }, [], ["password"]))).toEqual([]);
  });

  test("an account the open refuses is refused at host with the open's own sentence", () => {
    const host = "jdbc:snowflake://myorg-myacct.snowflakecomputing.com";
    const reading = checkSnowflakeAccount(host);
    if (reading.ok) throw new Error("expected the account to be refused");
    expect(snowflakeSeedCheck(entry({ host }))).toEqual([{ field: "host", sentence: reading.refusal }]);
  });

  test("an absent account is refused as an empty one", () => {
    expect(snowflakeSeedCheck(entry({ host: undefined }))).toEqual([
      { field: "host", sentence: SNOWFLAKE_FIELD_SENTENCES.accountEmpty },
    ]);
  });

  test("a blank user and a blank role are refused, each at its field", () => {
    expect(snowflakeSeedCheck(entry({ user: " ", role: "" }))).toEqual([
      { field: "user", sentence: SNOWFLAKE_FIELD_SENTENCES.userEmpty },
      { field: "role", sentence: SNOWFLAKE_FIELD_SENTENCES.roleEmpty },
    ]);
  });

  test("an unknown method is refused at authMethod, and no credential is asked for", () => {
    expect(snowflakeSeedCheck(entry({ authMethod: "password" }, [], []))).toEqual([
      { field: "authMethod", sentence: SNOWFLAKE_FIELD_SENTENCES.method },
    ]);
  });

  test("the credential the method needs is refused where the entry writes it blank or not at all", () => {
    expect(snowflakeSeedCheck(entry({}, [], []))).toEqual([
      { field: "privateKey", sentence: SNOWFLAKE_FIELD_SENTENCES.keyEmpty },
    ]);
    expect(snowflakeSeedCheck(entry({ authMethod: "keypair" }, [], ["password"]))).toEqual([
      { field: "privateKey", sentence: SNOWFLAKE_FIELD_SENTENCES.keyEmpty },
    ]);
    expect(snowflakeSeedCheck(entry({ authMethod: "pat" }, [], ["privateKey"]))).toEqual([
      { field: "password", sentence: SNOWFLAKE_FIELD_SENTENCES.tokenEmpty },
    ]);
  });

  test("a field Studio resolves after the load is not judged", () => {
    const fields = { host: undefined, user: undefined, role: undefined, authMethod: undefined };
    expect(snowflakeSeedCheck(entry(fields, ["host", "user", "role", "authMethod"], []))).toEqual([]);
  });

  test("the refusals come in the open's order: the account, the user, the method or its credential, the role", () => {
    const found = snowflakeSeedCheck(entry({ host: "", user: "", role: "" }, [], []));
    expect(refusedFields(found)).toEqual(["host", "user", "privateKey", "role"]);
  });

  test("the function table names the seed check and the paste reader under the slots' names, and the record takes them", () => {
    expect(manifest.engines[0].connection.connectionString.seedCheck).toBe("seedCheck");
    expect(manifest.engines[0].connection.connectionString.paste?.reader).toBe("pasteReader");
    expect(SNOWFLAKE_FUNCTIONS.snowflake.seedCheck).toBe(snowflakeSeedCheck);
    expect(SNOWFLAKE_FUNCTIONS.snowflake.pasteReader).toBe(pasteReader);
    const record = defineProvider(manifest, snowflakeProviderImpl(snowflakeProductionDeps()), SNOWFLAKE_FUNCTIONS);
    expect(record.functions?.snowflake?.seedCheck).toBeDefined();
    expect(record.functions?.snowflake?.pasteReader).toBeDefined();
  });
});

describe("the open's reading of the fields", () => {
  test("the user and the role are read without the whitespace around them, and the method defaults to the key pair", () => {
    const settings = readSettings({ host: "myorg-myacct", user: " studio_svc ", role: "STUDIO_RO\t", privateKey: "k" });
    expect([settings.user, settings.role, settings.method]).toEqual(["studio_svc", "STUDIO_RO", "keypair"]);
    expect(settings.endpoint.host).toBe("myorg-myacct.snowflakecomputing.com");
  });
});
