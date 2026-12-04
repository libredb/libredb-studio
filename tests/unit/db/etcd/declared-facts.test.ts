/**
 * etcd's fence tag, tab type and editor language: describe "fenceTagEngine" > "etcdctl names etcd, the agent's name for
 * the only command language etcd runs", moved out of the shared test tests/unit/lib/sql/fence-tags.test.ts with its
 * title, describe path, inputs and assertions kept, and the bundled fence tags it reads; describe "resolveTabType" >
 * "etcd gets an etcd tab, not the MongoDB one its queryLanguage json would give (#1089)" and describe
 * "editorLanguageForTabType" > "an etcd tab renders in the etcd language this repository registers over the provider's
 * lexer (#1089)", moved out of the shared test tests/unit/editor/tab-language.test.ts the same way, with the `makeCaps`
 * they read copied. The rules over every engine stay in those files: "a canonical type-id names its own engine" over
 * every legacy engine, the shell tags' control on the first legacy engine read at run time, and the other languages'
 * aliases; the tab type's dialect rung and its editor language on the LibreDB, S3 and Firestore titles.
 *
 * etcd's field hints: describe "db-ui-config" > "etcd declares the field hints of #1089 6.1, one connection per cluster
 * and no connection string", moved out of the shared test tests/unit/lib/db-ui-config.test.ts with its title, describe
 * path, inputs and assertions kept, and the `CATALOG` it reads copied; the rules over every engine's form stay in that
 * file on the db2 and neo4j titles. etcd's declaration: the assertions of the shared title "the authored members are
 * the catalog's, ..." of tests/unit/db/engine-declarations.test.ts that read etcd's guarded write reach, its safeguards
 * and its seed check, held here under describe "etcd's declaration" with the `declared` and `authored` they read
 * copied, beside etcd's register row's write reach from tests/unit/db/claim-grants.test.ts; the shared title keeps its
 * rule on the other declarations, and a guarded reach with gated write paths is held there and in
 * tests/unit/db/engine-catalog.test.ts on planted declarations. etcd's switch removes tests/unit/db/etcd/ whole and
 * names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getDBConfig, offersSshTunnel } from "@/lib/db-ui-config";
import type { ProviderCapabilities } from "@/lib/db/types";
import { editorLanguageForTabType, resolveTabType } from "@/lib/editor/tab-language";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import type { DatabaseType } from "@/lib/types";
import type { BundledDeclaration } from "../../../../scripts/generate-engine-catalog";
import {
  type AuthoredMembers,
  authoredMembersOf,
  ENGINE_DECLARATIONS_DIRECTORY,
} from "../../../../scripts/generate-engine-declarations";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import { legacyRegisterTable } from "../../../helpers/legacy-register";

/** The browser's copy of the bundled catalog, the one GET /api/engines answers with nothing installed. */
const CATALOG = bundledClientCatalog();

const ROOT = path.resolve(import.meta.dir, "../../../..");
const DIRECTORY = path.join(ROOT, ENGINE_DECLARATIONS_DIRECTORY);

/** The committed declaration of one type-id, parsed. */
function declared(type: DatabaseType): BundledDeclaration {
  return JSON.parse(readFileSync(path.join(DIRECTORY, `${type}.json`), "utf8")) as BundledDeclaration;
}

/** The authored members of one type-id's committed declaration, the generator's source for them. */
function authored(type: DatabaseType): AuthoredMembers {
  return authoredMembersOf(declared(type), `${type}.json`);
}

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    schemaRefreshPattern: "CREATE|ALTER|DROP",
    defaultPort: 5432,
    ...overrides,
  } as ProviderCapabilities;
}

describe("fenceTagEngine", () => {
  test("etcdctl names etcd, the agent's name for the only command language etcd runs", () => {
    expect(fenceTagEngine("etcdctl", BUNDLED_FENCE_TAGS)).toBe("etcd");
    expect(isQueryFenceTag("etcdctl", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("etcd", BUNDLED_FENCE_TAGS)).toBe("etcd");
  });
});

describe("resolveTabType", () => {
  test("etcd gets an etcd tab, not the MongoDB one its queryLanguage json would give (#1089)", () => {
    // An etcdctl command line is no MongoDB document either, so the dialect rung sits above the json rung.
    expect(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "etcd" }))).toBe("etcd");
    // The control: the same declaration with the dialect removed is MongoDB's.
    expect(resolveTabType(makeCaps({ queryLanguage: "json" }))).toBe("mongodb");
  });
});

describe("editorLanguageForTabType", () => {
  test("an etcd tab renders in the etcd language this repository registers over the provider's lexer (#1089)", () => {
    expect(editorLanguageForTabType(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "etcd" })))).toBe(
      "etcd",
    );
  });
});

describe("db-ui-config", () => {
  test("etcd declares the field hints of #1089 6.1, one connection per cluster and no connection string", () => {
    const etcd = getDBConfig("etcd");
    expect(etcd).toMatchObject({
      label: "etcd",
      defaultPort: "2379",
      showConnectionStringToggle: false,
      connectionFields: ["host", "port", "user", "password"],
    });
    expect(offersSshTunnel(CATALOG, "etcd")).toBe(true);
    expect(etcd.fieldHints).toEqual({
      host: "A name or address only. For etcdctl's --endpoints=https://10.0.0.5:2379, type 10.0.0.5 here, 2379 in Port, and choose an SSL mode under SSL / TLS.",
      user: "Leave User and Password empty to sign in with the client certificate under SSL / TLS (shown in verify-ca and verify-full): etcd uses its Common Name as the user when the server runs with --client-cert-auth. When both are set, etcd uses the password.",
      password:
        "etcd receives the password, then a token on every call, so a password needs an SSL mode other than disable, with or without an SSH tunnel.",
    });
    expect(etcd.fieldLabels).toBeUndefined();
  });
});

describe("etcd's declaration", () => {
  test("etcd's declaration requests a guarded write reach with gated write paths, and names a seed check", () => {
    // The policy segment requests guarded, the summary of its authored write paths, and Studio's register row grants
    // it; the safeguards are authored, so the committed declaration is its own source for them.
    expect(authored("etcd").policy.writeReach).toBe("guarded");
    expect(legacyRegisterTable("writeReach").etcd).toBe("guarded");
    expect(authored("etcd").safeguards).toEqual(declared("etcd").safeguards);
    expect(Object.values(declared("etcd").safeguards.writePaths).map((path) => path.reach)).toEqual([
      "gated",
      "gated",
      "gated",
      "absent",
    ]);
    expect(authored("etcd").connection.connectionString.seedCheck).toBe("seedCheck");
  });
});
