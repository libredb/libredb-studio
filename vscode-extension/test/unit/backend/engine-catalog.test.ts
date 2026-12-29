import assert from "node:assert/strict";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { engineCatalog, engineForm } from "../../../src/backend/engine-catalog";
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

const V0: readonly string[] = ["postgres", "mssql", "mysql", "mongodb"];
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
/** The same fields, `hint` what the engine's package says of an empty database. */
const addressWith = (hint: string) => ADDRESS.map((field) => (field.name === "database" ? { ...field, hint } : field));

/** The served record of `id` in `SERVED`, the record of a v0 engine its package serves. */
function served(id: string): EngineRecord {
  const record = SERVED.get(id);
  if (record === undefined) throw new Error(`the served catalog holds no ${id}`);
  return record;
}

/** An empty or absent text as null, as the wire carries it. */
const declared = (text: string | undefined): string | null => (text === undefined || text === "" ? null : text);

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
          fingerprint: false,
          agentIdentity: false,
          dialog: null,
        },
      ];
      engine.connection.seedOnly = {
        fields: [operatorOnly],
        scope: "each",
        refusal: "{field} is set only by the operator's seed file.",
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
    // Listed in its display name's place among the served engines, as the web picker lists it: the planted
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

  it("an engine whose form leaves its dialog lists out answers no label, hint or placeholder and no paste scheme", () => {
    // The engine leaves each list and its connection string's scheme and paste out, an engine's only spelling of none,
    // and with them the dialog, which then states nothing (#3252), and the connection string record, which then states
    // nothing too (#3253).
    const { engines: served } = plantedPackageCatalog((engine) => {
      delete (engine.connection as Record<string, unknown>).dialog;
      delete (engine.connection as Record<string, unknown>).connectionString;
    });
    const form = engineForm(served.get(PACKAGE_ENGINE) as EngineRecord);
    assert.equal(form.pasteScheme, null);
    assert.deepEqual(form.fields, ADDRESS);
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
      fields: [
        ...addressWith("Leave empty to see every database this role can connect to."),
        plain("connectionString"),
      ],
    });
  });

  it("projects SQL Server with the instance name it declares behind Advanced, its label, example and hint", () => {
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
        ...addressWith(
          "Leave empty to open the login's default database, usually master. A server's tree lists every database " +
            "the login can open either way; Azure SQL Database shows only the one opened.",
        ),
        {
          name: "instanceName",
          label: "Instance Name",
          placeholder: "SQLEXPRESS",
          placement: "advanced",
          hint: "For named instances (e.g. SQLEXPRESS). Leave empty for default instance.",
          declared: { class: "identity", input: "text" },
        },
      ],
    });
  });

  it("projects MongoDB with its kept string, its placeholder and the authentication database it declares in the open", () => {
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
        ...addressWith(
          "Leave empty to open test, MongoDB's default database. The tree lists every database this user can list " +
            "either way.",
        ),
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
          label: "Authentication Database",
          placeholder: null,
          placement: "open",
          hint: "The database the user was created in, usually admin. Leave empty when the credentials live in the database above.",
          declared: { class: "identity", input: "text" },
        },
      ],
    });
  });
});
