/**
 * The connection-field descriptors (src/lib/db/connection-fields.ts) and the layout the connection dialog draws from
 * them (src/lib/db/connection-field-layout.ts): every field is described once, as data, and the dialog's body is the
 * engine's declared fields mapped through those descriptors, in the engine's order, with the engine-agnostic rows
 * (the address row, the login row and the API-key pair) placed by rule rather than by engine.
 */
import { describe, expect, test } from "bun:test";
import type { ConnectionFormSpec, DialogField } from "@/lib/db/connection-form";
import {
  BODY_CONNECTION_FIELDS,
  CONNECTION_FIELD_DESCRIPTORS,
  CONNECTION_FIELD_GROUPS,
  type ConnectionField,
  initialFieldValues,
  savedFieldValue,
  savedFieldValues,
  savedValueBy,
} from "@/lib/db/connection-fields";
import { composeConnection, type ConnectionSource } from "@/lib/db/connection-compose";
import { connectionFormLayout, type ConnectionFormSlot } from "@/lib/db/connection-field-layout";
import { engineConnectionForm } from "@/lib/db-ui-config";
import { publishedPackageEngineDeclarations } from "../../../helpers/published-engines";
import { withDeclaredFields } from "../../../helpers/package-catalog";
import { DECLARING_ENGINE, declaredFieldsCatalog } from "../../../helpers/planted-declared-fields";
import { plantedClientCatalog, publishedClientCatalog } from "../../../helpers/planted-client-catalog";

/** PostgreSQL's connection form, as the browser composes it from its provider package's catalog entry (#3177). */
const POSTGRES_FORM = engineConnectionForm(publishedClientCatalog(), "postgres");

/**
 * Every core field a published engine takes: the listed provider packages' manifests', since a packaged engine's dialog
 * draws its core fields through the same descriptors, and a field a package engine declares for itself through the
 * descriptor its declaration composes.
 */
