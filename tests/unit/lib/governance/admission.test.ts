/**
 * Row admission under governance (docs/GOVERNANCE.md#row-admission-and-skip-codes): which rows of `connections_v1`
 * Studio serves, and why it skips the rest.
 *
 * Every case seals real `lsb1` envelopes with the test sealer and opens them with Studio's own opener, so an admitted
 * row also proves that admission bound each envelope to its own row: connection id, level, engine and the definition
 * exactly as the governance source returned it. A skip is checked against the shape the manifest publishes for the
 * heartbeat, `{kind, id, level?, path?, code}`, which names the row, the level and the field and never a value.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseGrantRegister } from "@libredb/grant-register";
import { z } from "zod";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import {
  forgetServerCatalog,
  installServerCatalog,
  serverCatalogInstalled,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import {
  type AdmissionOptions,
  type AdmissionResult,
  admitConnectionRows,
  type ConnectionRow,
  type SkippedItem,
} from "@/lib/governance/admission";
import { x25519PrivateKey } from "@/lib/governance/hpke";
import { type Keyring, openSealedSecret, type SecretBinding } from "@/lib/governance/lsb1";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { removeKeyringFiles, testKey } from "../../../helpers/governance/keyring-file";
import { sealSecret } from "../../../helpers/governance/lsb1-seal";
import { OUTSIDE_THE_UNION } from "../../../helpers/outside-the-union";
import { legacyRegisterTable } from "../../../helpers/legacy-register";
import { censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds } from "../../../helpers/shipped-engines";
import { admittedFor, admittedManifest, packageRow, withLoosestClaims } from "../../../helpers/package-catalog";

const ROOT = path.resolve(import.meta.dir, "../../../..");

interface Manifest {
  readonly definitionAllowlist: readonly { readonly path: string; readonly domain: Record<string, unknown> }[];
  readonly heartbeat: { readonly skipped: { readonly schema: Record<string, unknown> } };
}

/** The published manifest, which a control plane builds its connection form and its heartbeat reader from. */
const MANIFEST = JSON.parse(
  readFileSync(path.join(ROOT, "tests/fixtures/governance/contract-v1.json"), "utf8"),
) as Manifest;

/** The heartbeat's `skipped` column as the manifest publishes it, a JSON Schema. */
const SKIPPED_SHAPE = z.fromJSONSchema(MANIFEST.heartbeat.skipped.schema);

const KEY = testKey();
const KEYRING: Keyring = new Map([[KEY.kid, x25519PrivateKey(KEY.raw)]]);

/** Every binding admission asked to open, in order, so a case can tell which envelopes it tried. */
const opened: SecretBinding[] = [];

const OPTIONS: AdmissionOptions = {
  allowedEngines: ["postgres"],
  openSecret: (envelope, binding) => {
    opened.push(binding);
    return openSealedSecret(KEYRING, envelope, binding);
  },
};

const admit = (rows: readonly ConnectionRow[], options: Partial<AdmissionOptions> = {}): AdmissionResult =>
  admitConnectionRows(rows, { ...OPTIONS, ...options });

/** The heartbeat items of a result's skips. */
const itemsOf = (result: AdmissionResult) => result.skipped.map((skip) => skip.item);

const ID = "3f6c2a91-0d4e-4b7a-9e15-c8a2f7d64b03";
const DEFINITION = { host: "db.example.internal", port: 5432, database: "orders" };
const READ = { user: "reader", password: "example-only-read-password" };

const bindingOf = (
  connectionId: string,
  level: "read" | "write",
  engine = "postgres",
  definition: Readonly<Record<string, unknown>> = DEFINITION,
): SecretBinding => ({ connectionId, level, engine, definition });

interface RowOptions {
  readonly id?: string;
  readonly engine?: string;
  readonly definition?: Readonly<Record<string, unknown>>;
  /** The credential sealed into `read_secret` for the row's own binding. */
  readonly read?: Readonly<Record<string, unknown>>;
  /** The credential sealed into `write_secret` for the row's own binding; without one the column is NULL. */
  readonly write?: Readonly<Record<string, unknown>>;
  /** Columns as the governance source returns them, applied last; a secret given here is not sealed. */
  readonly columns?: Readonly<Record<string, unknown>>;
}

