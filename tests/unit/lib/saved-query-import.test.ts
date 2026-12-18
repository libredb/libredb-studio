import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { DatabaseConfigError, ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE, unknownTypeSentence } from "@/lib/db/type-id-sentences";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { parseSavedQueries, type RefusedSavedQuery } from "@/lib/saved-query-import";
import type { SavedQuery } from "@/lib/types";
import {
  PLANTED_REFUSAL_CODE,
  plantedClientCatalog,
  publishedClientCatalog,
} from "../../helpers/planted-client-catalog";

/**
 * The browser's copy of the published catalog, the one GET /api/engines answers with the distribution's packages
 * installed: LibreDB's among them. The bundled catalog stood here until LibreDB, the last bundled engine, moved into its
 * provider package (#3182), and serves no engine since.
 */
const BUNDLED = publishedClientCatalog();

const query: SavedQuery = {
  id: "saved-1",
  name: "Team report",
  query: "SELECT '你好';\n-- report",
  description: "A saved report",
  connectionType: "libredb",
  tags: ["monthly", "shared"],
  createdAt: new Date("2025-04-03T01:02:03Z"),
  updatedAt: new Date("2026-04-03T01:02:03Z"),
};

describe("parseSavedQueries", () => {
  test("loading and using the browser importer never probes dynamic code evaluation", () => {
    // A CSP violation is reported even when a library catches the EvalError.
    // A fresh process also observes the schema's import-time capability probe.
    // The catalog reaches the child on stdin, not in the script: it grows with every engine's catalog entry, and one
    // argument longer than Linux's per-argument limit (128 KiB) fails the spawn with E2BIG. The child does not compose
    // the catalog itself, so the modules that compose it load neither before the proxy nor under it, and the count stays
    // the importer's alone.
    const script = `
      let evaluations = 0;
      globalThis.Function = new Proxy(Function, {
        construct() { evaluations++; throw new EvalError("CSP blocks eval"); },
      });
      const { parseSavedQueries } = await import(${JSON.stringify(pathToFileURL(resolve(import.meta.dir, "../../../src/lib/saved-query-import.ts")).href)});
      const catalog = JSON.parse(await Bun.stdin.text());
      const backup = parseSavedQueries(catalog, ${JSON.stringify(JSON.stringify([query, { ...query, id: "acme", connectionType: "acmefoo" }]))});
      const rows = backup.queries;
      process.stdout.write(JSON.stringify({
        evaluations,
        name: rows[0].name,
        date: rows[0].createdAt instanceof Date,
        refused: backup.refused.map((entry) => entry.error.typeId),
      }));
    `;
    // A file: URL, not a bare path: a Windows absolute path ("C:\\...") reads "C:" as a URL
    // scheme in an ESM specifier. cwd is pinned to the repository root because the module under
    // import resolves "@/lib/db/compatibility", and that alias comes from the tsconfig.json found
    // from the child's working directory, not from the importing file.
    const processResult = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: resolve(import.meta.dir, "../../.."),
      stdin: new TextEncoder().encode(JSON.stringify(BUNDLED)),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(new TextDecoder().decode(processResult.stderr)).toBe("");
    expect(processResult.exitCode).toBe(0);
    expect(JSON.parse(new TextDecoder().decode(processResult.stdout))).toEqual({
      evaluations: 0,
      name: query.name,
      date: true,
      refused: ["acmefoo"],
    });
  });

  test("round-trips every saved field and revives both timestamps", () => {
    expect(parseSavedQueries(BUNDLED, JSON.stringify([query], null, 2))).toEqual({ queries: [query], refused: [] });
    expect(parseSavedQueries(BUNDLED, "[]")).toEqual({ queries: [], refused: [] });
  });

  test.each([
    "{",
    JSON.stringify({ queries: [] }),
    JSON.stringify([null]),
    JSON.stringify([{ ...query, id: "" }]),
    JSON.stringify([{ ...query, name: "" }]),
    JSON.stringify([{ ...query, query: 1 }]),
    JSON.stringify([{ ...query, tags: [1] }]),
    JSON.stringify([{ ...query, description: null }]),
    JSON.stringify([{ ...query, createdAt: null }]),
    JSON.stringify([query, { ...query, id: "bad", updatedAt: "not a date" }]),
  ])("rejects the entire invalid backup %s", (text) => {
    expect(() => parseSavedQueries(BUNDLED, text)).toThrow();
  });

  test("accepts missing optional fields and strips unrecognized fields", () => {
    const { description: _description, tags: _tags, ...minimal } = query;
    expect(
      parseSavedQueries(BUNDLED, JSON.stringify([{ ...minimal, connectionType: "libredb", extra: "ignored" }])).queries,
    ).toEqual([{ ...minimal, connectionType: "libredb" }]);
  });
});

