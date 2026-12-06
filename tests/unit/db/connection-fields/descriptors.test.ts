/**
 * The connection-field descriptors (src/lib/db/connection-fields.ts) and the layout the connection dialog draws from
 * them (src/lib/db/connection-field-layout.ts): every field is described once, as data, and the dialog's body is the
 * engine's declared fields mapped through those descriptors, in the engine's order, with the engine-agnostic rows
 * (the address row, the login row and the API-key pair) placed by rule rather than by engine.
 */
import { describe, expect, test } from "bun:test";
import { CONNECTION_FORM, type ConnectionFormSpec } from "@/lib/db/connection-form";
import {
  BODY_CONNECTION_FIELDS,
  CONNECTION_FIELD_DESCRIPTORS,
  CONNECTION_FIELD_GROUPS,
  CONNECTION_FIELDS,
  type ConnectionField,
  initialFieldValues,
  savedFieldValue,
  savedFieldValues,
} from "@/lib/db/connection-fields";
import { connectionFormLayout, type ConnectionFormSlot } from "@/lib/db/connection-field-layout";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { BUNDLED_DECLARED_FIELDS } from "@/lib/db/engine-catalog/connection.generated";
import { engineConnectionForm } from "@/lib/db-ui-config";
import { publishedPackageEngineDeclarations } from "../../../helpers/published-engines";
import { DECLARING_ENGINE, declaredFieldsCatalog } from "../../../helpers/planted-declared-fields";
import { plantedClientCatalog, publishedClientCatalog } from "../../../helpers/planted-client-catalog";
import { legacyRows } from "../../../helpers/legacy-rows";

/** PostgreSQL's connection form, as the browser composes it from its provider package's catalog entry (#3177). */
const POSTGRES_FORM = engineConnectionForm(publishedClientCatalog(), "postgres");

/**
 * Every core field a published engine takes: the bundled declarations' and the listed provider packages' manifests',
 * since a packaged engine's dialog draws its core fields through the same descriptors, and a field a package engine
 * declares for itself through the descriptor its declaration composes.
 */
const EVERY_DECLARED_FIELD = [
  ...new Set([
    // A bundled engine's fields, but each it declares for itself, which no core descriptor describes.
    ...Object.entries(legacyRows(CONNECTION_FIELDS)).flatMap(([id, fields]) => {
      const declared = new Set(legacyRows(BUNDLED_DECLARED_FIELDS)[id as BundledEngineId].map(({ name }) => name));
      return fields.filter((field) => !declared.has(field));
    }),
    // A package engine's fields, but each it declares for itself, which no core descriptor describes.
    ...publishedPackageEngineDeclarations().flatMap((engine) => {
      const { fields, declaredFields } = engine.connection as {
        fields: readonly string[];
        declaredFields: readonly { name: string }[];
      };
      const declared = new Set(declaredFields.map(({ name }) => name));
      return fields.filter((field) => !declared.has(field));
    }),
  ]),
].sort();

/** A slot as one short word, so a whole body reads as one line in a failure. */
function word(slot: ConnectionFormSlot): string {
  if (slot.kind === "address") return "address";
  if (slot.kind === "group") return `${slot.group}(${slot.fields.join(",")})`;
  return slot.field;
}

function bodyOf(type: BundledEngineId, values: Partial<Record<ConnectionField, string>> = {}): string[] {
  return connectionFormLayout(legacyRows(CONNECTION_FORM)[type], values).body.map(word);
}

/** A form entry with only the given fields, for the rules no shipped engine exercises. */
function spec(
  connectionFields: readonly ConnectionField[],
  extra: Partial<ConnectionFormSpec> = {},
): ConnectionFormSpec {
  return {
    label: "Probe",
    defaultPort: "",
    showConnectionStringToggle: false,
    tlsModes: [],
    connectionFields,
    ...extra,
  };
}

