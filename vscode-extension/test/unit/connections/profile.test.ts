import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE } from "@/lib/db/type-id-sentences";
import { HELD_BACK } from "../../../src/backend/channel";
import { engineForm } from "../../../src/backend/engine-catalog";
import {
  classesOf,
  ENVIRONMENTS,
  openRefusal,
  type ProfileEntry,
  readProfiles,
  SSL_MODES,
  toEntry,
  toWireConnection,
} from "../../../src/host/connections/profile";
import { DECLARED_FIELD_NAME } from "../../../src/host/connections/secret-keys";
import type { EngineForm, WireConnection } from "../../../src/protocol";
import {
  committedPackageCatalog,
  DECLARED_FIELD_GRANTS,
  declaresFields,
  PACKAGE_ENGINE,
  plantedPackageCatalog,
  publishedPackageCatalog,
} from "../../fakes/package-catalog";
import { MONGO, PG, SRV, wireMongo, wirePg } from "../../fakes/profiles";
import { TEST_PASSWORD } from "../../fakes/credentials";

const invalid = (raw: unknown) => readProfiles([raw])[0];
const valid = (entry: unknown) => ({ kind: "valid", entry });
/** The item an element gets once its id and name are usable and a later rule refuses it. */
const refusedShop = (reason: string) => ({ kind: "invalid", reason, id: "1kq2v7x93j0ab", name: "shop" });

