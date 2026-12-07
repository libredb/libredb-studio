/**
 * The connection composer (src/lib/db/connection-compose.ts): the one module that composes each fact of an engine's
 * connection a declaration may leave out, once for each form the connection travels in: the admitted declaration's
 * connection (`composeConnection`), its projected form entry (`composeFormEntry`) and its projected string entry
 * (`composeStringEntry`). Each default is read from the SDK's table of absent readings (`absentReading`), never written
 * here, so the test reads the defaults from the same table.
 *
 * The connection read is the smallest valid manifest's (packages/provider-sdk/src/manifest/smallest-manifest.json): the
 * members an engine that offers nothing optional must state, so every member a declaration may leave out is left out.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { ConnectionStringPaste, EngineDeclaration } from "@libredb/provider-sdk/manifest";
import { composeConnection, composeFormEntry, composeStringEntry } from "@/lib/db/connection-compose";
import type { ConnectionFormEntry } from "@/lib/db/engine-catalog/projection";

const SMALLEST_MANIFEST = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "..",
  "packages/provider-sdk/src/manifest/smallest-manifest.json",
);

/** The one engine the smallest valid manifest declares. */
function smallestEngine(): EngineDeclaration {
  const manifest = JSON.parse(readFileSync(SMALLEST_MANIFEST, "utf8")) as { engines: EngineDeclaration[] };
  return manifest.engines[0] as EngineDeclaration;
}

/** `engine`'s form entry as the projection copies it: each member it may leave out copied by omission. */
function formEntryOf(engine: EngineDeclaration): ConnectionFormEntry {
  const { connection } = engine;
  return {
    displayName: engine.displayName,
    defaults: connection.defaults,
    tls: connection.tls,
    dialog: connection.dialog,
    hostUriSchemes: connection.hostUriSchemes,
    fieldRules: connection.fieldRules,
    ...(connection.import === undefined ? {} : { import: connection.import }),
  };
}

/** A paste that reads a URL form and states neither its catch-all flag nor its form's query parameter. */
const URL_FORM_PASTE: NonNullable<ConnectionStringPaste> = {
  reader: null,
  formats: ["exampledb://host:port/database"],
  urlForm: { schemes: [{ scheme: "exampledb", defaultPort: 7000, tls: null }], user: true, database: true },
};

describe("composing an engine's connection", () => {
  test("a connection, its form entry and its string entry are each composed once, with every member a declaration may leave out at its default", () => {
    const engine = smallestEngine();
    const { connection } = engine;

    const composed = composeConnection(connection);
    expect(composed).toEqual({
      declaredFields: connection.declaredFields,
      seedOnly: connection.seedOnly,
      connectionString: { dialogOffersUri: connection.connectionString.dialogOffersUri },
      agentCredential: connection.agentCredential,
    });
    expect(Object.isFrozen(composed)).toBe(true);
    expect(Object.isFrozen(composed.connectionString)).toBe(true);

    const form = composeFormEntry(formEntryOf(engine));
    expect(form.dialog.shownWhen).toEqual(absentReading("engines[].connection.dialog.shownWhen"));
    expect(form.import).toBe(absentReading("engines[].connection.import"));
    expect(form.dialog.labels).toEqual(connection.dialog.labels);
    expect(Object.isFrozen(form)).toBe(true);
    expect(Object.isFrozen(form.dialog)).toBe(true);

    const none = composeStringEntry(connection.connectionString);
    expect(none).toEqual({ scheme: connection.connectionString.scheme, paste: null });
    expect(Object.isFrozen(none)).toBe(true);

    const read = composeStringEntry({ scheme: "exampledb", paste: URL_FORM_PASTE });
    expect(read.paste?.catchAll).toBe(absentReading("engines[].connection.connectionString.paste.catchAll"));
    expect(read.paste?.urlForm?.queryParameter).toBe(
      absentReading("engines[].connection.connectionString.paste.urlForm.queryParameter"),
    );
    expect(read.paste?.formats).toEqual(URL_FORM_PASTE.formats);
    expect(Object.isFrozen(read.paste)).toBe(true);
    expect(Object.isFrozen(read.paste?.urlForm)).toBe(true);
  });

  test("a member a declaration states is composed as it states it", () => {
    const stated = composeStringEntry({
      scheme: "exampledb",
      paste: {
        ...URL_FORM_PASTE,
        catchAll: true,
        urlForm: { ...(URL_FORM_PASTE.urlForm as NonNullable<typeof URL_FORM_PASTE.urlForm>), queryParameter: "key" },
      },
    });
    expect(stated.paste?.catchAll).toBe(true);
    expect(stated.paste?.urlForm?.queryParameter).toBe("key");

    const engine = smallestEngine();
    const shownWhen = [{ field: "database", when: { field: "host", equals: "local" } }];
    const declaredImport = { label: "Import an ExampleDB export", importer: "readExampleExport" };
    const form = composeFormEntry({
      ...formEntryOf(engine),
      dialog: { ...engine.connection.dialog, shownWhen },
      import: declaredImport,
    });
    expect(form.dialog.shownWhen).toEqual(shownWhen);
    expect(form.import).toEqual(declaredImport);
  });
});
