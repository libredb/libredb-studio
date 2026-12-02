/**
 * Facts Weaviate's declaration and register row state, read through the readers core composes from them: its row of
 * each wire-compatibility record, its connection dialog copy and its fence tag. The cases moved out of the shared tests
 * tests/unit/db/compatibility.test.ts, tests/unit/lib/db-ui-config.test.ts and tests/unit/lib/sql/fence-tags.test.ts,
 * each with its title, describe path, inputs and assertions kept, and the register tables and catalog they read
 * copied. The rules over every engine stay in those files. Weaviate's switch removes tests/unit/db/weaviate/ whole and
 * names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { EXTERNAL_DATABASE_TYPES, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { CREDENTIAL_WARNINGS } from "@/lib/db/credential-warnings";
import { getDBConfig, hostUriSchemes, offersSshTunnel, takesConnectionField } from "@/lib/db-ui-config";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import { legacyRegisterTable } from "../../../helpers/legacy-register";

const exposable = legacyRegisterTable("exposable");
const readsFileAccessPosture = legacyRegisterTable("readsFileAccessPosture");
const CATALOG = bundledClientCatalog();

describe("wire-compatibility registry", () => {
  test("the Weaviate row of each record (#1566)", () => {
    expect(SHIPPED_DATABASE_TYPES).toContain("weaviate");
    expect(EXTERNAL_DATABASE_TYPES).toContain("weaviate");
    // As Qdrant's: every console request is a read and the provider keeps the mode; no file to read.
    expect(legacyEngineGrants("weaviate").readOnlyEnforced).toBe(true);
    expect(readsFileAccessPosture.weaviate).toBe(false);
    // As Milvus's and Qdrant's: list_connections and inspect_schema; run_read_query refuses it (no queryReadOnly).
    expect(exposable.weaviate).toBe(true);
  });
});

describe("declared connection-field copy (#1085)", () => {
  test("weaviate declares its port, no Database box, no User field, API key or token, the hints and the Host box addresses (#1566 spec 6.1)", () => {
    const weaviate = getDBConfig("weaviate");
    expect(weaviate).toMatchObject({
      label: "Weaviate",
      color: "text-hue-zinc",
      defaultPort: "8080",
      showConnectionStringToggle: false,
      connectionFields: ["host", "port", "password"],
    });
    expect(offersSshTunnel(CATALOG, "weaviate")).toBe(true);
    expect(takesConnectionField("weaviate", "user")).toBe(false);
    expect(takesConnectionField("weaviate", "database")).toBe(false);
    expect(weaviate.fieldLabels).toEqual({ password: "API key or token" });
    expect(Object.keys(weaviate.fieldHints ?? {})).toEqual(["host", "password"]);
    expect(weaviate.fieldHints?.host).toContain("never Weaviate's gRPC port 50051");
    expect(weaviate.fieldHints?.password).toContain("an SSL mode other than disable");
    expect(hostUriSchemes(getDBConfig("weaviate"))).toEqual(["http", "https"]);
    expect(weaviate.credentialWarnings).toBe(CREDENTIAL_WARNINGS.weaviate);
  });
});

describe("fenceTagEngine", () => {
  test("weaviateapi names weaviate, the agent's name for the only request language weaviate runs", () => {
    expect(fenceTagEngine("weaviateapi", BUNDLED_FENCE_TAGS)).toBe("weaviate");
    expect(isQueryFenceTag("weaviateapi", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("weaviate", BUNDLED_FENCE_TAGS)).toBe("weaviate");
  });
});