const EVERY_DECLARED_FIELD = [
  ...new Set([
    // A package engine's fields, but each it declares for itself, which no core descriptor describes.
    ...publishedPackageEngineDeclarations().flatMap((engine) => {
      const connection = engine.connection as ConnectionSource & { readonly fields: readonly string[] };
      const { fields } = connection;
      const declared = new Set(composeConnection(connection).declaredFields.map(({ name }) => name));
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

  test("starts every drawn field empty, since no core field is a select and a declared field starts from its engine's declaration", () => {
    const initial = initialFieldValues();
    for (const field of BODY_CONNECTION_FIELDS) {
      expect({ field, value: initial[field] }).toEqual({ field, value: "" });
    }
  });

  test("reads the form's values as a save writes them, each field a save leaves out absent", () => {
    const values = { ...initialFieldValues(), authSource: "", schema: " ", warehouse: " wh " };
    expect(savedFieldValues(values)).toEqual({
      ...Object.fromEntries(
        BODY_CONNECTION_FIELDS.filter((field) => savedFieldValue(field, "") === "").map((field) => [field, ""]),
      ),
      schema: " ",
      warehouse: " wh ",
    });
    expect(savedFieldValues(values)).not.toHaveProperty("authSource");
  });

  test("hands out a fresh record each time, so one form cannot change another's start", () => {
    expect(initialFieldValues()).not.toBe(initialFieldValues());
  });

  test("saves an always-written field even when it is empty", () => {
    expect(savedFieldValue("user", "")).toBe("");
    expect(savedFieldValue("password", "")).toBe("");
  });

  test("saves a field written when not empty byte for byte, and nothing for an empty box", () => {
    expect(savedFieldValue("privateKey", "  {}\n")).toBe("  {}\n");
    expect(savedFieldValue("schema", "  ")).toBe("  ");
    expect(savedFieldValue("privateKey", "")).toBeUndefined();
  });

  test("saves a field written when typed as typed, and nothing for a box of spaces", () => {
    expect(savedFieldValue("warehouse", " wh ")).toBe(" wh ");
    expect(savedFieldValue("warehouse", "   ")).toBeUndefined();
  });

  test("saves under the trimmed rule, which only a declared field states since no core field takes it, trimmed, and nothing for a box of spaces", () => {
    expect(savedValueBy("trimmed", " EU ")).toBe("EU");
    expect(savedValueBy("trimmed", "  ")).toBeUndefined();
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
    const own = spec(["host", "port", "password", "database", "apiPath", "warehouse"]);
    expect(connectionFormLayout(own, {}).body.map(word)).toEqual([
      "address",
      "login(password)",
      "database",
      "apiPath",
      "warehouse",
    ]);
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
    const ordered = spec(["database", "schema", "password", "warehouse"], {
      dialogOrder: ["password", "database", "warehouse", "schema"],
    });
    expect(connectionFormLayout(ordered, {}).body.map(word)).toEqual([
      "login(password)",
      "database",
      "warehouse",
      "schema",
    ]);
  });

  test("draws a field a dialog order leaves out after the ones it names", () => {
    const layout = connectionFormLayout(spec(["host", "user", "database"], { dialogOrder: ["database", "host"] }), {});
    expect(layout.body.map(word)).toEqual(["database", "address", "login(user)"]);
  });

  test("draws a field the engine shows under a condition at its own place, outside the login row", () => {
    // Snowflake's sign-in select, a field its package declares for itself, whose key pair, its declared absent value,
    // shows the key and its passphrase, and whose access token shows the password box.
    const signin = engineConnectionForm(publishedClientCatalog(), "snowflake");
    const body = (values: Partial<Record<DialogField, string>> = {}) =>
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

  test("draws Elasticsearch's API key pair, which its package declares for itself, as two rows after the login row (A9)", () => {
    const keyPair = engineConnectionForm(publishedClientCatalog(), "elasticsearch");
    expect(connectionFormLayout(keyPair, {}).body.map(word)).toEqual([
      "address",
      "login(user,password)",
      "apiKeyId",
      "apiKeySecret",
    ]);
  });

  test("draws a declared field behind Advanced where its declaration says so, as the smaller box, masked where Studio stores it as secret", () => {
    // A planted engine declaring two fields behind Advanced: a public free box its row grants, and a monospace one it
    // declares secret, which Studio stores as secret, so the accordion's box masks it (#3309).
    const catalog = plantedClientCatalog(
      ["acmeadvanced"],
      [],
      {
        acmeadvanced: withDeclaredFields([
          {
            name: "tenantNote",
            class: "public",
            cacheKey: false,
            label: "Tenant note",
            dialog: { control: { kind: "text", typing: "free" }, save: "nonEmpty", advanced: true },
          },
          {
            name: "tenantSeal",
            class: "secret",
            cacheKey: true,
            label: "Tenant seal",
            dialog: {
              control: { kind: "text", typing: "unfilled", monospace: true },
              save: "nonEmpty",
              advanced: true,
            },
          },
        ]),
      },
      {},
      { acmeadvanced: { connectionFieldClasses: [{ field: "tenantNote", class: "public" }] } },
    ).client;
    const form = engineConnectionForm(catalog, "acmeadvanced");
    const layout = connectionFormLayout(form, {});
    // Each carries the descriptor its form composed, so the renderer draws it without a lookup by name.
    expect(
      layout.advanced.map(({ field, descriptor }) => [field, descriptor === form.declaredFields?.[field]]),
    ).toEqual([
      ["tenantNote", true],
      ["tenantSeal", true],
    ]);
    expect(layout.body.map(word)).not.toContain("tenantNote");
    expect(layout.body.map(word)).not.toContain("tenantSeal");
    expect(form.declaredFields?.tenantNote?.control).toEqual({ kind: "text", typing: "free", compact: true });
    expect(form.declaredFields?.tenantSeal?.control).toEqual({
      kind: "text",
      typing: "secret",
      monospace: true,
      compact: true,
    });
    expect(connectionFormLayout(POSTGRES_FORM, {}).advanced).toEqual([]);
  });

  test("draws Oracle's service name and SQL Server's instance name behind Advanced, and MongoDB's authentication database and Cassandra's local data center in the open, as their packages declare", () => {
    const catalog = publishedClientCatalog();
    const advanced = (type: string) =>
      connectionFormLayout(engineConnectionForm(catalog, type), {}).advanced.map(({ field }) => field);
    expect(advanced("oracle")).toEqual(["serviceName"]);
    expect(advanced("mssql")).toEqual(["instanceName"]);
    const mongodb = connectionFormLayout(engineConnectionForm(catalog, "mongodb"), {});
    expect([mongodb.advanced, mongodb.body.map(word).includes("authSource")]).toEqual([[], true]);
    const cassandra = connectionFormLayout(engineConnectionForm(catalog, "cassandra"), {});
    expect([cassandra.advanced, cassandra.body.map(word).includes("localDataCenter")]).toEqual([[], true]);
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
        delete engine.connection.defaults;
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

  test("a declared field takes its place in the engine's field order, is never grouped, and stays out of Advanced unless it states dialog.advanced", () => {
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
