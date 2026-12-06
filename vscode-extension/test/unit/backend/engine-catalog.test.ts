import assert from "node:assert/strict";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import { CONNECTION_FORM_URI_MODE, EXTERNAL_DATABASE_TYPES } from "@/lib/db/compatibility";
import {
  CONNECTION_FIELDS,
  type ConnectionField,
  PLACEABLE_FIELDS,
  type PlaceableField,
} from "@/lib/db/connection-fields";
import {
  CONNECTION_FORM,
  connectionFieldHint,
  connectionFieldLabel,
  connectionFieldPlaceholder,
  connectionFieldPlacement,
  offersSslPanel,
} from "@/lib/db/connection-form";
import { CONNECTION_STRING } from "@/lib/db/connection-string";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { BUNDLED_DECLARED_FIELDS } from "@/lib/db/engine-catalog/connection.generated";
import type { DatabaseType } from "@/lib/types";
import { engineCatalog, engineForm } from "../../../src/backend/engine-catalog";
import type { DeclaredFieldChoice, EngineField, EngineForm } from "../../../src/protocol";
import {
  committedPackageCatalog,
  DECLARED_FIELD_GRANTS,
  DECLARED_FIELDS,
  declaresFields,
  type Editable,
  PACKAGE_ENGINE,
  PACKAGE_FORM,
  plantedPackageCatalog,
  publishedPackageCatalog,
} from "../../fakes/package-catalog";
import { legacyRows } from "../../fakes/legacy-rows";

const V0: readonly DatabaseType[] = ["postgres", "mssql", "mysql", "mongodb"];
/** The legacy records with the four v0 engines' packages, PostgreSQL's among them, served as boot serves them. */
const SERVED = committedPackageCatalog(
  "provider-postgres",
  "provider-mssql",
  "provider-mongodb",
  "provider-mysql",
).engines;
const plain = (name: string) => ({
  name,
  label: null,
  hint: null,
  placeholder: null,
  placement: "open",
  declared: null,
});
const ADDRESS = ["host", "port", "user", "password", "database"].map(plain);

/** The legacy record of `id`, which every case below reads from the bundled records. */
function legacy(id: DatabaseType): EngineRecord {
  const record = LEGACY_ENGINES.get(id);
  if (record === undefined) throw new Error(`no legacy record of ${id}`);
  return record;
}

/** The served record of `id` in `SERVED`, the record of a v0 engine its package serves. */
function served(id: string): EngineRecord {
  const record = SERVED.get(id);
  if (record === undefined) throw new Error(`the served catalog holds no ${id}`);
  return record;
}

/** An empty or absent text as null, as the wire carries it. */
const declared = (text: string | undefined): string | null => (text === undefined || text === "" ? null : text);

/**
 * How the flow asks a field `type` declares for itself, projected from Studio's bundled declaration of it and its bundled
 * form: the class the declaration states, a select as a pick of the form's choices in order, None first where its control
 * offers None, a text box as text and a text area as none; null for one of Studio's own connection fields.
 */
function ownField(type: BundledEngineId, name: string): EngineField["declared"] {
  const entry = legacyRows(BUNDLED_DECLARED_FIELDS)[type].find((field) => field.name === name);
  if (entry === undefined || entry.dialog === null) return null;
  const { control } = entry.dialog;
  if (control.kind !== "select") return { class: entry.class, input: control.kind === "textarea" ? "none" : "text" };
  const choices = (
    legacyRows(CONNECTION_FORM)[type].fieldOptions as Record<string, readonly DeclaredFieldChoice[]> | undefined
  )?.[name];
  if (choices === undefined)
    throw new Error(`${type} declares ${name} as a select its bundled form lists no choices for`);
  return {
    class: entry.class,
    input: "select",
    choices: choices.map(({ value, label }) => ({ value, label })),
    offerNone: control.offerNone,
  };
}

/**
 * The form engines/list carried for `type` before it read the served records: projected here from Studio's bundled
 * tables, the oracle the record's client facts must equal for every legacy engine.
 */