describe("the descriptor registry", () => {
  test("describes exactly the fields some engine declares", () => {
    expect(Object.keys(CONNECTION_FIELD_DESCRIPTORS).sort()).toEqual(EVERY_DECLARED_FIELD);
  });

  test("gives every field the renderer draws a label of the dialog's own", () => {
    for (const [field, descriptor] of Object.entries(CONNECTION_FIELD_DESCRIPTORS)) {
      if (descriptor.slot !== "body") continue;
      expect({ field, label: descriptor.label.trim() !== "" }).toEqual({ field, label: true });
    }
  });

  test("puts a field in a group only where that group is declared", () => {
    for (const descriptor of Object.values(CONNECTION_FIELD_DESCRIPTORS)) {
      if (descriptor.slot !== "body" || descriptor.group === undefined) continue;
      expect(Object.keys(CONNECTION_FIELD_GROUPS)).toContain(descriptor.group);
    }
  });

  test("leaves the address, the connection string and the cleartext consent to the dialog's own layout", () => {
    expect(CONNECTION_FIELD_DESCRIPTORS.host.slot).toBe("address");
    expect(CONNECTION_FIELD_DESCRIPTORS.port.slot).toBe("address");
    expect(CONNECTION_FIELD_DESCRIPTORS.connectionString.slot).toBe("uri");
    expect(CONNECTION_FIELD_DESCRIPTORS.allowInsecureAuth.slot).toBe("consent");
  });
});

describe("what a field's descriptor says about its value", () => {
  test("lists every field the renderer draws, and only those", () => {
    const body = Object.entries(CONNECTION_FIELD_DESCRIPTORS)
      .filter(([, descriptor]) => descriptor.slot === "body")
      .map(([field]) => field)
      .sort();
    expect(([...BODY_CONNECTION_FIELDS] as string[]).sort()).toEqual(body);
  });

  test("starts every drawn field empty, since a select's start is the engine's (connectionFieldStarts)", () => {
    const initial = initialFieldValues();
    for (const field of BODY_CONNECTION_FIELDS) {
      expect({ field, value: initial[field] }).toEqual({ field, value: "" });
    }
  });

  test("reads the form's values as a save writes them, each field a save leaves out absent", () => {
    const values = { ...initialFieldValues(), authSource: "", authMethod: "", region: " ", location: " eu " };
    expect(savedFieldValues(values)).toEqual({
      ...Object.fromEntries(
        BODY_CONNECTION_FIELDS.filter((field) => savedFieldValue(field, "") === "").map((field) => [field, ""]),
      ),
      region: " ",
      location: "eu",
    });
    expect(savedFieldValues(values)).not.toHaveProperty("authSource");
  });

  test("hands out a fresh record each time, so one form cannot change another's start", () => {
    expect(initialFieldValues()).not.toBe(initialFieldValues());
  });

  test("saves an always-written field even when it is empty", () => {
    expect(savedFieldValue("user", "")).toBe("");
    expect(savedFieldValue("authMethod", "pat")).toBe("pat");
  });

  test("saves a field written when not empty byte for byte, and nothing for an empty box", () => {
    expect(savedFieldValue("privateKey", "  {}\n")).toBe("  {}\n");
    expect(savedFieldValue("region", "  ")).toBe("  ");
    expect(savedFieldValue("privateKey", "")).toBeUndefined();
  });

  test("saves a field written when typed as typed, and nothing for a box of spaces", () => {
    expect(savedFieldValue("warehouse", " wh ")).toBe(" wh ");
    expect(savedFieldValue("warehouse", "   ")).toBeUndefined();
  });

  test("saves a trimmed field trimmed, and nothing for a box of spaces", () => {
    expect(savedFieldValue("location", " EU ")).toBe("EU");
    expect(savedFieldValue("location", "  ")).toBeUndefined();
  });
});