describe("readProfiles", () => {
  it("reads part 2's two entries as valid, and an empty setting as no item", () => {
    assert.deepEqual(readProfiles([PG, MONGO]), [valid(PG), valid(MONGO)]);
    assert.deepEqual(readProfiles([]), []);
  });

  it("stands one item for a setting that is not an array (rule 1)", () => {
    for (const raw of [{ a: 1 }, "x", null, undefined]) {
      assert.deepEqual(readProfiles(raw), [
        {
          kind: "invalid",
          reason: "libredb.connections in your user settings is not an array, so LibreDB lists no connection from it.",
        },
      ]);
    }
  });

  it("refuses an element that is not an object, an array included (rule 2)", () => {
    const reason = "Entry 2 of libredb.connections is not an object.";
    assert.deepEqual(readProfiles([PG, 7])[1], { kind: "invalid", reason });
    assert.deepEqual(readProfiles([PG, []])[1], { kind: "invalid", reason });
    assert.deepEqual(readProfiles([PG, null])[1], { kind: "invalid", reason });
  });

  it("refuses an id off the pattern, and a repeated id with no id of its own (rule 3)", () => {
    const reason = "Entry 1 of libredb.connections has no id of 1 to 64 letters, digits, _ or -.";
    for (const id of [undefined, "a/b", "x".repeat(65), "", 12345]) {
      assert.deepEqual(invalid({ ...PG, id }), { kind: "invalid", reason }, String(id));
    }
    assert.deepEqual(readProfiles([PG, { ...PG, name: "copy" }]), [
      valid(PG),
      {
        kind: "invalid",
        reason: "Entry 2 of libredb.connections repeats the id 1kq2v7x93j0ab of an earlier entry.",
      },
    ]);
  });

  it("counts the id of an earlier entry a later rule refused", () => {
    const [first, second] = readProfiles([{ ...PG, name: "" }, PG]);
    assert.deepEqual(first, { kind: "invalid", reason: "The connection 1kq2v7x93j0ab has no name.", id: PG.id });
    assert.deepEqual(second, {
      kind: "invalid",
      reason: "Entry 2 of libredb.connections repeats the id 1kq2v7x93j0ab of an earlier entry.",
    });
  });

  it("refuses a missing or blank name, keeping the id (rule 4)", () => {
    const item = { kind: "invalid", reason: "The connection 1kq2v7x93j0ab has no name.", id: "1kq2v7x93j0ab" };
    for (const name of ["  ", 3, undefined]) assert.deepEqual(invalid({ ...PG, name }), item, String(name));
  });

  it("refuses a missing or non-text type by Studio's sentence, and keeps any text type for the backend's list (rule 5)", () => {
    for (const type of [undefined, null, ""]) {
      assert.deepEqual(invalid({ ...PG, type }), refusedShop(ABSENT_TYPE_SENTENCE), JSON.stringify(type));
    }
    for (const type of [5, ["postgres"], { toString: () => "postgres" }, true]) {
      assert.deepEqual(invalid({ ...PG, type }), refusedShop(MALFORMED_TYPE_SENTENCE), JSON.stringify(type));
    }
    // Whether the text names an engine is the current backend's engines/list answer: kept as given, never trimmed or
    // lowercased.
    const kept = [
      "acmefoo",
      "Postgres",
      " postgres",
      "postgresql",
      "constructor",
      "__proto__",
      "toString",
      "libredb",
      "a\nb",
      ...Object.keys(HELD_BACK),
    ];
    for (const type of kept) assert.deepEqual(invalid({ ...PG, type }), valid({ ...PG, type }), JSON.stringify(type));
  });

  it("a type load keeps is checked by the later rules", () => {
    assert.deepEqual(
      invalid({ ...PG, type: "acmefoo", port: 0 }),
      refusedShop("The connection shop has a port that is not a whole number from 1 to 65535."),
    );
  });

  it("keeps every external type id, the ones the channel does not enable included (rule 5)", () => {
    const heldBack = Object.keys(HELD_BACK);
    assert.ok(heldBack.length > 0);
    // Every engine is served by a provider package, so the served set is the published catalog's; Db2 and DuckDB, held
    // back, are among its external engines.
    const { engines } = publishedPackageCatalog();
    for (const type of heldBack) assert.equal(engines.get(type)?.client.location, "external", type);
    const external = [...engines.values()].filter(({ client }) => client.location === "external").map(({ id }) => id);
    assert.ok(external.length > heldBack.length);
    for (const type of external) {
      assert.deepEqual(invalid({ ...PG, type }), valid({ ...PG, type }), type);
    }
  });

  it("refuses a createdAt that is not a date string (rule 6)", () => {
    const item = refusedShop("The connection shop has no createdAt date.");
    for (const createdAt of ["yesterday", undefined, 1760955243512]) {
      assert.deepEqual(invalid({ ...PG, createdAt }), item, String(createdAt));
    }
  });

  it("refuses a port that is not a whole number from 1 to 65535 (rule 7)", () => {
    const item = refusedShop("The connection shop has a port that is not a whole number from 1 to 65535.");
    for (const port of [0, 65536, 5432.5, "5432", null]) {
      assert.deepEqual(invalid({ ...PG, port }), item, String(port));
    }
    assert.equal(invalid({ ...PG, port: 1 }).kind, "valid");
    assert.equal(invalid({ ...PG, port: 65535 }).kind, "valid");
    assert.equal(invalid(MONGO).kind, "valid");
  });

  it("refuses an ssl setting without one of the five modes, and keeps each of them (rule 8)", () => {
    const item = refusedShop(
      "The connection shop has an ssl setting whose mode is not disable, require, verify-system, verify-ca or verify-full.",
    );
    for (const ssl of [{ mode: "prefer" }, "require", {}, ["require"]]) {
      assert.deepEqual(invalid({ ...PG, ssl }), item, JSON.stringify(ssl));
    }
    for (const mode of SSL_MODES) assert.equal(invalid({ ...PG, ssl: { mode } }).kind, "valid", mode);
  });

  it("accepts the five environments and carries them to the wire", () => {
    assert.deepEqual(ENVIRONMENTS, ["production", "staging", "development", "local", "other"]);
    for (const environment of ENVIRONMENTS) {
      const item = invalid({ ...PG, environment });
      assert.equal(item.kind, "valid", environment);
      if (item.kind !== "valid") continue;
      assert.equal(toWireConnection(item.entry, {}, []).environment, environment);
    }
    assert.equal(invalid(PG).kind, "valid", "an entry without one is valid as before");
  });

  it("refuses any other environment, naming the five", () => {
    const item = refusedShop(
      "The connection shop has an environment that is not production, staging, development, local or other.",
    );
    for (const environment of ["prod", "Production", 1, null, ""]) {
      assert.deepEqual(invalid({ ...PG, environment }), item, JSON.stringify(environment));
    }
  });

  it("refuses a secret field in the setting by its path, never by its value (rule 9)", () => {
    const sentence = (path: string) =>
      `Remove ${path} from this connection in your user settings: LibreDB keeps secrets in VS Code's secret storage and asks for them when it connects.`;
    const leaked = invalid({ ...PG, password: TEST_PASSWORD });
    assert.deepEqual(leaked, refusedShop(sentence("password")));
    assert.equal(JSON.stringify(leaked).includes(TEST_PASSWORD), false);
    assert.deepEqual(invalid({ ...PG, connectionString: "" }), refusedShop(sentence("connectionString")));
    assert.deepEqual(
      invalid({ ...PG, ssl: { mode: "require", clientKey: "k" } }),
      refusedShop(sentence("ssl.clientKey")),
    );
    assert.deepEqual(
      invalid({ ...PG, sshTunnel: { enabled: true, password: "p" } }),
      refusedShop(sentence("sshTunnel.password")),
    );
  });

  it("refuses a secretFields that is not a list of distinct secret paths the entry can hold (rule 10)", () => {
    const item = refusedShop(
      "The connection shop lists in secretFields a path that is not a distinct secret field it can hold.",
    );
    for (const secretFields of ["password", ["host"], ["password", "password"], [7], ["ssl.clientKey"]]) {
      assert.deepEqual(invalid({ ...PG, secretFields }), item, JSON.stringify(secretFields));
    }
    const keyed = { ...PG, ssl: { mode: "require" }, secretFields: ["ssl.clientKey"] };
    assert.deepEqual(invalid(keyed), valid(keyed));
    const tunnelled = { ...PG, sshTunnel: "on", secretFields: ["sshTunnel.password"] };
    assert.deepEqual(invalid(tunnelled), item);
  });

  it("admits in secretFields a root path of the form of a field an engine declares for itself, and no other", () => {
    // Load reads no catalog: whether the engine stores the path as secret is the open's check (openRefusal).
    const declared = { ...PG, secretFields: ["password", "tenantPhrase", "a1"] };
    assert.deepEqual(invalid(declared), valid(declared));
    const item = refusedShop(
      "The connection shop lists in secretFields a path that is not a distinct secret field it can hold.",
    );
    // A core member that is not secret, a name of Object.prototype, and names off the declared form.
    for (const path of [
      "roles",
      "constructor",
      "toString",
      "Tenant",
      "tenant-phrase",
      "ssl.tenantPhrase",
      "a".repeat(65),
    ]) {
      assert.deepEqual(invalid({ ...PG, secretFields: [path] }), item, path);
    }
  });

  it("passes every other key through to the entry unchanged", () => {
    const more = { ...PG, environment: "production", color: "#ff0000", queryTimeout: 5000, futureField: { a: [1] } };
    assert.deepEqual(readProfiles([more]), [valid(more)]);
  });

  it("names the five SSL modes", () => {
    assert.deepEqual(SSL_MODES, ["disable", "require", "verify-system", "verify-ca", "verify-full"]);
  });
});