/** A `connections_v1` row with every column the snapshot reads. */
function connectionRow(options: RowOptions = {}): ConnectionRow {
  const id = options.id ?? ID;
  const engine = options.engine ?? "postgres";
  const definition = options.definition ?? DEFINITION;
  const columns = options.columns ?? {};
  const sealed = (level: "read" | "write", secret: Readonly<Record<string, unknown>>) =>
    sealSecret(KEY.publicKey, bindingOf(id, level, engine, definition), secret);
  return {
    connection_id: id,
    name: "Orders",
    engine,
    environment: "production",
    group_name: "Sales",
    color: "#1f6feb",
    definition,
    read_secret: "read_secret" in columns ? undefined : sealed("read", options.read ?? READ),
    write_secret: "write_secret" in columns || options.write === undefined ? null : sealed("write", options.write),
    mcp_enabled: false,
    updated_at: new Date("2026-10-14T12:00:00.000Z"),
    ...columns,
  };
}

/** The skip item of a row skipped for `code`, with the level and path given. */
const skipItem = (
  id: string,
  code: SkippedItem["code"],
  at: { readonly level?: SkippedItem["level"]; readonly path?: string } = {},
): SkippedItem => ({
  kind: "connection",
  id,
  ...at,
  code,
});

beforeEach(() => {
  opened.length = 0;
});

afterAll(() => {
  removeKeyringFiles();
});

describe("admitConnectionRows", () => {
  // Each case of this file that needs a row of an admitted networked engine was dropped with PostgreSQL's move into
  // its provider package (#3177): governance admits no provider package engine (backlog PP123), and no networked
  // legacy engine is left free to stand in. Its refusal cases that need no admitted engine are kept.

  test("a row whose engine names no provider is PROVIDER_UNKNOWN, never ENGINE_UNSUPPORTED, before any envelope is opened, whatever GOVERNANCE_ALLOWED_ENGINES names", () => {
    const rows: readonly (readonly [string, unknown])[] = [["a typo of a type id", "postgress"], ...OUTSIDE_THE_UNION];
    const allowedEngines = [...OPTIONS.allowedEngines, "postgress", "acmefoo", "constructor"];
    for (const [label, engine] of rows) {
      opened.length = 0;
      const result = admit([connectionRow({ columns: { engine } })], { allowedEngines });
      expect([label, result.admitted, itemsOf(result)]).toEqual([label, [], [skipItem(ID, "PROVIDER_UNKNOWN")]]);
      expect([label, SKIPPED_SHAPE.safeParse(itemsOf(result)).success]).toEqual([label, true]);
      expect([label, opened]).toEqual([label, []]);
    }
  });

  test("every engine that opens a local file stays ENGINE_UNSUPPORTED, named in GOVERNANCE_ALLOWED_ENGINES or not", () => {
    const opensLocalFile = legacyRegisterTable("opensLocalFile");
    const files = SHIPPED_DATABASE_TYPES.filter((type) => opensLocalFile[type]);
    const stated = legacyEngineIds().filter((id) => censusOf(id).opensLocalFile);
    expect(stated.length).toBeGreaterThan(0);
    expect([...files].sort()).toEqual([...stated].sort());
    for (const allowedEngines of [OPTIONS.allowedEngines, [...OPTIONS.allowedEngines, ...files]]) {
      const result = admit(
        files.map((engine) => connectionRow({ id: engine, engine, definition: { database: `/srv/orders.${engine}` } })),
        { allowedEngines },
      );
      expect(itemsOf(result)).toEqual(files.map((engine) => skipItem(engine, "ENGINE_UNSUPPORTED")));
    }
    expect(opened).toEqual([]);
  });

  test("a package engine's row is skipped as PROVIDER_UNKNOWN whatever its register row grants", () => {
    // The loosest claims but a server level without a database, which admission reads true where either the request or
    // the row is.
    const manifest = admittedManifest("acmegoverned", (engine) => {
      withLoosestClaims(engine);
      engine.connection.serverLevelWithoutDatabase = false;
    });
    const pkg = admittedFor("acme-governed", manifest);
    const row = packageRow(pkg, "acmegoverned", {
      exposable: true,
      agentCredentialRequired: false,
      readRootsRequired: false,
      opensLocalFile: false,
      serverLevelWithoutDatabase: false,
    });
    installServerCatalog(composeServerCatalog([pkg], [], parseGrantRegister([row], LEGACY_ENGINE_IDS)));
    try {
      // Vacuity: the engine is served, and its row grants what governance would read.
      const grants = servedEngineRecord("acmegoverned").grants;
      expect([grants.exposable, grants.opensLocalFile, grants.serverLevelAtAdmission]).toEqual([true, false, false]);
      const result = admit([connectionRow({ engine: "acmegoverned", columns: { mcp_enabled: true } })], {
        allowedEngines: [...OPTIONS.allowedEngines, "acmegoverned"],
      });
      expect([result.admitted, itemsOf(result)]).toEqual([[], [skipItem(ID, "PROVIDER_UNKNOWN")]]);
      expect(opened).toEqual([]);
    } finally {
      forgetServerCatalog();
    }
    expect(serverCatalogInstalled()).toBe(false);
  });
});
