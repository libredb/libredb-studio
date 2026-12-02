/**
 * A paste read from a served engine's declared URL form (docs/providers/CONTRACT.md, clauses M-40, M-41 and M-95):
 * Studio's own URL reader reads the form as data, so a provider package's engine reads a pasted URL with no package
 * code, and the served walk offers each paste to Studio's bundled readers that claim their own spellings, then to the
 * declared forms, then to every catch-all.
 *
 * Every engine here is a planted `acme<case>` engine whose manifest the SDK's validator admitted, every host a reserved
 * example name, and every password or marker generated at run time.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { parsePaste } from "@/lib/connection-string-parser";
import {
  CONNECTION_STRING_FUNCTIONS,
  CONNECTION_STRING_PASTE_OVERLAPS,
  CONNECTION_STRING_PASTES,
  composeServedPaste,
  type PasteSource,
  servedPasteRows,
} from "@/lib/db/connection-string";
import type { ConnectionStringPaste } from "@/lib/db/connection-string/types";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { admittedManifest, type PlantedUrlForm, withUrlForm } from "../../../helpers/package-catalog";

/** A served engine `id` whose admitted manifest states `form` as its paste, as the catalog serves its client facts. */
function formSource(id: string, form: PlantedUrlForm, catchAll = false): PasteSource {
  const [engine] = admittedManifest(id, withUrlForm(form, { catchAll })).engines;
  if (engine === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
  return { id, client: { connectionString: engine.connection.connectionString } };
}

/** A served engine `id` whose admitted manifest names the paste reader `pasteReader`, with a scheme of its own. */
function namedReaderSource(id: string): PasteSource {
  const [engine] = admittedManifest(id, (declared) => {
    declared.connection.connectionString = {
      accepted: true,
      dialogOffersUri: false,
      scheme: id,
      urlTls: null,
      paste: { reader: "pasteReader", catchAll: false, formats: [`${id}://`] },
      seedCheck: null,
    };
  }).engines;
  if (engine === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
  return { id, client: { connectionString: engine.connection.connectionString } };
}

/** One scheme, port 7443, TLS require, its password carried by `?ticket=`, no user and no database. */
const ONE_SCHEME: PlantedUrlForm = { schemes: [["acmeurlform", 7443, "require"]], queryParameter: "ticket" };

/** Three schemes with their own ports and TLS, the first leaving TLS alone, reading the user and the database. */
const THREE_SCHEMES: PlantedUrlForm = {
  schemes: [
    ["acmeurlthree", 8123, null],
    ["acmeurlthree+http", 8123, "disable"],
    ["acmeurlthree+https", 8443, "require"],
  ],
  user: true,
  database: true,
};

/** `text` parsed by the served walk over `sources` alone. */
const pasted = (text: string, ...sources: PasteSource[]) => parsePaste(text, servedPasteRows(sources));

/** The composed paste of `source`, which must read one. */
function pasteOf(source: PasteSource): ConnectionStringPaste {
  const paste = composeServedPaste(source, CONNECTION_STRING_FUNCTIONS);
  if (paste === null) throw new Error(`${source.id} composes no paste`);
  return paste;
}

describe("a declared URL form", () => {
  test("a package engine's declared URL form fills the form: the default port, the secret from its query parameter or the URL's password, and the fixed TLS mode", () => {
    const source = formSource("acmeurlform", ONE_SCHEME);
    const marker = randomUUID();
    const other = `${randomUUID()} /@:%`;
    const encoded = encodeURIComponent(other);

    const fromParameter = pasted(`acmeurlform://db.example.test?ticket=${marker}`, source);
    expect(fromParameter).toEqual({
      type: "acmeurlform",
      host: "db.example.test",
      port: "7443",
      password: marker,
      sslMode: "require",
    } as unknown as ReturnType<typeof parsePaste>);
    expect(Object.keys(fromParameter ?? {}).sort()).toEqual(["host", "password", "port", "sslMode", "type"]);

    expect(pasted(`acmeurlform://db.example.test:9001?ticket=${marker}`, source)?.port).toBe("9001");
    expect(pasted(`acmeurlform://ignored:${encoded}@db.example.test`, source)?.password).toBe(other);
    expect(pasted(`acmeurlform://ignored:${encoded}@db.example.test?ticket=${marker}`, source)?.password).toBe(marker);
    expect(pasted(`acmeurlform://db.example.test?ticket=${marker}&ticket=${randomUUID()}`, source)?.password).toBe(
      marker,
    );
    expect(pasted(`acmeurlform://ignored:${encoded}@db.example.test?ticket=`, source)?.password).toBe("");
    const otherCase = pasted(`acmeurlform://db.example.test?TICKET=${marker}`, source);
    expect(otherCase?.host).toBe("db.example.test");
    expect(otherCase).not.toHaveProperty("password");
    // The scheme's letter case is the parser's to drop, as for every reader.
    expect(pasted(`AcmeUrlForm://db.example.test?ticket=${marker}`, source)?.password).toBe(marker);
    expect(pasted("acmeurlform://", source)).toEqual({
      type: "acmeurlform",
      host: "localhost",
      port: "7443",
      sslMode: "require",
    } as unknown as ReturnType<typeof parsePaste>);
  });

  test("a form with three schemes reads each with its own default port and TLS word, and a catch-all form is offered a paste after every other reader", () => {
    const source = formSource("acmeurlthree", THREE_SCHEMES);
    const secret = randomUUID();

    const plain = pasted(`acmeurlthree://app:${secret}@db.example.test/shop`, source);
    expect(plain).toEqual({
      type: "acmeurlthree",
      host: "db.example.test",
      port: "8123",
      user: "app",
      password: secret,
      database: "shop",
    } as unknown as ReturnType<typeof parsePaste>);
    expect(plain).not.toHaveProperty("sslMode");
    expect(pasted(`acmeurlthree+http://app:${secret}@db.example.test/shop`, source)).toMatchObject({
      port: "8123",
      sslMode: "disable",
    });
    expect(pasted(`acmeurlthree+https://app:${secret}@db.example.test/shop`, source)).toMatchObject({
      port: "8443",
      sslMode: "require",
    });
    expect(pasted(`acmeurlthree+https://a%20b:${secret}@db.example.test/my%20db`, source)).toMatchObject({
      user: "a b",
      database: "my db",
    });
    expect(pasted(`acmeurlthree://db.example.test/%zz`, source)?.database).toBe("%zz");

    // The walk: the bundled readers that claim their own spellings, then the declared forms, then every catch-all.
    const catchAll = formSource("acmeurlcatch", { schemes: [["acmeurlcatch", 9000, null]] }, true);
    const rows = servedPasteRows([catchAll, ...LEGACY_ENGINES.values(), source]);
    const bundled = CONNECTION_STRING_PASTES.map(({ type }) => type);
    const bundledCatchAlls = CONNECTION_STRING_PASTES.filter(({ paste }) => paste.catchAll).map(({ type }) => type);
    expect(rows.map(({ type }) => type)).toEqual([
      ...bundled.filter((type) => !bundledCatchAlls.includes(type)),
      "acmeurlthree",
      ...bundledCatchAlls,
      "acmeurlcatch",
    ]);
    // A bundled row that claims a catch-all's text on its own host still reads it first: every overlap of the bundled
    // walk keeps its answer with the declared forms walked beside it.
    const texts = [
      ...CONNECTION_STRING_PASTES.flatMap(({ paste }) =>
        paste.formats
          .filter((text) => /^[a-z][a-z0-9+.-]*:\/\/$/.test(text))
          .map((format) => `${format}db.example.test`),
      ),
      ...CONNECTION_STRING_PASTE_OVERLAPS.map(({ text }) => text),
    ];
    for (const text of texts) {
      expect<string | undefined>(parsePaste(text, rows)?.type).toBe(parsePaste(text, CONNECTION_STRING_PASTES)?.type);
    }
  });

  test("a form reads the user and the path only where it says so, and never decodes a part it does not read", () => {
    const secret = randomUUID();
    const unread = formSource("acmeurlform", ONE_SCHEME);
    const read = formSource("acmeurlthree", THREE_SCHEMES);

    const skipped = pasted(`acmeurlform://%zz:${secret}@db.example.test/%zz`, unread);
    expect(skipped).toMatchObject({ host: "db.example.test", password: secret });
    expect(skipped).not.toHaveProperty("user");
    expect(skipped).not.toHaveProperty("database");
    expect(pasted(`acmeurlthree://%zz:${secret}@db.example.test/shop`, read)).toBeNull();
    expect(pasted(`acmeurlform://ignored:%zz@db.example.test`, unread)).toBeNull();
    expect(pasted(`acmeurlthree://app:%zz@db.example.test/shop`, read)).toBeNull();
  });

  test("a declared form claims only its own schemes, and a text that is no URL parses to null", () => {
    const paste = pasteOf(formSource("acmeurlthree", THREE_SCHEMES));

    for (const text of ["acmeurlthree://h", "acmeurlthree+http://h", "acmeurlthree+https://h"]) {
      expect(paste.claims(text)).toBe(true);
      expect(paste.names(text)).toBe(true);
    }
    for (const text of ["acmeurlthre://h", "acmeurlthreex://h", "acmeurlthree:/h", "http://h", "xacmeurlthree://h"]) {
      expect(paste.claims(text)).toBe(false);
      expect(paste.names(text)).toBe(false);
    }
    expect(pasteOf(formSource("acmeshort", { schemes: [["ab", 1, null]] })).claims("abc://h")).toBe(false);
    expect(paste.parse("acmeurlthree://:::bad")).toBeNull();
    expect(paste.parse("acmeurlthree://db.example.test:70000/shop")).toBeNull();
    expect(paste.formats).toEqual(["acmeurlthree://", "acmeurlthree+http://", "acmeurlthree+https://"]);
    expect(paste.catchAll).toBe(false);
    expect(Object.isFrozen(paste)).toBe(true);
  });

  test("a form's parse handed a text its claims refuses raises by name instead of answering null", () => {
    const paste = pasteOf(formSource("acmeurlthree", THREE_SCHEMES));

    expect(() => paste.parse("http://db.example.test/shop")).toThrow(
      "acmeurlthree's URL form lists no http: scheme: parse reads only a text claims accepted",
    );
  });
});

describe("the served paste walk", () => {
  test("the served walk over the bundled catalog is the bundled rows, reader for reader, in their order", () => {
    const rows = servedPasteRows(LEGACY_ENGINES.values());

    expect(rows.map(({ type }) => type)).toEqual(CONNECTION_STRING_PASTES.map(({ type }) => type));
    rows.forEach(({ paste }, index) => {
      const bundled = CONNECTION_STRING_PASTES[index]?.paste;
      expect(paste.claims).toBe(bundled?.claims as ConnectionStringPaste["claims"]);
      expect(paste.names).toBe(bundled?.names as ConnectionStringPaste["names"]);
      expect(paste.parse).toBe(bundled?.parse as ConnectionStringPaste["parse"]);
      expect(paste.catchAll).toBe(bundled?.catchAll as boolean);
      expect(paste.formats).toEqual(bundled?.formats as readonly string[]);
    });
    expect(Object.isFrozen(rows)).toBe(true);
  });

  test("a catch-all form over http and https takes every such paste no bundled reader claims, on any port and in any case, and leaves a Snowflake account URL to Snowflake", () => {
    const source = formSource(
      "acmeurlweb",
      {
        schemes: [
          ["acmeurlweb", 8123, null],
          ["http", 8123, "disable"],
          ["https", 8443, "require"],
        ],
        user: true,
        database: true,
      },
      true,
    );
    const rows = servedPasteRows([...LEGACY_ENGINES.values(), source]);
    const secret = randomUUID();
    const typeOf = (text: string): string | undefined => parsePaste(text, rows)?.type;

    // A bundled engine reached over plain HTTP that claims no scheme of its own, on its own ports, is the form's.
    for (const port of ["8888", "8080", "8081", "9200"]) {
      expect(parsePaste(`http://localhost:${port}`, rows)).toEqual({
        type: "acmeurlweb",
        host: "localhost",
        port,
        sslMode: "disable",
      } as unknown as ReturnType<typeof parsePaste>);
    }
    expect(parsePaste(`HTTPS://User:${secret}@web-host/MyDB`, rows)).toMatchObject({
      type: "acmeurlweb",
      host: "web-host",
      port: "8443",
      user: "User",
      password: secret,
      database: "MyDB",
      sslMode: "require",
    });
    expect(typeOf("https://myacct.example.test:8443")).toBe("acmeurlweb");
    // A host that only spells Snowflake's suffix before another domain is not Snowflake's.
    expect(typeOf("https://snowflakecomputing.com.evil.example/")).toBe("acmeurlweb");
    expect(typeOf("https://app.snowflake.com.evil.example/a/b")).toBe("acmeurlweb");
    // Snowflake's reader claims its account hosts and Snowsight on its own, and is walked before every catch-all.
    expect(typeOf("https://myorg-myacct.snowflakecomputing.com")).toBe("snowflake");
    expect(typeOf("https://app.snowflake.com/myorg/myacct/")).toBe("snowflake");
  });

  test("a package engine whose paste names a reader gets no row", () => {
    const named = namedReaderSource("acmepaste");

    expect(composeServedPaste(named, CONNECTION_STRING_FUNCTIONS)).toBeNull();
    expect(servedPasteRows([named]).map(({ type }) => type)).toEqual([]);
    expect(servedPasteRows([...LEGACY_ENGINES.values(), named]).map(({ type }) => type)).toEqual(
      CONNECTION_STRING_PASTES.map(({ type }) => type),
    );
    expect(pasted("acmepaste://db.example.test", named)).toBeNull();
  });
});