describe("toWireConnection and toEntry", () => {
  it("writes the secrets at their paths and drops secretFields", () => {
    assert.deepEqual(toWireConnection(PG, { password: TEST_PASSWORD }, []), wirePg);
    assert.deepEqual(toWireConnection(MONGO, { connectionString: SRV }, []), wireMongo);
  });

  it("splits a connection into its entry and its secrets, the inverse", () => {
    assert.deepEqual(toEntry(wirePg, []), { entry: PG, secrets: { password: TEST_PASSWORD } });
    assert.deepEqual(toEntry(wireMongo, []), { entry: MONGO, secrets: { connectionString: SRV } });
  });

  it("lists no secretFields for a connection with no secret", () => {
    const open: WireConnection = { ...wirePg };
    delete open.password;
    const { entry, secrets } = toEntry(open, []);
    assert.equal(Object.hasOwn(entry, "secretFields"), false);
    assert.deepEqual(entry, open satisfies ProfileEntry);
    assert.deepEqual(secrets, {});
  });

  it("refuses to leave an empty secret in the entry, naming its path", () => {
    const empty: WireConnection = { ...wirePg, password: "" };
    assert.throws(() => toEntry(empty, []), {
      message: "password is a secret field and cannot be saved in the setting.",
    });
  });
});