describe("parseSavedQueries and an entry whose type names no provider (FND-1)", () => {
  const named = (id: string, name: string, connectionType: string) => ({ ...query, id, name, connectionType });

  function expectRefusal(entry: RefusedSavedQuery, name: string, typeId: string) {
    expect(entry.name).toBe(name);
    if (!(entry.error instanceof UnknownProviderError)) throw new Error(`${name} is not refused as an unknown type`);
    expect(entry.error).toBeInstanceOf(DatabaseConfigError);
    expect(entry.error.reason).toBe("unknown");
    expect(entry.error.typeId).toBe(typeId);
    expect(entry.error.message).toBe(unknownTypeSentence(typeId));
    expect(entry.error.code).toBe(ApiErrorCode.PROVIDER_UNKNOWN);
  }

  test("imports every entry whose type is a type id and refuses each entry whose type names no provider, by name", () => {
    const backup = parseSavedQueries(
      BUNDLED,
      JSON.stringify([
        query,
        named("acme", "Acme report", "acmefoo"),
        named("ctor", "Prototype key", "constructor"),
        named("upper", "Capitalised", "Postgres"),
        named("padded", "Padded", " postgres"),
      ]),
    );

    expect(backup.queries).toEqual([query]);
    expect(backup.refused).toHaveLength(4);
    expectRefusal(backup.refused[0], "Acme report", "acmefoo");
    expectRefusal(backup.refused[1], "Prototype key", "constructor");
    expectRefusal(backup.refused[2], "Capitalised", "Postgres");
    expectRefusal(backup.refused[3], "Padded", " postgres");
  });

  test("the refusal quotes a type with a control character on one line and keeps it verbatim in typeId", () => {
    const typeId = "acme\nfoo\u202e";
    const [entry] = parseSavedQueries(BUNDLED, JSON.stringify([named("ctl", "Control", typeId)])).refused;

    expectRefusal(entry, "Control", typeId);
    expect(entry.error.message).toContain('"acme\\nfoo\\u202e"');
    expect(entry.error.message).not.toContain("\n");
  });

  test("a backup whose every entry names no provider imports nothing and refuses each", () => {
    const backup = parseSavedQueries(
      BUNDLED,
      JSON.stringify([named("a", "First", "acmefoo"), named("b", "Second", "zeta")]),
    );

    expect(backup.queries).toEqual([]);
    expect(backup.refused.map((entry) => entry.name)).toEqual(["First", "Second"]);
  });

  // Studio's own Export all writes a stored entry as stored, and storage keeps one with no type or a type that is not
  // text, so such an entry is refused by itself too, with the reason its type gives.
  test.each([
    ["missing", undefined, "absent" as const, ABSENT_TYPE_SENTENCE],
    ["empty", "", "absent" as const, ABSENT_TYPE_SENTENCE],
    ["null", null, "absent" as const, ABSENT_TYPE_SENTENCE],
    ["a number", 5, "malformed" as const, MALFORMED_TYPE_SENTENCE],
    ["a list", ["libredb"], "malformed" as const, MALFORMED_TYPE_SENTENCE],
    ["an object", { id: "libredb" }, "malformed" as const, MALFORMED_TYPE_SENTENCE],
  ])(
    "imports the rest and refuses by itself an entry whose connection type is %s",
    (_label, connectionType, reason, sentence) => {
      const backup = parseSavedQueries(
        BUNDLED,
        JSON.stringify([query, { ...query, id: "bad", name: "Bad", connectionType }]),
      );

      expect(backup.queries).toEqual([query]);
      expect(backup.refused).toHaveLength(1);
      const [entry] = backup.refused;
      expect(entry.name).toBe("Bad");
      if (!(entry.error instanceof UnknownProviderError)) throw new Error("Bad is not refused as an unknown type");
      expect(entry.error.reason).toBe(reason);
      expect(entry.error.typeId).toBeUndefined();
      expect(entry.error.message).toBe(sentence);
    },
  );

  test.each([
    ["an updatedAt that is not a date", { updatedAt: "not a date" }],
    ["an empty name", { name: "" }],
  ])("an entry whose type names no provider is still validated whole: %s", (_label, field) => {
    const text = JSON.stringify([query, { ...named("acme", "Acme report", "acmefoo"), ...field }]);
    expect(() => parseSavedQueries(BUNDLED, text)).toThrow();
  });
});

describe("parseSavedQueries and the served engine catalog", () => {
  test("an entry of a served package engine is imported, and one of an engine only refused packages name is refused with ProviderUnavailableError, its codes, and no package", () => {
    const planted = plantedClientCatalog(["acmeview"], ["acmeviewgone"]);
    const served = { ...query, id: "served", name: `Served ${randomUUID()}`, connectionType: "acmeview" };
    const gone = { ...query, id: "gone", name: "Gone report", connectionType: "acmeviewgone" };

    // The planted catalog serves the planted engines alone: LibreDB's entry stood beside them while it was bundled, until
    // its move into its provider package (#3182).
    const backup = parseSavedQueries(planted.client, JSON.stringify([served, gone]));

    expect(backup.queries).toEqual([served as unknown as SavedQuery]);
    expect(backup.refused).toHaveLength(1);
    const [entry] = backup.refused;
    expect(entry.name).toBe("Gone report");
    if (!(entry.error instanceof ProviderUnavailableError))
      throw new Error("Gone report is not refused as unavailable");
    expect(entry.error).toBeInstanceOf(DatabaseConfigError);
    expect(entry.error.typeId).toBe("acmeviewgone");
    expect(entry.error.codes).toEqual([PLANTED_REFUSAL_CODE]);
    expect(entry.error.code).toBe(ApiErrorCode.PROVIDER_UNAVAILABLE);
    expect(entry.error.message).toBe(unavailableTypeSentence("acmeviewgone", [PLANTED_REFUSAL_CODE]));
    for (const refused of planted.refused) {
      expect(entry.error.message).not.toContain(refused.name);
      expect(entry.error.message).not.toContain(refused.version);
    }

    // The backup with LibreDB's entry against the published catalog: neither planted engine is served, so both are
    // unknown.
    const bundled = parseSavedQueries(BUNDLED, JSON.stringify([query, served, gone]));
    expect(bundled.queries).toEqual([query]);
    expect(bundled.refused.map((refused) => refused.error.message)).toEqual([
      unknownTypeSentence("acmeview"),
      unknownTypeSentence("acmeviewgone"),
    ]);
  });
});