describe("the connection form layout", () => {
  test("draws a networked engine's address row, then its login row, then the rest in its own order", () => {
    expect(connectionFormLayout(POSTGRES_FORM, {}).body.map(word)).toEqual([
      "address",
      "login(user,password)",
      "database",
    ]);
    // An engine that takes no user and fields of its own after its database, as a field list states them.
    const own = spec(["host", "port", "password", "database", "namespaces", "apiPath", "tlsServerName"]);
    expect(connectionFormLayout(own, {}).body.map(word)).toEqual([
      "address",
      "login(password)",
      "database",
      "namespaces",
      "apiPath",
      "tlsServerName",
    ]);
  });

  test("keeps a select the engine declares before the login fields ahead of the login row", () => {
    const layout = connectionFormLayout(spec(["host", "port", "authMethod", "user", "password"]), {});
    expect(layout.body.map(word)).toEqual(["address", "authMethod", "login(user,password)"]);
  });

  test("draws the login row, empty, after the address row of an engine that takes no credential", () => {
    expect(connectionFormLayout(spec(["host", "port", "database"]), {}).body.map(word)).toEqual([
      "address",
      "login()",
      "database",
    ]);
  });

  test("opens a form with no address row with the login row", () => {
    expect(connectionFormLayout(spec(["database", "schema", "password"]), {}).body.map(word)).toEqual([
      "login(password)",
      "database",
      "schema",
    ]);
  });

  test("draws an engine's fields in its declared dialog order where it has one", () => {
    // The field list keeps another order, the one the VS Code extension prompts in.
    const ordered = spec(["database", "schema", "password", "location"], {
      dialogOrder: ["password", "database", "location", "schema"],
    });
    expect(connectionFormLayout(ordered, {}).body.map(word)).toEqual([
      "login(password)",
      "database",
      "location",
      "schema",
    ]);
  });

  test("holds every declared dialog order to the engine's own fields, each once", () => {
    for (const [type, entry] of Object.entries(legacyRows(CONNECTION_FORM))) {
      if (entry.dialogOrder === undefined) continue;
      expect({ type, order: [...entry.dialogOrder].sort() }).toEqual({
        type,
        order: [...entry.connectionFields].sort(),
      });
    }
  });

  test("draws a field a dialog order leaves out after the ones it names", () => {
    const layout = connectionFormLayout(spec(["host", "user", "database"], { dialogOrder: ["database", "host"] }), {});
    expect(layout.body.map(word)).toEqual(["database", "address", "login(user)"]);
  });

  test("draws a field the engine shows under a condition at its own place, outside the login row", () => {
    // A sign-in select whose key pair, its declared absent value, shows the key and its passphrase, and whose access
    // token shows the password box.
    const signin = spec(
      [
        "host",
        "user",
        "authMethod",
        "privateKey",
        "privateKeyPassphrase",
        "password",
        "warehouse",
        "database",
        "schema",
        "role",
      ],
      {
        fieldShownWhen: {
          privateKey: { field: "authMethod", equals: "keypair" },
          privateKeyPassphrase: { field: "authMethod", equals: "keypair" },
          password: { field: "authMethod", equals: "pat" },
        },
        fieldDefaults: { authMethod: "keypair" },
      },
    );
    const body = (values: Partial<Record<ConnectionField, string>> = {}) =>
      connectionFormLayout(signin, values).body.map(word);
    expect(body()).toEqual([
      "address",
      "login(user)",
      "authMethod",
      "privateKey",
      "privateKeyPassphrase",
      "warehouse",
      "database",
      "schema",
      "role",
    ]);
    expect(body({ authMethod: "pat" })).toEqual([
      "address",
      "login(user)",
      "authMethod",
      "password",
      "warehouse",
      "database",
      "schema",
      "role",
    ]);
  });

  test("draws the API-key pair as one row", () => {
    const keyPair = spec(["host", "port", "user", "password", "apiKeyId", "apiKeySecret"]);
    expect(connectionFormLayout(keyPair, {}).body.map(word)).toEqual([
      "address",
      "login(user,password)",
      "apiKey(apiKeyId,apiKeySecret)",
    ]);
  });

  test("draws a placeable field where the engine places it", () => {
    // No engine Studio bundles places a field in the open, so a form entry placing one there.
    const placedOpen = spec(["host", "port", "user", "password", "database", "localDataCenter"], {
      fieldPlacement: { localDataCenter: "open" },
    });
    expect(connectionFormLayout(placedOpen, {}).body.map(word)).toEqual([
      "address",
      "login(user,password)",
      "database",
      "localDataCenter",
    ]);
    // No engine Studio bundles places a field behind Advanced since Oracle moved into its provider package, so a
    // form entry placing one there.
    const placedAdvanced = spec(["host", "port", "user", "password", "database", "localDataCenter"], {
      fieldPlacement: { localDataCenter: "advanced" },
    });
    expect(connectionFormLayout(placedAdvanced, {}).advanced).toEqual(["localDataCenter"]);
    expect(connectionFormLayout(POSTGRES_FORM, {}).advanced).toEqual([]);
  });

  test("says whether the address row has a port and whether the cleartext consent is offered", () => {
    expect(connectionFormLayout(POSTGRES_FORM, {})).toMatchObject({
      takesPort: true,
      takesInsecureAuthConsent: false,
    });
    // A planted package engine whose form lists no port, as the dialog composes it from its catalog entry.
    const noPort = plantedClientCatalog(["acmenoportform"], [], {
      acmenoportform: (engine) => {
        engine.connection.fields = (engine.connection.fields as string[]).filter((field) => field !== "port");
        engine.connection.defaults = {};
      },
    }).client;
    expect(connectionFormLayout(engineConnectionForm(noPort, "acmenoportform"), {})).toMatchObject({
      takesPort: false,
    });
    // No legacy engine takes the consent since Db2 moved into its provider package: a planted form that lists it does.
    expect(
      connectionFormLayout(spec(["host", "port", "user", "password", "database", "allowInsecureAuth"]), {}),
    ).toMatchObject({ takesInsecureAuthConsent: true });
  });

  test("draws one address row for an entry that lists the port before the host", () => {
    expect(connectionFormLayout(spec(["port", "host", "user"]), {}).body.map(word)).toEqual(["address", "login(user)"]);
  });

  test("draws a group's members once, however the entry spreads them", () => {
    const layout = connectionFormLayout(spec(["host", "user", "database", "password"]), {});
    expect(layout.body.map(word)).toEqual(["address", "login(user,password)", "database"]);
  });

  test("a declared field takes its place in the engine's field order and is never grouped or placed behind Advanced", () => {
    const form = engineConnectionForm(declaredFieldsCatalog(), DECLARING_ENGINE);
    // routeMap is drawn while tenantRegion is eu, its absent value too.
    expect(connectionFormLayout(form, {}).body.map(word)).toEqual([
      "address",
      "login(user,password)",
      "database",
      "tenantRegion",
      "tenantPhrase",
      "routeMap",
      "viewNote",
      "planNote",
    ]);
    expect(connectionFormLayout(form, { tenantRegion: "us" }).body.map(word)).toEqual([
      "address",
      "login(user,password)",
      "database",
      "tenantRegion",
      "tenantPhrase",
      "viewNote",
      "planNote",
    ]);
    // A dialog order places a declared field among the core ones, the address row included.
    const ordered = { ...form, dialogOrder: ["viewNote", "host", "user", "tenantRegion"] };
    expect(connectionFormLayout(ordered, {}).body.map(word)).toEqual([
      "viewNote",
      "address",
      "login(user,password)",
      "tenantRegion",
      "database",
      "tenantPhrase",
      "routeMap",
      "planNote",
    ]);
    expect(connectionFormLayout(form, {}).advanced).toEqual([]);
  });

  test("draws nothing but the login row for an entry that takes nothing the renderer draws", () => {
    expect(connectionFormLayout(spec(["connectionString"]), {}).body.map(word)).toEqual(["login()"]);
  });
});