/** The planted engine's form as engines/list lists it, its register row granting `DECLARED_FIELD_GRANTS` or none. */
function declaringForm(granted: boolean): EngineForm {
  const catalog = plantedPackageCatalog(declaresFields, granted ? DECLARED_FIELD_GRANTS : null);
  return engineForm(catalog.engines.get(PACKAGE_ENGINE) as EngineRecord);
}

/** A connection of the planted engine holding a value in every declared field it asks in a box. */
function declaringWire(): WireConnection {
  return {
    id: "acme1",
    name: "tenant",
    type: PACKAGE_ENGINE,
    host: "acme.example",
    tenantRegion: "eu",
    tenantPhrase: randomUUID(),
    viewNote: "a note",
    planNote: randomUUID(),
    createdAt: "2026-12-02T09:00:00.000Z",
  } as WireConnection;
}

describe("a connection of an engine that declares fields of its own", () => {
  it("reads each declared field's class from the engine's form, the class Studio grants it", () => {
    assert.deepEqual(classesOf(declaringForm(true)), [
      { field: "tenantRegion", class: "identity" },
      { field: "tenantPhrase", class: "secret" },
      { field: "routeMap", class: "public" },
      { field: "viewNote", class: "public" },
      { field: "planNote", class: "secret" },
    ]);
    // PostgreSQL's form, served by its provider package, declares no field of its own.
    const postgres = committedPackageCatalog("provider-postgres").engines.get("postgres") as EngineRecord;
    assert.deepEqual(classesOf(engineForm(postgres)), []);
  });

  it("the split reads a declared field at its granted class", () => {
    const classes = classesOf(declaringForm(true));
    const wire = declaringWire();
    const record = wire as unknown as Record<string, string>;
    const { entry, secrets } = toEntry(wire, classes);
    // The granted public and identity fields stay in the setting; the secret one and the ungranted one go to
    // SecretStorage, listed in secretFields.
    const kept: Record<string, unknown> = { ...wire, secretFields: ["tenantPhrase", "planNote"] };
    delete kept.tenantPhrase;
    delete kept.planNote;
    assert.deepEqual(entry, kept);
    assert.deepEqual(secrets, { tenantPhrase: record.tenantPhrase, planNote: record.planNote });
    assert.deepEqual(readProfiles([entry]), [valid(entry)]);
    assert.equal(openRefusal(entry, declaringForm(true)), undefined);
    assert.deepEqual(toWireConnection(entry, secrets, classes), wire);
  });

  it("refuses to leave an empty declared secret in the entry, naming its path", () => {
    const wire = { ...declaringWire(), tenantPhrase: "" } as WireConnection;
    assert.throws(() => toEntry(wire, classesOf(declaringForm(true))), {
      message: "tenantPhrase is a secret field and cannot be saved in the setting.",
    });
  });

  it("an open refuses a setting key its engine stores as secret, by its path, never by its value", () => {
    const form = declaringForm(true);
    const { entry } = toEntry(declaringWire(), classesOf(form));
    const phrase = randomUUID();
    const sentence = (path: string) =>
      `Remove ${path} from this connection in your user settings: LibreDB keeps secrets in VS Code's secret storage and asks for them when it connects.`;
    const refusal = openRefusal({ ...entry, tenantPhrase: phrase } as ProfileEntry, form);
    assert.equal(refusal, sentence("tenantPhrase"));
    assert.equal(openRefusal({ ...entry, planNote: "" } as ProfileEntry, form), sentence("planNote"));
  });

  it("an open refuses a secretFields path its engine does not store as secret, naming it", () => {
    const form = declaringForm(true);
    const { entry } = toEntry(declaringWire(), classesOf(form));
    const listed = (path: string) => ({ ...entry, secretFields: [...(entry.secretFields ?? []), path] });
    const sentence = (path: string) =>
      `The connection tenant lists ${path} in secretFields, which Acme Form does not store as a secret: remove the connection and add it again.`;
    assert.equal(openRefusal(listed("viewNote"), form), sentence("viewNote"));
    // A name the engine does not declare at all.
    assert.equal(openRefusal(listed("tenantStray"), form), sentence("tenantStray"));
    // Core's own secret paths are the classification's, whatever the engine.
    assert.equal(openRefusal({ ...entry, secretFields: ["password"] }, form), undefined);
  });

  it("refuses both directions of a grant that changed since the connection was saved, moving nothing", () => {
    // Saved while viewNote was granted public, opened after the grant was withdrawn: its value sits in the setting.
    const { entry: savedReadable } = toEntry(declaringWire(), classesOf(declaringForm(true)));
    assert.match(openRefusal(savedReadable, declaringForm(false)) ?? "", /^Remove tenantRegion from this connection/);
    // Saved while no row granted it, so stored as secret, opened after a row grants it public.
    const { entry: savedSecret } = toEntry(declaringWire(), classesOf(declaringForm(false)));
    assert.deepEqual(savedSecret.secretFields, ["tenantRegion", "tenantPhrase", "viewNote", "planNote"]);
    assert.equal(
      openRefusal(savedSecret, declaringForm(true)),
      "The connection tenant lists tenantRegion in secretFields, which Acme Form does not store as a secret: remove the connection and add it again.",
    );
  });

  it("checks a declared path by the SDK schema's form of a declared field name", () => {
    const schema = JSON.parse(
      readFileSync(
        join(__dirname, "..", "..", "..", "..", "packages/provider-sdk/src/manifest/manifest.schema.json"),
        "utf8",
      ),
    ) as { $defs: { declaredFieldName: { pattern: string } } };
    assert.equal(DECLARED_FIELD_NAME.source, schema.$defs.declaredFieldName.pattern);
  });
});

