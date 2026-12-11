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
import { readServedPaste } from "@/lib/api/connection-paste";
import {
  firstPasteClaimant,
  NO_SERVER_PASTE,
  parsePaste,
  readPaste,
  type ServerPasteAnswer,
} from "@/lib/connection-string-parser";
import { type PasteSource, servedPasteRows } from "@/lib/db/connection-string";
import { type ConnectionStringEntry, projectConnectionStrings } from "@/lib/db/engine-catalog/projection";
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { admittedManifest, withUrlForm } from "../../../helpers/package-catalog";

/**
 * `engine`'s connection string entry as Studio serves it (`projectConnectionStrings`), with no member where it states
 * none.
 */
function entryOf(engine: EngineDeclaration): ConnectionStringEntry {
  return projectConnectionStrings([engine])[engine.id];
}
/** A served engine `id` whose admitted manifest names the paste reader `pasteReader` claiming `claims`. */
function readerSource(id: string, claims: readonly string[], catchAll = false) {
  const [engine] = admittedManifest(id, (declared) => {
    declared.connection.connectionString = {
      paste: {
        reader: "pasteReader",
        // A paste that claims no generic transport scheme leaves the flag out.
        ...(catchAll ? { catchAll: true as const } : {}),
        formats: [`${id}://`, "Server=... (ADO.NET)"],
        claims: [...claims],
      },
    };
  }).engines;
  if (engine === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
  const client = {
    connectionString: entryOf(engine),
    displayName: id,
    location: "external" as const,
  };
  return { id, client } satisfies PasteSource;
}

/** A served engine `id` whose admitted manifest states a URL form of the one scheme `id`. */
function formSource(id: string, catchAll = false): PasteSource {
  const [engine] = admittedManifest(id, withUrlForm({ schemes: [[id, 7000, null]] }, { catchAll })).engines;
  if (engine === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
  return { id, client: { connectionString: entryOf(engine) } };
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

  test("a paste that states no catch-all keeps its place and a URL form with no query parameter fills no password", () => {
    // Each engine leaves the member out, an engine's only spelling of none (#3247, #3252).
    const [named] = admittedManifest("acmepastebare", (declared) => {
      declared.connection.connectionString = {
        paste: { reader: "pasteReader", formats: ["acmepastebare://"], claims: ["acmepastebare://"] },
      };
    }).engines;
    const [form] = admittedManifest("acmepasteplain", (declared) => {
      declared.connection.connectionString = {
        scheme: "acmepasteplain",
        paste: {
          formats: ["acmepasteplain://"],
          urlForm: { schemes: [{ scheme: "acmepasteplain", defaultPort: 7000 }] },
        },
      };
    }).engines;
    if (named === undefined || form === undefined) throw new Error("a planted manifest has no engine");
    const source = (engine: typeof named): PasteSource => ({
      id: engine.id,
      client: { connectionString: entryOf(engine) },
    });
    const catchAll = readerSource("acmepastewide", ["https://"], true);

    const rows = servedPasteRows([catchAll, source(named), source(form)]);
    expect(rows.map(({ type, paste }) => [type, paste.catchAll])).toEqual([
      ["acmepastebare", false],
      ["acmepasteplain", false],
      ["acmepastewide", true],
    ]);
    const plain = rows.find(({ type }) => type === "acmepasteplain");
    if (plain === undefined || plain.reads !== "browser")
      throw new Error("the URL form's row is not read in the browser");
    const ticket = randomUUID();
    expect(plain.paste.parse(`acmepasteplain://db.example.test/?password=${ticket}`)).toEqual({
      type: "acmepasteplain",
      host: "db.example.test",
      port: "7000",
    });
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

  test("a bare host no row claims is offered as its https:// URL to the server readers that are no catch-all (HATA-018)", async () => {
    const rows = servedPasteRows([
      readerSource("acmepasteall", ["https://"], true),
      readerSource("acmepasteother", ["acmepasteother://"]),
      readerSource("acmepastehost", ["https://"]),
      formSource("acmepastewebform", true),
    ]);
    const asked: [string, string][] = [];
    const answer = (outcome: "read" | "unclaimed") => async (type: string, text: string) => {
      asked.push([type, text]);
      return outcome === "read"
        ? ({ outcome, fields: { host: "Acct.example.test" }, notices: [], cautions: [] } as const)
        : ({ outcome } as const);
    };
    expect(firstPasteClaimant(" Acct.example.test ", rows)?.type).toBe("acmepastehost");
    expect(await readPaste(" Acct.example.test ", rows, answer("read"))).toEqual({
      type: "acmepastehost",
      host: "Acct.example.test",
    });
    expect(await readPaste("acct.example.test", rows, answer("unclaimed"))).toBeNull();
    expect(asked).toEqual([
      ["acmepastehost", "https://Acct.example.test"],
      ["acmepastehost", "https://acct.example.test"],
    ]);
    // A text that is no bare dotted host is offered to nobody under a scheme it does not hold.
    for (const text of [
      "word",
      "acct.example.test/",
      "acct.example.test:443",
      "a b.example.test",
      "u@h.example.test",
      "ftp://h.example.test",
      "h..test",
    ]) {
      expect({ text, first: firstPasteClaimant(text, rows) }).toEqual({ text, first: undefined });
    }
    // No such reader served: nothing is claimed.
    expect(
      firstPasteClaimant("acct.example.test", servedPasteRows([formSource("acmepastewebform", true)])),
    ).toBeUndefined();
  });

  test("an engine that states no paste has no paste row and its server route refuses, and a URL form that leaves user, database or a scheme's TLS out fills none of them", () => {
    // Each engine leaves the member out, an engine's only spelling of none (#3252).
    const manifest = admittedManifest("acmepasteabsent", (declared) => {
      delete declared.connection.connectionString;
    });
    const [absent] = manifest.engines;
    if (absent === undefined) throw new Error("the planted manifest of acmepasteabsent has no engine");
    expect(servedPasteRows([{ id: absent.id, client: { connectionString: entryOf(absent) } }])).toEqual([]);
    // The route reads the engine's admitted declaration only, and refuses before any package code runs.
    const record = { id: absent.id, source: { package: { manifest } } } as unknown as EngineRecord;
    expect(readServedPaste(record, "acmepasteabsent://db.example.test")).toEqual({
      kind: "refused",
      status: 400,
      sentence: NO_SERVER_PASTE,
    });

    const [bare] = admittedManifest("acmepastelean", (declared) => {
      declared.connection.fields = ["host", "port", "user", "password", "database"];
      declared.connection.connectionString = {
        paste: {
          formats: ["acmepastelean://"],
          urlForm: { schemes: [{ scheme: "acmepastelean", defaultPort: 7000 }] },
        },
      };
    }).engines;
    if (bare === undefined) throw new Error("the planted manifest of acmepastelean has no engine");
    const [row] = servedPasteRows([{ id: bare.id, client: { connectionString: entryOf(bare) } }]);
    if (row === undefined || row.reads !== "browser") throw new Error("the URL form's row is not read in the browser");
    const ticket = randomUUID();
    expect(row.paste.parse(`acmepastelean://reader:${ticket}@db.example.test:7100/shop`)).toEqual({
      type: "acmepastelean",
      host: "db.example.test",
      port: "7100",
      password: ticket,
    });
  });
});
