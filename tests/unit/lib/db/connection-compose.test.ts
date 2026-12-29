/**
 * The connection composer (src/lib/db/connection-compose.ts): the one module that composes each fact of an engine's
 * connection a declaration may leave out, once for each form the connection travels in: the admitted declaration's
 * connection (`composeConnection`), its projected form entry (`composeFormEntry`) and its projected string entry
 * (`composeStringEntry`). Each default is read from the SDK's table of absent readings (`absentReading`), never written
 * here, so the test reads the defaults from the same table.
 *
 * The connection read is the smallest valid manifest's (libredb-studio-plugins/sdk/src/manifest/smallest-manifest.json): the
 * members an engine that offers nothing optional must state, so every member a declaration may leave out is left out.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type AbsentReadingMember, absentReading } from "@libredb/provider-sdk/absent-readings";
import type {
  ConnectionStringReaderPaste,
  ConnectionStringUrlFormPaste,
  EngineDeclaration,
} from "@libredb/provider-sdk/manifest";
import { composeConnection, composeFormEntry, composeStringEntry } from "@/lib/db/connection-compose";
import type { ConnectionFormEntry } from "@/lib/db/engine-catalog/projection";
import { sdkSmallestManifestFile } from "../../../helpers/sdk-files";

const SMALLEST_MANIFEST = sdkSmallestManifestFile();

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
    ...(connection.defaults === undefined ? {} : { defaults: connection.defaults }),
    tls: connection.tls,
    ...(connection.dialog === undefined ? {} : { dialog: connection.dialog }),
    hostUriSchemes: connection.hostUriSchemes,
    ...(connection.fieldRules === undefined ? {} : { fieldRules: connection.fieldRules }),
    ...(connection.import === undefined ? {} : { import: connection.import }),
  };
}

/**
 * A paste that reads a URL form and states neither a reader, nor its catch-all flag, nor its form's query parameter,
 * nor its scheme's TLS mode.
 */
const URL_FORM_PASTE: ConnectionStringUrlFormPaste = {
  formats: ["exampledb://host:port/database"],
  urlForm: { schemes: [{ scheme: "exampledb", defaultPort: 7000 }], user: true, database: true },
};

/** The smallest engine's connection with `member` left out: a copy, so the fixture read stays as it is. */
function connectionWithout(member: string): EngineDeclaration["connection"] {
  const connection: Partial<Record<string, unknown>> = { ...structuredClone(smallestEngine().connection) };
  delete connection[member];
  return connection as unknown as EngineDeclaration["connection"];
}

/** The smallest engine's connection form entry with `member`, one of the dialog's, left out. */
function formEntryWithoutDialogMember(member: string): ConnectionFormEntry {
  const entry = formEntryOf(smallestEngine());
  const dialog: Partial<Record<string, unknown>> = { ...entry.dialog };
  delete dialog[member];
  return { ...entry, dialog: dialog as unknown as ConnectionFormEntry["dialog"] };
}

/** The smallest engine's connection form entry with one rule, on the host, that states only a length range. */
function formEntryWithRangedRule(): ConnectionFormEntry {
  const charRange = { min: 1, max: 253, sentence: "The host is at most 253 characters." };
  return { ...formEntryOf(smallestEngine()), fieldRules: [{ field: "host", charRange }] };
}

/** A paste a named reader reads, claiming its own scheme, that states no catch-all flag. */
const READER_PASTE: ConnectionStringReaderPaste = {
  reader: "pasteReader",
  formats: ["exampledb://host:port/database"],
  claims: ["exampledb://"],
};

/** `paste`'s URL form as `composeStringEntry` composes it; raises where it composes no URL form. */
function composedUrlForm(paste: ConnectionStringUrlFormPaste) {
  const composed = composeStringEntry({ paste }).paste;
  if (composed === null || !("urlForm" in composed)) throw new Error("a URL form paste composed no URL form");
  return composed.urlForm;
}

/** `URL_FORM_PASTE` with `member` of its URL form left out. */
function pasteWithoutFormMember(member: "user" | "database"): ConnectionStringUrlFormPaste {
  const urlForm = { ...URL_FORM_PASTE.urlForm };
  delete urlForm[member];
  return { ...URL_FORM_PASTE, urlForm };
}