/**
 * The eleven connection field names one engine states (#3309): a profile the extension saved before the names left
 * Studio's closed field vocabulary, MongoDB's authentication database readable in the setting and Elasticsearch's API
 * key pair in SecretStorage, listed in secretFields, each engine served by its committed package.
 */
describe("a profile saved by an earlier version, of an engine that states a field alone", () => {
  /** The form engines/list lists for `type`, served by its committed package. */
  const formOf = (type: string): EngineForm =>
    engineForm(committedPackageCatalog(`provider-${type}`).engines.get(type) as EngineRecord);

  it("opens MongoDB's readable authentication database with the value saved", () => {
    const authSource = `auth-${randomUUID()}`;
    const entry = { ...MONGO, authSource } as ProfileEntry;
    const form = formOf("mongodb");
    assert.deepEqual(readProfiles([entry]), [valid(entry)]);
    assert.equal(openRefusal(entry, form), undefined);
    const wire = toWireConnection(entry, { connectionString: SRV }, classesOf(form)) as unknown as Record<
      string,
      unknown
    >;
    assert.equal(wire.authSource, authSource);
    assert.deepEqual(toEntry(wire as unknown as WireConnection, classesOf(form)), {
      entry,
      secrets: { connectionString: SRV },
    });
  });

  it("opens Elasticsearch's API key pair from secret storage with the values saved", () => {
    const secrets = { apiKeyId: `key-id-${randomUUID()}`, apiKeySecret: randomUUID() };
    const entry = {
      id: "es1",
      name: "logs",
      type: "elasticsearch",
      host: "logs.internal",
      port: 9200,
      createdAt: "2026-12-02T09:00:00.000Z",
      secretFields: ["apiKeyId", "apiKeySecret"],
    } as ProfileEntry;
    const form = formOf("elasticsearch");
    assert.deepEqual(readProfiles([entry]), [valid(entry)]);
    assert.equal(openRefusal(entry, form), undefined);
    const wire = toWireConnection(entry, secrets, classesOf(form)) as unknown as Record<string, unknown>;
    assert.deepEqual([wire.apiKeyId, wire.apiKeySecret], [secrets.apiKeyId, secrets.apiKeySecret]);
    assert.deepEqual(toEntry(wire as unknown as WireConnection, classesOf(form)), { entry, secrets });
  });
});