function bundledForm(type: BundledEngineId): EngineForm {
  const spec = legacyRows(CONNECTION_FORM)[type];
  const placeable = new Set<ConnectionField>(PLACEABLE_FIELDS);
  return {
    type,
    label: spec.label,
    defaultHost: spec.defaultHost ?? null,
    defaultPort: spec.defaultPort,
    pasteScheme: legacyRows(CONNECTION_STRING)[type].scheme,
    keepsPastedString: legacyRows(CONNECTION_FORM_URI_MODE)[type],
    offersSsl: offersSslPanel(type),
    fields: legacyRows(CONNECTION_FIELDS)[type].map((name) => ({
      name,
      label: declared(connectionFieldLabel(spec, name, "")),
      hint: declared(connectionFieldHint(spec, name)),
      placeholder: declared(connectionFieldPlaceholder(spec, name, "")),
      placement: (placeable as ReadonlySet<string>).has(name)
        ? connectionFieldPlacement(spec, name as PlaceableField)
        : "open",
      declared: ownField(type, name),
    })),
  };
}

describe("engines/list's projection", () => {
  it("engines/list lists the backend's served engines from their records", () => {
    // Over the published catalog, every engine of which is served by a provider package.
    const published = publishedPackageCatalog().engines;
    const { engines } = engineCatalog(published, null);
    const external = inPickerOrder(published.values())
      .filter((record) => record.client.location === "external")
      .map((record): string => record.id);
    assert.ok(external.length > 0);
    assert.deepEqual(
      engines.map((form) => form.type),
      external,
    );
    for (const form of engines) {
      assert.deepEqual(form, engineForm(published.get(form.type) as EngineRecord), form.type);
      assert.deepEqual(JSON.parse(JSON.stringify(form)), form, form.type);
    }
  });

  it("each bundled engine's form is its bundled connection row", () => {
    for (const type of EXTERNAL_DATABASE_TYPES) {
      const form = engineForm(legacy(type));
      assert.deepEqual(form, bundledForm(type), type);
      assert.deepEqual(JSON.parse(JSON.stringify(form)), form, type);
    }
  });

  it("the catalog holds no prompt for a field an engine declares with no dialog", () => {
    // The planted engine declares its fields of every control and one more with no dialog: only the operator's seed file
    // sets that one, so the flow asks only the fields its dialog draws.
    const operatorOnly = "acmeHostNote";
    const withOperatorOnly = (engine: Editable): void => {
      declaresFields(engine);
      engine.connection.declaredFields = [
        ...(engine.connection.declaredFields as unknown[]),
        {
          name: operatorOnly,
          class: "identity",
          cacheKey: true,
          resolvable: false,
          fingerprint: false,
          agentIdentity: false,
          dialog: null,
        },
      ];
      engine.connection.seedOnly = {
        fields: [operatorOnly],
        scope: "each",
        refusal: "{field} is set only by the operator's seed file.",
        projectionRefusal: null,
      };
    };
    const record = plantedPackageCatalog(withOperatorOnly, [
      ...DECLARED_FIELD_GRANTS,
      { field: operatorOnly, class: "identity" },
    ]).engines.get(PACKAGE_ENGINE) as EngineRecord;
    assert.deepEqual(record.connection.operatorOnlyFields, [operatorOnly]);
    const asked = engineForm(record).fields.map(({ name }) => name);
    assert.equal(asked.includes(operatorOnly), false);
    // The fields its dialog draws are still asked.
    for (const field of DECLARED_FIELDS.names) assert.equal(asked.includes(field), true, field);
  });

  it("a package engine of the served catalog is listed with its declared form", () => {
    const { engines: served } = plantedPackageCatalog();
    const { engines } = engineCatalog(served, null);
    // Listed in its display name's place among the served engines, as the web picker lists it (M-91): the planted
    // catalog serves it alone.
    const types = engines.map((form) => form.type);
    assert.deepEqual(
      types,
      inPickerOrder(served.values())
        .filter((record) => record.client.location === "external")
        .map((record): string => record.id),
    );
    assert.deepEqual(types, [PACKAGE_ENGINE]);
    assert.deepEqual(engines[types.indexOf(PACKAGE_ENGINE)], {
      type: PACKAGE_ENGINE,
      label: PACKAGE_FORM.displayName,
      defaultHost: null,
      defaultPort: String(PACKAGE_FORM.port),
      pasteScheme: null,
      keepsPastedString: false,
      offersSsl: false,
      fields: [
        {
          name: "host",
          label: PACKAGE_FORM.hostLabel,
          hint: PACKAGE_FORM.hostHint,
          placeholder: PACKAGE_FORM.hostPlaceholder,
          placement: "open",
          declared: null,
        },
        ...["port", "user", "password", "database"].map(plain),
      ],
    });
    assert.deepEqual(
      engineCatalog(served, [PACKAGE_ENGINE]).engines.map((form) => form.type),
      [PACKAGE_ENGINE],
    );
  });

  it("a package engine's declared fields are listed with their granted class and how the flow asks them", () => {
    const form = engineForm(
      plantedPackageCatalog(declaresFields, DECLARED_FIELD_GRANTS).engines.get(PACKAGE_ENGINE) as EngineRecord,
    );
    const { labels } = DECLARED_FIELDS;
    const declaredField = (name: keyof typeof labels, rest: object) => ({
      name,
      label: labels[name],
      hint: null,
      placeholder: null,
      placement: "open",
      ...rest,
    });
    assert.deepEqual(
      form.fields.slice(0, 5).map((field) => field.declared),
      [null, null, null, null, null],
    );
    assert.deepEqual(form.fields.slice(5), [
      // A select is asked as a pick of the engine's choices, in their order.
      declaredField("tenantRegion", {
        declared: {
          class: "identity",
          input: "select",
          choices: [
            { value: "eu", label: "Europe" },
            { value: "us", label: "United States" },
          ],
          offerNone: false,
        },
      }),
      declaredField("tenantPhrase", { declared: { class: "secret", input: "text" } }),
      // A text area is never asked in a box, as the web dialog's multi-line core fields are not.
      declaredField("routeMap", { hint: DECLARED_FIELDS.routeMapHint, declared: { class: "public", input: "none" } }),
      declaredField("viewNote", {
        placeholder: DECLARED_FIELDS.viewNotePlaceholder,
        declared: { class: "public", input: "text" },
      }),
      // Declared identity, but no row grants it: Studio stores it as secret, so the flow masks it.
      declaredField("planNote", { declared: { class: "secret", input: "text" } }),
    ]);
    // With no register row, every declared field is granted secret.
    const ungranted = engineForm(plantedPackageCatalog(declaresFields).engines.get(PACKAGE_ENGINE) as EngineRecord);
    assert.deepEqual(
      ungranted.fields.slice(5).map((field) => field.declared?.class),
      ["secret", "secret", "secret", "secret", "secret"],
    );
  });

  it("a declared select is listed with its choices and whether it offers none", () => {
    // The planted engine's Region, declared as a select that offers None, as Kafka's SASL mechanism is.
    const offeringNone = (engine: Editable) => {
      declaresFields(engine);
      const [region] = engine.connection.declaredFields as Record<string, unknown>[];
      region.dialog = { control: { kind: "select", offerNone: true }, save: "nonEmpty", icon: "key" };
    };
    const form = engineForm(
      plantedPackageCatalog(offeringNone, DECLARED_FIELD_GRANTS).engines.get(PACKAGE_ENGINE) as EngineRecord,
    );
    assert.deepEqual(form.fields.find((field) => field.name === "tenantRegion")?.declared, {
      class: "identity",
      input: "select",
      choices: [
        { value: "eu", label: "Europe" },
        { value: "us", label: "United States" },
      ],
      offerNone: true,
    });
    // The text fields beside it are asked as text, the text area never.
    assert.deepEqual(
      form.fields.slice(6).map((field) => field.declared?.input),
      ["text", "none", "text", "text"],
    );
  });

  it("refuses a field the connection dialog does not draw, naming the engine and the field", () => {
    const postgres = served("postgres");
    const record: EngineRecord = Object.freeze({
      ...postgres,
      client: Object.freeze({
        ...postgres.client,
        connection: Object.freeze({
          ...postgres.client.connection,
          fields: Object.freeze([...postgres.client.connection.fields, "agentReadRoots" as const]),
        }),
      }),
    });
    assert.throws(
      () => engineForm(record),
      new Error(
        "postgres declares the connection field agentReadRoots, which Studio's connection dialog does not draw.",
      ),
    );
  });

  it("refuses a placeable field the engine declares no placement for, as the web dialog does", () => {
    const postgres = served("postgres");
    const record: EngineRecord = Object.freeze({
      ...postgres,
      client: Object.freeze({
        ...postgres.client,
        connection: Object.freeze({
          ...postgres.client.connection,
          fields: Object.freeze([...postgres.client.connection.fields, "authSource" as const]),
        }),
      }),
    });
    assert.throws(() => engineForm(record), new Error("PostgreSQL declares no placement for authSource"));
  });

  it("offers the four v0 engines in the picker's order when the channel enables them (criterion 2)", () => {
    assert.deepEqual(
      engineCatalog(SERVED, V0).engines.map((e) => [e.type, e.label]),
      [
        ["mongodb", "MongoDB"],
        ["mysql", "MySQL"],
        ["postgres", "PostgreSQL"],
        ["mssql", "SQL Server"],
      ],
    );
  });

  it("names the formats the paste box reads, the web box's own list, whatever engines are enabled", () => {
    const formats = pasteFormatsText(SERVED.values());
    assert.equal(engineCatalog(SERVED, V0).pasteFormats, formats);
    assert.equal(engineCatalog(SERVED, null).pasteFormats, formats);
    // The list starts with the formats of the first engine in the picker's order that names any.
    const first = inPickerOrder(SERVED.values())
      .map((record) => record.client.connectionString.paste?.formats ?? [])
      .find((named) => named.length > 0);
    assert.ok(first !== undefined, "no engine of the picker names a paste format");
    assert.ok(formats.startsWith(first.join(", ")));
  });

  it("keeps the picker's order whatever order the enabled list has", () => {
    assert.deepEqual(
      engineCatalog(SERVED, ["postgres", "mongodb"]).engines.map((e) => e.type),
      ["mongodb", "postgres"],
    );
    assert.deepEqual(
      engineCatalog(SERVED, ["mssql", "mysql"]).engines.map((e) => e.type),
      ["mysql", "mssql"],
    );
  });

  it("offers every external engine, in the picker's order, when no list is set (criterion 2)", () => {
    const published = publishedPackageCatalog().engines;
    const types = engineCatalog(published, null).engines.map((e) => e.type);
    assert.ok(types.length > 0);
    assert.deepEqual(
      types,
      inPickerOrder(published.values())
        .filter((record) => record.client.location === "external")
        .map((record): string => record.id),
    );
    // LibreDB, the embedded store, is served and not offered.
    assert.ok(published.has("libredb"));
    assert.equal(types.includes("libredb"), false);
  });

  it("projects PostgreSQL", () => {
    // Its package's record, whose fields end with the connection string it accepts, which the dialog does not keep.
    assert.deepEqual(engineForm(served("postgres")), {
      type: "postgres",
      label: "PostgreSQL",
      defaultHost: null,
      defaultPort: "5432",
      pasteScheme: "postgres",
      keepsPastedString: false,
      offersSsl: true,
      fields: [...ADDRESS, plain("connectionString")],
    });
  });

  it("projects SQL Server with its instance name behind More Options and its hint", () => {
    const record = SERVED.get("mssql");
    assert.ok(record !== undefined, "the served catalog holds no mssql");
    assert.deepEqual(engineForm(record), {
      type: "mssql",
      label: "SQL Server",
      defaultHost: null,
      defaultPort: "1433",
      pasteScheme: "mssql",
      keepsPastedString: false,
      offersSsl: true,
      fields: [
        ...ADDRESS,
        {
          name: "instanceName",
          label: null,
          placeholder: null,
          placement: "advanced",
          hint: "For named instances (e.g. SQLEXPRESS). Leave empty for default instance.",
          declared: null,
        },
      ],
    });
  });

  it("projects MongoDB with its kept string, its placeholder and its open authentication database", () => {
    const mongodb = SERVED.get("mongodb");
    assert.ok(mongodb !== undefined, "the committed MongoDB package serves no mongodb engine");
    assert.deepEqual(engineForm(mongodb), {
      type: "mongodb",
      label: "MongoDB",
      defaultHost: null,
      defaultPort: "27017",
      pasteScheme: "mongodb",
      keepsPastedString: true,
      offersSsl: true,
      fields: [
        ...ADDRESS,
        {
          name: "connectionString",
          label: null,
          hint: null,
          placement: "open",
          placeholder: "mongodb://localhost:27017/mydb  or  mongodb+srv://...",
          declared: null,
        },
        {
          name: "authSource",
          label: null,
          placeholder: null,
          placement: "open",
          hint: "The database the user was created in, usually admin. Leave empty when the credentials live in the database above.",
          declared: null,
        },
      ],
    });
  });
});
