/**
 * A governed row of a provider package's engine whose package declares a seed check (docs/providers/CONTRACT.md, clause
 * M-11): admission validates the merged record by the engine's seed schema, so the package's check runs on Studio's
 * server at every load, as it runs for an operator's seed file read in literal mode. The check is package code handed
 * a governed credential's record, so this file holds what it is handed and what its answer may carry out: it reads the
 * non-secret fields and only the names of the secrets that are set, and a refusal or a failure skips the row with a
 * path and a code, never the check's sentence.
 *
 * The planted engine is `acmegov` (tests/helpers/governance/planted-engine.ts), its manifest naming the seed check of
 * tests/helpers/planted-seed-checks.ts.
 */
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ProviderFunction, SeedCheckEntry } from "@libredb/provider-sdk/calls";
import { admitConnectionRows, type AdmissionResult, type ConnectionRow } from "@/lib/governance/admission";
import { x25519PrivateKey } from "@/lib/governance/hpke";
import { type Keyring, openSealedSecret } from "@/lib/governance/lsb1";
import { logger } from "@/lib/logger";
import { removeKeyringFiles, testKey } from "../../../helpers/governance/keyring-file";
import { sealSecret } from "../../../helpers/governance/lsb1-seal";
import { GOVERNED_ENGINE, governedCatalog } from "../../../helpers/governance/planted-engine";
import { withCatalog } from "../../../helpers/package-catalog";
import { counting } from "../../../helpers/planted-request-readers";
import {
  admitting,
  namingSeedCheck,
  PLANTED_SEED_CHECK,
  refusing,
  throwing,
} from "../../../helpers/planted-seed-checks";

const KEY = testKey();
const KEYRING: Keyring = new Map([[KEY.kid, x25519PrivateKey(KEY.raw)]]);

const ID = "orders";
const DEFINITION = { host: "db.example.internal", port: 5432, database: "orders" };

afterAll(() => {
  removeKeyringFiles();
});

let errors: ReturnType<typeof spyOn>;
beforeEach(() => {
  errors?.mockRestore();
  // A check that fails is logged by engine, slot and kind; the case reads the line.
  errors = spyOn(logger, "error").mockImplementation(() => undefined);
});

/** A row of `acmegov` with a read credential and a write credential, each sealed for the row's own binding. */
function governedRow(read: Readonly<Record<string, string>>, write: Readonly<Record<string, string>>): ConnectionRow {
  const sealed = (level: "read" | "write", secret: Readonly<Record<string, string>>) =>
    sealSecret(KEY.publicKey, { connectionId: ID, level, engine: GOVERNED_ENGINE, definition: DEFINITION }, secret);
  return {
    connection_id: ID,
    name: "Orders",
    engine: GOVERNED_ENGINE,
    environment: "production",
    group_name: null,
    color: null,
    definition: DEFINITION,
    read_secret: sealed("read", read),
    write_secret: sealed("write", write),
    mcp_enabled: false,
    updated_at: new Date("2026-10-14T12:00:00.000Z"),
  };
}

/** Admits `row` with `acmegov` served, its package's seed check being `check`. */
function admitUnder(check: ProviderFunction, row: ConnectionRow): Promise<AdmissionResult> {
  const catalog = governedCatalog([
    {
      id: GOVERNED_ENGINE,
      edit: namingSeedCheck,
      functions: { [GOVERNED_ENGINE]: { [PLANTED_SEED_CHECK]: check } },
    },
  ]);
  return withCatalog(catalog, () =>
    admitConnectionRows([row], {
      allowedEngines: [GOVERNED_ENGINE],
      openSecret: (envelope, binding) => openSealedSecret(KEYRING, envelope, binding),
    }),
  );
}

describe("a governed row's seed check", () => {
  test("a governed row's seed check is handed no secret value, and its refusal skips the row with a path and a code only", async () => {
    const read = { user: "reader", password: `example-only-${randomUUID()}` };
    const write = { user: "writer", password: `example-only-${randomUUID()}` };
    const secrets = [read.password, write.password];

    // A check that admits: the row is admitted at both levels, and the check was handed each level's record once,
    // with its non-secret fields as written and only the name of its password.
    const counted = counting(admitting as ProviderFunction);
    const admitted = await admitUnder(counted.reader as ProviderFunction, governedRow(read, write));
    expect(admitted.skipped).toEqual([]);
    expect(admitted.admitted.map((connection) => [connection.read.password, connection.write?.password])).toEqual([
      secrets,
    ]);
    const handed = counted.calls.map((call) => call.args[0] as SeedCheckEntry);
    expect(handed.map((entry) => [(entry.fields as Record<string, unknown>).user, entry.nonBlankSecrets])).toEqual([
      ["reader", ["password"]],
      ["writer", ["password"]],
    ]);
    for (const entry of handed) {
      expect(entry.fields).toMatchObject({ host: "db.example.internal", port: 5432, database: "orders" });
      expect(entry.fields).not.toHaveProperty("password");
    }
    for (const secret of secrets) expect(JSON.stringify(counted.calls)).not.toContain(secret);

    // A check that refuses the host: the row is skipped at the host, at the read level, and the skip carries neither
    // the check's sentence nor a value.
    const sentence = `Enter the host as a name the Acme engine resolves ${randomUUID()}.`;
    const refused = await admitUnder(
      refusing({ field: "host", sentence }) as ProviderFunction,
      governedRow(read, write),
    );
    expect(refused.admitted).toEqual([]);
    expect(refused.skipped).toEqual([
      { item: { kind: "connection", id: ID, level: "read", path: "host", code: "DEFINITION_INVALID" } },
    ]);
    const refusedText = JSON.stringify(refused.skipped);
    for (const text of [sentence, "db.example.internal", ...secrets]) expect(refusedText).not.toContain(text);

    // A check that fails: the row is skipped as the seed load refuses an entry it cannot check, at its type, and the
    // log line names the engine, the slot and the failure's kind, never what the check threw or a secret.
    const thrown = `example-only-${randomUUID()}`;
    const failed = await admitUnder(throwing(new Error(thrown)) as ProviderFunction, governedRow(read, write));
    expect(failed.admitted).toEqual([]);
    expect(failed.skipped).toEqual([
      { item: { kind: "connection", id: ID, level: "read", path: "type", code: "DEFINITION_INVALID" } },
    ]);
    expect(errors).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify([failed.skipped, errors.mock.calls]);
    for (const text of [thrown, ...secrets]) expect(logged).not.toContain(text);
  });
});
