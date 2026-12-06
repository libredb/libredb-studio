/**
 * A served engine whose paste names a reader its provider package exports (`connection.connectionString.paste.reader`
 * with its `claims`): the browser and the VS Code extension claim a text for it by the declared prefixes alone, data
 * with no package code, and read it on Studio's server, where the package's reader runs. The served walk keeps its
 * order: the declared claims and URL forms first, every catch-all last.
 *
 * Every engine here is a planted `acme<case>` engine whose manifest the SDK's validator admitted, every host a reserved
 * example name, and every password or marker generated at run time.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { parsePaste, readPaste, type ServerPasteAnswer } from "@/lib/connection-string-parser";
import { type PasteSource, servedPasteRows } from "@/lib/db/connection-string";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import { admittedManifest, withUrlForm } from "../../../helpers/package-catalog";

/** A served engine `id` whose admitted manifest names the paste reader `pasteReader` claiming `claims`. */
function readerSource(id: string, claims: readonly string[], catchAll = false) {
  const [engine] = admittedManifest(id, (declared) => {
    declared.connection.connectionString = {
      accepted: true,
      dialogOffersUri: false,
      scheme: null,
      urlTls: null,
      paste: { reader: "pasteReader", catchAll, formats: [`${id}://`, "Server=... (ADO.NET)"], claims: [...claims] },
      seedCheck: null,
    };
  }).engines;
  if (engine === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
  const client = {
    connectionString: engine.connection.connectionString,
    displayName: id,
    location: "external" as const,
  };
  return { id, client } satisfies PasteSource;
}

/** A served engine `id` whose admitted manifest states a URL form of the one scheme `id`. */
function formSource(id: string, catchAll = false): PasteSource {
  const [engine] = admittedManifest(id, withUrlForm({ schemes: [[id, 7000, null]] }, { catchAll })).engines;
  if (engine === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
  return { id, client: { connectionString: engine.connection.connectionString } };
}

describe("a served paste read on the server", () => {
  test("a named reader's row claims by its declared prefixes in the browser, with no package code", () => {
    const source = readerSource("acmepasteown", ["acmepasteown://", "server="]);
    const rows = servedPasteRows([source]);
    expect(rows.map(({ type, reads }) => [type, reads])).toEqual([["acmepasteown", "server"]]);
    const [row] = rows;
    if (row === undefined || row.reads !== "server") throw new Error("the reader's row is not read on the server");
    // A text is claimed where it starts with a declared prefix, its first characters compared without letter case.
    for (const text of ["acmepasteown://db.example.test", "Server=db.example.test;Database=shop", "SERVER=x"]) {
      expect({ text, claimed: row.paste.claims(text) }).toEqual({ text, claimed: true });
    }
    for (const text of ["acmepasteown:/db", "other://db.example.test", " Server=x", "Serve=x", ""]) {
      expect({ text, claimed: row.paste.claims(text) }).toEqual({ text, claimed: false });
    }
    // The row is data: frozen, with the declared catch-all flag and formats, and no reader of the browser.
    expect(Object.isFrozen(row)).toBe(true);
    expect(Object.isFrozen(row.paste)).toBe(true);
    expect([row.paste.catchAll, row.paste.formats]).toEqual([false, ["acmepasteown://", "Server=... (ADO.NET)"]]);
    expect(Object.keys(row.paste).sort()).toEqual(["catchAll", "claims", "formats"]);
    // The Paste URL box names its formats.
    expect(pasteFormatsText([source])).toBe("acmepasteown://, Server=... (ADO.NET)");
  });

  test("the walk keeps its order: a declared claim and a URL form before every catch-all reader", () => {
    const catchAll = readerSource("acmepasteall", ["http://", "https://"], true);
    const form = formSource("acmepasteform");
    const own = readerSource("acmepastenamed", ["acmepastenamed://"]);
    expect(servedPasteRows([catchAll, form, own]).map(({ type }) => type)).toEqual([
      "acmepasteform",
      "acmepastenamed",
      "acmepasteall",
    ]);
  });

  test("a claimed text is read by the server reader once, its fields and sentences filling the parsed connection", () => {
    const secret = randomUUID();
    const rows = servedPasteRows([readerSource("acmepasteown", ["acmepasteown://"])]);
    const asked: [string, string][] = [];
    const answer: ServerPasteAnswer = {
      outcome: "read",
      fields: { host: "db.example.test", port: "7443", password: secret, warehouse: "compute", role: "reader" },
      notices: ["The application name was applied.", PROVIDER_TEXT_WITHHELD],
      cautions: ["The proxy parameter was not applied."],
    };
    const parsed = parsePaste(`  ACMEPASTEOWN://db.example.test  `, rows, (type, text) => {
      asked.push([type, text]);
      return answer;
    });
    expect(asked).toEqual([["acmepasteown", "acmepasteown://db.example.test"]]);
    expect(parsed).toEqual({
      type: "acmepasteown",
      host: "db.example.test",
      port: "7443",
      password: secret,
      warehouse: "compute",
      fields: { role: "reader" },
      notice: `The application name was applied. ${PROVIDER_TEXT_WITHHELD}`,
      cautions: ["The proxy parameter was not applied."],
    } as never);
    // A refusal, a failure and a refusal of the request are read as refusals of the paste.
    const refusalOf = (served: ServerPasteAnswer) => parsePaste("acmepasteown://x", rows, () => served);
    expect(refusalOf({ outcome: "refused", sentence: "Paste it without its token.", discardPaste: true })).toEqual({
      type: "acmepasteown",
      refusal: "Paste it without its token.",
      discardPaste: true,
    } as never);
    expect(refusalOf({ outcome: "refused", sentence: "Not this form.", discardPaste: false })).toEqual({
      type: "acmepasteown",
      refusal: "Not this form.",
    } as never);
    expect(refusalOf({ outcome: "failed" })).toEqual({
      type: "acmepasteown",
      refusal: "The pasted connection string could not be read.",
    } as never);
    expect(refusalOf({ error: "Custom connections are disabled on this server" })).toEqual({
      type: "acmepasteown",
      refusal: "Custom connections are disabled on this server",
    } as never);
  });

  test("an unclaimed answer moves on to the next row that claims the text, and none left reads nothing", async () => {
    const rows = servedPasteRows([
      readerSource("acmepasteall", ["https://"], true),
      formSource("acmepastewebform", true),
      readerSource("acmepastefirst", ["https://first."]),
    ]);
    const asked: string[] = [];
    const parsed = await readPaste("https://first.example.test", rows, async (type) => {
      asked.push(type);
      return { outcome: "unclaimed" };
    });
    expect(asked).toEqual(["acmepastefirst", "acmepasteall"]);
    expect(parsed).toBeNull();
    // A server row with no server reader handed is a defect, raised by name.
    expect(() => parsePaste("https://first.example.test", rows)).toThrow(
      "acmepastefirst reads its paste on Studio's server, and no server reader was handed to read it",
    );
  });
});