const CONNECTION = "engines[].connection";
// Each member a declaration may leave out, by its path in the table of absent readings, and its composed value read
// from a connection, form entry or string entry that leaves it out.
const LEFT_OUT: readonly (readonly [AbsentReadingMember, () => unknown])[] = [
  [`${CONNECTION}.declaredFields`, () => composeConnection(connectionWithout("declaredFields")).declaredFields],
  [`${CONNECTION}.seedOnly`, () => composeConnection(connectionWithout("seedOnly")).seedOnly],
  [
    `${CONNECTION}.connectionString.accepted`,
    () => composeConnection(connectionWithout("connectionString")).connectionString.accepted,
  ],
  [
    `${CONNECTION}.connectionString.dialogOffersUri`,
    () => composeConnection(connectionWithout("connectionString")).connectionString.dialogOffersUri,
  ],
  [`${CONNECTION}.agentCredential`, () => composeConnection(connectionWithout("agentCredential")).agentCredential],
  [
    `${CONNECTION}.readsTrustMaterial`,
    () => composeConnection(connectionWithout("readsTrustMaterial")).readsTrustMaterial,
  ],
  [`${CONNECTION}.serverLevel`, () => composeConnection(connectionWithout("serverLevel")).serverLevel],
  [`${CONNECTION}.refused`, () => composeConnection(connectionWithout("refused")).refused],
  [
    `${CONNECTION}.credentialWarnings`,
    () => composeConnection(connectionWithout("credentialWarnings")).credentialWarnings,
  ],
  [`${CONNECTION}.connectBudgetMs`, () => composeConnection(connectionWithout("connectBudgetMs")).connectBudgetMs],
  [
    `${CONNECTION}.fieldRules`,
    () => {
      const entry: Partial<Record<string, unknown>> = { ...formEntryOf(smallestEngine()) };
      delete entry.fieldRules;
      return composeFormEntry(entry as unknown as ConnectionFormEntry).fieldRules;
    },
  ],
  [`${CONNECTION}.fieldRules[].required`, () => composeFormEntry(formEntryWithRangedRule()).fieldRules[0]?.required],
  [`${CONNECTION}.fieldRules[].format`, () => composeFormEntry(formEntryWithRangedRule()).fieldRules[0]?.format],
  ...(
    ["labels", "hints", "placeholders", "options", "order", "absentValues", "containerField", "loginContainer"] as const
  ).map(
    (member) =>
      [
        `${CONNECTION}.dialog.${member}` as AbsentReadingMember,
        () => composeFormEntry(formEntryWithoutDialogMember(member)).dialog[member],
      ] as const,
  ),
  [
    `${CONNECTION}.hostUriSchemes`,
    () => {
      const entry: Partial<Record<string, unknown>> = { ...formEntryOf(smallestEngine()) };
      delete entry.hostUriSchemes;
      return composeFormEntry(entry as unknown as ConnectionFormEntry).hostUriSchemes;
    },
  ],
  [`${CONNECTION}.connectionString.scheme`, () => composeStringEntry({}).scheme],
  [`${CONNECTION}.connectionString.paste`, () => composeStringEntry({}).paste],
  [`${CONNECTION}.connectionString.seedCheck`, () => composeStringEntry({}).seedCheck],
  [`${CONNECTION}.connectionString.paste.urlForm.user`, () => composedUrlForm(pasteWithoutFormMember("user")).user],
  [
    `${CONNECTION}.connectionString.paste.urlForm.database`,
    () => composedUrlForm(pasteWithoutFormMember("database")).database,
  ],
  [`${CONNECTION}.connectionString.paste.urlForm.schemes[].tls`, () => composedUrlForm(URL_FORM_PASTE).schemes[0]?.tls],
];

describe("composing an engine's connection", () => {
  test("a connection, its form entry and its string entry are each composed once, with every member a declaration may leave out at its default", () => {
    const engine = smallestEngine();
    const { connection } = engine;

    const composed = composeConnection(connection);
    expect(composed).toEqual({
      declaredFields: absentReading("engines[].connection.declaredFields"),
      seedOnly: absentReading("engines[].connection.seedOnly"),
      connectionString: {
        accepted: absentReading("engines[].connection.connectionString.accepted"),
        dialogOffersUri: absentReading("engines[].connection.connectionString.dialogOffersUri"),
      },
      agentCredential: absentReading("engines[].connection.agentCredential"),
      readsTrustMaterial: absentReading("engines[].connection.readsTrustMaterial"),
      serverLevel: absentReading("engines[].connection.serverLevel"),
      refused: absentReading("engines[].connection.refused"),
      credentialWarnings: absentReading("engines[].connection.credentialWarnings"),
      connectBudgetMs: absentReading("engines[].connection.connectBudgetMs"),
    });
    expect(Object.isFrozen(composed)).toBe(true);
    expect(Object.isFrozen(composed.connectionString)).toBe(true);

    const form = composeFormEntry(formEntryOf(engine));
    expect(form.dialog.shownWhen).toEqual(absentReading("engines[].connection.dialog.shownWhen"));
    expect(form.import).toBe(absentReading("engines[].connection.import"));
    expect(form.dialog.labels).toEqual(absentReading("engines[].connection.dialog.labels"));
    expect(form.hostUriSchemes).toEqual(absentReading("engines[].connection.hostUriSchemes"));
    expect(form.fieldRules).toEqual(absentReading("engines[].connection.fieldRules"));
    expect(Object.isFrozen(form)).toBe(true);
    expect(Object.isFrozen(form.dialog)).toBe(true);

    const none = composeStringEntry(connection.connectionString);
    expect(none).toEqual({
      scheme: absentReading("engines[].connection.connectionString.scheme"),
      paste: absentReading("engines[].connection.connectionString.paste"),
      seedCheck: absentReading("engines[].connection.connectionString.seedCheck"),
    });
    expect(Object.isFrozen(none)).toBe(true);

    const read = composeStringEntry({ scheme: "exampledb", paste: URL_FORM_PASTE });
    expect(read.paste?.catchAll).toBe(absentReading("engines[].connection.connectionString.paste.catchAll"));
    const urlForm = composedUrlForm(URL_FORM_PASTE);
    expect(urlForm.queryParameter).toBe(
      absentReading("engines[].connection.connectionString.paste.urlForm.queryParameter"),
    );
    expect(urlForm.schemes[0]?.tls).toBe(
      absentReading("engines[].connection.connectionString.paste.urlForm.schemes[].tls"),
    );
    expect(read.paste?.formats).toEqual(URL_FORM_PASTE.formats);
    expect(Object.isFrozen(read.paste)).toBe(true);
    expect(Object.isFrozen(urlForm)).toBe(true);
  });

  test.each(LEFT_OUT)("a declaration that leaves out %s composes it at its absent reading", (member, composed) => {
    const value = composed();
    expect(value).not.toBeUndefined();
    expect(value).toEqual(absentReading(member));
  });

  test("a paste composes by its branch: a URL form states no reader and no claims, a named reader no URL form", () => {
    const form = composeStringEntry({ paste: URL_FORM_PASTE }).paste;
    expect(form === null ? [] : Object.keys(form).sort()).toEqual(["catchAll", "formats", "urlForm"]);

    const reader = composeStringEntry({ paste: READER_PASTE }).paste;
    expect(reader).toEqual({
      ...READER_PASTE,
      catchAll: absentReading("engines[].connection.connectionString.paste.catchAll"),
    });
    expect(Object.isFrozen(reader)).toBe(true);
    // The control: a catch-all flag the reader's paste states is composed as it states it.
    expect(composeStringEntry({ paste: { ...READER_PASTE, catchAll: true } }).paste?.catchAll).toBe(true);
  });

  test("a connection that leaves its connection string out accepts none, offers no URI and reads no paste", () => {
    const connection = connectionWithout("connectionString");

    expect(composeConnection(connection).connectionString).toEqual({ accepted: false, dialogOffersUri: false });
    expect(composeStringEntry(connection.connectionString)).toEqual({ scheme: null, paste: null, seedCheck: null });
    // The control: an acceptance and a box the record states are composed as it states them.
    const stated = composeConnection({ ...connection, connectionString: { accepted: true, dialogOffersUri: true } });
    expect(stated.connectionString).toEqual({ accepted: true, dialogOffersUri: true });
  });

  test("a connection that leaves its defaults out fills in no port and no host", () => {
    const entry: Partial<Record<string, unknown>> = { ...formEntryOf(smallestEngine()) };
    delete entry.defaults;
    const { defaults } = composeFormEntry(entry as unknown as ConnectionFormEntry);

    expect(defaults).toEqual({
      port: absentReading("engines[].connection.defaults.port"),
      host: absentReading("engines[].connection.defaults.host"),
    });
    expect(defaults).toEqual({ port: null, host: null });
    expect(Object.isFrozen(defaults)).toBe(true);
    // The control: a default the record states is composed as it states it, and the one it leaves out at its none.
    const stated = composeFormEntry({ ...formEntryOf(smallestEngine()), defaults: { port: 7000 } });
    expect(stated.defaults).toEqual({ port: 7000, host: null });
  });

  test("a field rule that leaves its range out refuses no length", () => {
    const [rule] = composeFormEntry({
      ...formEntryOf(smallestEngine()),
      fieldRules: [{ field: "host", required: "Enter a host." }],
    }).fieldRules;

    expect(rule?.charRange).toBeNull();
    expect(rule?.charRange).toBe(absentReading("engines[].connection.fieldRules[].charRange"));
    // The control: a range the rule states is composed as it states it.
    const charRange = { min: 1, max: 253, sentence: "The host is at most 253 characters." };
    expect(composeFormEntry(formEntryWithRangedRule()).fieldRules[0]?.charRange).toEqual(charRange);
  });

  test("a dialog that leaves its order out draws the engine's own order, and one that leaves its absent values out states none", () => {
    const entry = formEntryOf(smallestEngine());
    const withoutDialog: Partial<Record<string, unknown>> = { ...entry };
    delete withoutDialog.dialog;
    const labelled = { ...entry, dialog: { labels: [{ field: "host", text: "Server" }] } } as ConnectionFormEntry;

    // A dialog left out whole and one that states only a label compose the same order and absent values: no order, so
    // the dialog draws the fields in the order the engine lists them, and no absent value.
    for (const form of [
      composeFormEntry(withoutDialog as unknown as ConnectionFormEntry),
      composeFormEntry(labelled),
    ]) {
      expect(form.dialog.order).toEqual([]);
      expect(form.dialog.order).toBe(absentReading("engines[].connection.dialog.order"));
      expect(form.dialog.absentValues).toEqual([]);
      expect(form.dialog.absentValues).toBe(absentReading("engines[].connection.dialog.absentValues"));
    }
    expect(composeFormEntry(labelled).dialog.labels).toEqual([{ field: "host", text: "Server" }]);
    // The control: an order and an absent value a dialog states are composed as it states them.
    const stated = composeFormEntry({
      ...entry,
      dialog: { order: ["database", "host"], absentValues: [{ field: "host", value: "local" }] },
    } as ConnectionFormEntry);
    expect(stated.dialog.order).toEqual(["database", "host"]);
    expect(stated.dialog.absentValues).toEqual([{ field: "host", value: "local" }]);
  });

  test("a member a declaration states is composed as it states it", () => {
    const statedPaste: ConnectionStringUrlFormPaste = {
      ...URL_FORM_PASTE,
      catchAll: true,
      urlForm: { ...URL_FORM_PASTE.urlForm, queryParameter: "key" },
    };
    const stated = composeStringEntry({ scheme: "exampledb", paste: statedPaste });
    expect(stated.paste?.catchAll).toBe(true);
    expect(composedUrlForm(statedPaste).queryParameter).toBe("key");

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

    // The engine-authored guards and the connect budget a declaration states are composed as it states them.
    const refused = [{ field: "apiKeyId" as const, refusal: "ExampleDB takes no API key." }];
    const credentialWarnings = [{ kind: "no-secret" as const, message: "ExampleDB is reached with no secret." }];
    const guarded = composeConnection({ ...engine.connection, refused, credentialWarnings, connectBudgetMs: 90_000 });
    expect([guarded.refused, guarded.credentialWarnings, guarded.connectBudgetMs]).toEqual([
      refused,
      credentialWarnings,
      90_000,
    ]);
    const format = { pattern: { source: "^[a-z]+$", flags: "" as const }, sentence: "Lower-case letters only." };
    const ruled = composeFormEntry({
      ...formEntryOf(engine),
      fieldRules: [{ field: "host", required: "Enter a host.", format }],
    });
    expect(ruled.fieldRules).toEqual([{ field: "host", required: "Enter a host.", format, charRange: null }]);
    expect(composeStringEntry({ seedCheck: "checkSeed" }).seedCheck).toBe("checkSeed");
  });
});
