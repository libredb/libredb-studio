/**
 * GET /api/engines (src/app/api/engines/route.ts): the server's engine catalog as a signed-in browser reads it, every
 * served engine's id, client facts and the grants the browser reads, in the catalog's order, then every id only refused
 * packages name with its codes. The body is the same for the life of the process, so it carries a strong entity tag
 * over its canonical text and answers 304 to a matching If-None-Match.
 *
 * Every package here is built in memory (tests/helpers/package-catalog.ts): ids are neutral fixture ids, and every
 * package name, version, digest and planted text carries a marker generated at run time. Each case installs its own
 * catalog and forgets it after.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { parseGrantRegister, type RegisterRow } from "@libredb/grant-register";
import type { ProviderManifest, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { NextRequest } from "next/server";
import * as realAuth from "@/lib/auth";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { MODULE_CLIENT_PACKS } from "@/lib/agent/languages/client";
import type { AgentLanguageClientPack } from "@/lib/agent/languages/pack";
import { servedClientPacks } from "@/lib/agent/languages/server";
import { ApiErrorCode } from "@/lib/api/error-codes";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import {
  beginServerCatalogBoot,
  endServerCatalogBootUnfinished,
  forgetServerCatalog,
  installServerCatalog,
  servedEngines,
} from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { committedDeclarations, MARKER, sentencesOf, stringsOf } from "../helpers/client-facts-census";
import { shippedEngines } from "../helpers/shipped-engines";
import { AGENT_PACKAGE_ENGINES, agentPackageCatalog } from "../helpers/agent-package-catalog";
import { acmereadData } from "../helpers/declared-agent-language";
import {
  admittedFor,
  admittedManifest,
  declaredLanguageSha256,
  type EditableEngine,
  generatedDigest,
  packageRow,
  withStatementLanguageData,
} from "../helpers/package-catalog";

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "user", username: "ada" }),
);

// Spread over the real module: a partial replacement stays installed process-wide and breaks the
// next importer of an export this one forgot.
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
}));

const { GET, dynamic } = await import("@/app/api/engines/route");

/** The grants of an engine the browser reads. */
const CLIENT_GRANT_KEYS = [
  "agentExecution",
  "agentReadings",
  "confirmExemptForms",
  "connectionFieldClasses",
  "decidesAlone",
  "maskingExemptColumns",
  "readsSqlText",
  "reviewedGrammar",
  "sshTunnel",
  "statementLanguage",
  "writeReach",
];

/**
 * The names no member of the body holds at any level: a register row's and a claim request's top members, the
 * declaration segments the browser is never served, the SQL text's redaction, which is a claim, and the grants the
 * record keeps that the browser does not read.
 */
const FORBIDDEN_KEYS = [
  "legacy",
  "reasons",
  "package",
  "digest",
  "policy",
  "mcp",
  "facets",
  "agent",
  "safeguards",
  "request",
  "redaction",
  "grammarSha256",
  "maintenanceSpecs",
  "seedOnly",
  "readsTrustMaterial",
  "connectBudgetMs",
  "requestsStatementLanguage",
];

beforeEach(() => {
  mockGetSession.mockResolvedValue({ role: "user", username: "ada" });
});

afterEach(() => {
  forgetServerCatalog();
});

/** A GET of the catalog, with `ifNoneMatch` as its If-None-Match header when given. */
function get(ifNoneMatch?: string): Promise<Response> {
  const headers = ifNoneMatch === undefined ? undefined : { "If-None-Match": ifNoneMatch };
  return GET(new NextRequest("http://localhost/api/engines", { headers }));
}

/** The answer's body, read as the client catalog, and its text. */
async function catalogOf(response: Response): Promise<{ catalog: ClientCatalog; text: string }> {
  const text = await response.text();
  return { catalog: JSON.parse(text) as ClientCatalog, text };
}

/** A marker generated at run time, as a version's pre-release part takes it. */
function markedVersion(major: number): string {
  return `${major}.0.0-m${randomUUID().replaceAll("-", "")}`;
}

/** An admitted package named and versioned with a marker generated at run time. */
function markedPackage(label: string, manifest: ProviderManifest): AdmittedForCatalog {
  return admittedFor(`acme-cat-${label}-${randomUUID()}`, manifest, {
    version: markedVersion(1),
    digest: generatedDigest(),
  });
}

/** An upper-case completion keyword carrying a marker generated at run time, as the SQL text schema admits one. */
function markedKeyword(): string {
  return `ACMEMARK_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
}

/**
 * The planted engine stating no SQL text and the statement language data `data`, with the agent request of its
 * language.
 */
function languageManifest(data: NonNullable<StatementLanguageData>): ProviderManifest {
  return admittedManifest("acmecatlang", (engine: EditableEngine) => {
    const members = engine as Record<string, unknown>;
    members.sqlText = null;
    members.sqlWriting = null;
    members.migrationDdl = null;
    // An agent part is admitted only for the language the engine's agent segment speaks.
    engine.agent = { statementLanguage: data.name, overlay: { dialect: null, grounding: null } };
    withStatementLanguageData(engine, data);
  });
}

/** The planted engine `id` whose SQL text states the completion keyword `keyword`. */
function sqlManifest(keyword: string, id = "acmecatsql"): ProviderManifest {
  return admittedManifest(id, (engine) => {
    const sqlText = engine.sqlText as { grammar: { completionWords: { keywords: string[] } } };
    sqlText.grammar.completionWords.keywords = [keyword];
  });
}

/**
 * The catalog of the legacy records, two plain admitted packages, the language engine, the SQL engine, the reviewed SQL
 * engine and one refused package naming `acmecatgone`. With `reviewLanguage`, the language engine's register row
 * reviews its statement language data and grants its language, decides-alone and text-not-SQL; without, it has no row.
 * The SQL engine's row reviews no grammar; the reviewed SQL engine's reviews the grammar it declares.
 */
function plantedCatalog(reviewLanguage: boolean) {
  const data = acmereadData("acmecatql");
  const keyword = markedKeyword();
  const reviewedKeyword = markedKeyword();
  const lang = markedPackage("lang", languageManifest(data));
  const sql = markedPackage("sql", sqlManifest(keyword));
  const reviewedManifest = sqlManifest(reviewedKeyword, "acmecatsqlreviewed");
  const reviewed = markedPackage("sqlreviewed", reviewedManifest);
  const admitted = [
    markedPackage("one", admittedManifest("acmecatone")),
    markedPackage("two", admittedManifest("acmecattwo")),
    lang,
    sql,
    reviewed,
  ];
  const refused = { name: `acme-cat-gone-${randomUUID()}`, version: markedVersion(2), engines: ["acmecatgone"] };
  const reviewedText = reviewedManifest.engines[0]?.sqlText;
  if (reviewedText === null || reviewedText === undefined) throw new Error("the fixture manifest states no SQL text");
  const rows: RegisterRow[] = [
    packageRow(sql, "acmecatsql"),
    packageRow(reviewed, "acmecatsqlreviewed", { grammarSha256: grammarSha256(reviewedText.grammar) }),
  ];
  if (reviewLanguage) {
    rows.push(
      packageRow(lang, "acmecatlang", {
        statementLanguage: data.name,
        languageSha256: declaredLanguageSha256(lang.manifest),
        decidesAlone: true,
        readsSqlText: false,
      }),
    );
  }
  const catalog = composeServerCatalog(
    admitted,
    [{ ...refused, code: "PROVIDER_LOAD_FAILED" }],
    parseGrantRegister(rows, LEGACY_ENGINE_IDS),
  );
  return { catalog, admitted, refused, data, keyword, reviewedKeyword };
}

/** The entry of `id` in `catalog`. */
function entryOf(catalog: ClientCatalog, id: string) {
  const entry = catalog.engines.find((engine) => engine.id === id);
  if (entry === undefined) throw new Error(`the body serves no engine ${id}`);
  return entry;
}

/**
 * The agent rail's words the server's registry of client facets composes for `entry`'s granted statement language, read
 * on the installed catalog: null where it is granted none or a module language, and the reads arm filled with the
 * per-statement bounds agent mode runs under for a language declared as data.
 */
function expectedRail(entry: { readonly grants: { readonly statementLanguage: string | null } }) {
  const granted = entry.grants.statementLanguage;
  if (granted === null || Object.hasOwn(MODULE_CLIENT_PACKS, granted)) return null;
  const packs = servedClientPacks() as Readonly<Record<string, AgentLanguageClientPack>>;
  const posture = packs[granted]?.posture;
  const plan = posture?.plan?.();
  return {
    reads: posture?.reads(AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets),
    ...(plan === undefined ? {} : { plan: { qualifier: plan.qualifier, title: plan.title, body: plan.body } }),
  };
}

/**
 * The posture texts of the statement language data `data`'s agent part, its plan posture's included where it states
 * one: the only text of it the body may carry.
 */
function postureTextsOf(data: NonNullable<StatementLanguageData>): unknown[] {
  const posture = data.agent?.text.posture;
  if (posture === undefined) return [];
  const plan = posture.plan ?? null;
  return [
    posture.qualifier,
    posture.title,
    posture.body,
    ...(plan === null ? [] : [plan.qualifier, plan.title, plan.body]),
  ];
}

/** Every key of every object `value` holds, itself included, with its path. */
function keysOf(value: unknown, at = "body"): string[] {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [`${at}.${key}`, ...keysOf(inner, `${at}.${key}`)]);
}

describe("GET /api/engines", () => {
  test("the engine catalog answers 401 without a session", async () => {
    mockGetSession.mockResolvedValue(null);
    // While boot composes the catalog a composition would be refused: a 401 shows the route composed nothing.
    beginServerCatalogBoot();
    const response = await get();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
    expect([response.headers.get("ETag"), response.headers.get("Cache-Control")]).toEqual([null, null]);
    expect(dynamic).toBe("force-dynamic");
  });

  test("it lists every served engine and every unavailable id with its codes and no package name", async () => {
    // Nothing installed: the legacy records alone, and no unavailable id.
    const bundled = await catalogOf(await get());
    expect(bundled.catalog.engines.map(({ id }) => id)).toEqual([...LEGACY_ENGINES.keys()]);
    expect(bundled.catalog.unavailable).toEqual([]);

    const { catalog, admitted, refused } = plantedCatalog(false);
    installServerCatalog(catalog);
    const response = await get();
    expect(response.status).toBe(200);
    const { catalog: body, text } = await catalogOf(response);
    expect(body.engines.map(({ id }) => id)).toEqual([...servedEngines().keys()]);
    expect(body.engines.map(({ id }) => id).slice(LEGACY_ENGINES.size)).toEqual(
      [...catalog.engines.keys()].slice(LEGACY_ENGINES.size),
    );
    expect(body.engines.length).toBe(LEGACY_ENGINES.size + 5);
    for (const engine of body.engines) {
      const record = catalog.engines.get(engine.id);
      if (record === undefined) throw new Error(`no record of ${engine.id}`);
      expect([engine.id, engine.client]).toStrictEqual([engine.id, JSON.parse(JSON.stringify(record.client))]);
      const granted = Object.fromEntries(
        CLIENT_GRANT_KEYS.map((key) => [key, record.grants[key as keyof typeof record.grants]]),
      );
      expect([engine.id, engine.grants]).toStrictEqual([engine.id, JSON.parse(JSON.stringify(granted))]);
    }
    expect(body.unavailable).toEqual([{ id: "acmecatgone", codes: ["PROVIDER_LOAD_FAILED"] }]);
    for (const pkg of admitted) {
      expect([pkg.name, text.includes(pkg.name)]).toEqual([pkg.name, false]);
      expect([pkg.version, text.includes(pkg.version)]).toEqual([pkg.version, false]);
      expect([pkg.digest, text.includes(pkg.digest)]).toEqual([pkg.digest, false]);
    }
    expect(text.includes(refused.name)).toBe(false);
    expect(text.includes(refused.version)).toBe(false);
  });

  test("a matching If-None-Match answers 304", async () => {
    installServerCatalog(plantedCatalog(false).catalog);
    const first = await get();
    const text = await first.text();
    const etag = `"${createHash("sha256").update(text).digest("hex")}"`;
    expect(first.status).toBe(200);
    expect(first.headers.get("ETag")).toBe(etag);
    expect(first.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(first.headers.get("Content-Type")).toBe("application/json");

    // A second read answers the same text.
    expect(await (await get()).text()).toBe(text);

    for (const header of [etag, `W/${etag}`, `"0a1b2c", ${etag}`, "*"]) {
      const response = await get(header);
      expect([header, response.status]).toEqual([header, 304]);
      expect(await response.text()).toBe("");
      expect(response.headers.get("ETag")).toBe(etag);
      expect(response.headers.get("Cache-Control")).toBe("private, no-cache");
    }
    for (const header of ['"0a1b2c"', etag.slice(1, -1)]) {
      const response = await get(header);
      expect([header, response.status]).toEqual([header, 200]);
      expect(await response.text()).toBe(text);
    }

    // Another installed catalog answers another entity tag.
    forgetServerCatalog();
    installServerCatalog(plantedCatalog(true).catalog);
    const other = await get(etag);
    expect(other.status).toBe(200);
    expect(other.headers.get("ETag")).not.toBe(etag);
  });

  test("the body holds no register row, claim request, redaction, grammar no register row reviews, or agent, MCP or request-form text but the agent rail's posture words", async () => {
    const { catalog, data, keyword, reviewedKeyword } = plantedCatalog(true);
    installServerCatalog(catalog);
    const { catalog: body, text } = await catalogOf(await get());

    // Exact key sets.
    expect(Object.keys(body).sort()).toEqual(["engines", "unavailable"]);
    for (const engine of body.engines) {
      expect([engine.id, Object.keys(engine).sort()]).toEqual([
        engine.id,
        ["agentRail", "client", "declaredCatalogCapture", "grants", "id", "presentation", "relatives", "sqlText"],
      ]);
      expect([engine.id, Object.keys(engine.grants).sort()]).toEqual([engine.id, CLIENT_GRANT_KEYS]);
    }
    for (const entry of body.unavailable) expect(Object.keys(entry).sort()).toEqual(["codes", "id"]);

    // No member of the body, at any level, is a forbidden name or a register grant the browser does not read.
    const registerGrantKeys = Object.keys(
      packageRow({ name: "acme", version: "1.0.0", digest: generatedDigest() }, "acme").grants,
    );
    const unserved = registerGrantKeys.filter((key) => !CLIENT_GRANT_KEYS.includes(key));
    expect(unserved.length).toBeGreaterThan(0);
    const forbidden = new Set([...FORBIDDEN_KEYS, ...unserved]);
    // A migration DDL's reasons are its declared refusal sentences, served with it, not a register row's reasons.
    const stray = keysOf(body).filter(
      (at) => forbidden.has(at.slice(at.lastIndexOf(".") + 1)) && !/\.client\.migrationDdl\.reasons$/.test(at),
    );
    expect(stray).toEqual([]);

    // No agent, MCP or request-form sentence of a bundled declaration's language, nor any text of the planted one's,
    // but the parts of its posture's qualifier, title and body, which the agent rail draws.
    const unpostured = (declared: NonNullable<StatementLanguageData>): string[] => {
      const posture = new Set(stringsOf(postureTextsOf(declared)));
      return sentencesOf(declared.agent).filter((sentence) => !posture.has(sentence));
    };
    const bundled = committedDeclarations().flatMap((declaration) => {
      const declared = declaration.statementLanguageData;
      return declared === null ? [] : unpostured(declared);
    });
    const plantedPosture = new Set(stringsOf(postureTextsOf(data)));
    const planted = stringsOf(data.agent).filter((sentence) => MARKER.test(sentence) && !plantedPosture.has(sentence));
    // Vacuity: the census reads at least one planted sentence, and the shipped engines' declarations and manifests state
    // such sentences; the committed declarations read here state exactly the legacy engines' part of them.
    const shipped = shippedEngines().flatMap(({ layout, declaration }) =>
      declaration.statementLanguageData === null
        ? []
        : unpostured(declaration.statementLanguageData).map((sentence) => ({ layout, sentence })),
    );
    expect(shipped.length).toBeGreaterThan(0);
    expect([...bundled].sort()).toEqual(
      shipped
        .filter(({ layout }) => layout === "legacy")
        .map(({ sentence }) => sentence)
        .sort(),
    );
    expect(planted.length).toBeGreaterThan(0);
    const found = [...bundled, ...planted].filter((sentence) => text.includes(JSON.stringify(sentence).slice(1, -1)));
    expect(found).toEqual([]);
    // No grammar text no row reviews: the unreviewed engine's completion keyword is nowhere in the body, and the
    // reviewed engine's grammar is served, its keyword with it.
    expect(text.includes(keyword)).toBe(false);
    expect(entryOf(body, "acmecatsql").sqlText).toBeNull();
    expect(entryOf(body, "acmecatsqlreviewed").sqlText?.declared.grammar.completionWords.keywords).toEqual([
      reviewedKeyword,
    ]);
    expect(text.includes(reviewedKeyword)).toBe(true);
  });

  test("a served engine's entry carries its agent rail texts composed by the server", async () => {
    const bounds = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;
    const rows = String(bounds.maxResultRows);
    const seconds = String(bounds.statementTimeoutMs / 1000);

    // Nothing installed: every bundled engine granted a language declared as data carries its words, every other null.
    // Those are the legacy part of the shipped engines whose declaration or manifest states agent data.
    const bundled = (await catalogOf(await get())).catalog;
    const worded = bundled.engines.filter((engine) => engine.agentRail !== null).map(({ id }) => id);
    const stating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData?.agent);
    expect(stating.length).toBeGreaterThan(0);
    expect([...worded].sort()).toEqual(
      stating
        .filter(({ layout }) => layout === "legacy")
        .map(({ id }) => id)
        .sort(),
    );
    for (const engine of bundled.engines) {
      expect([engine.id, engine.agentRail]).toEqual([engine.id, expectedRail(engine) as never]);
    }

    // A package engine granted its own declared language under its reviewed digest carries its words, filled.
    for (const reviewLanguage of [true, false]) {
      const { catalog, data } = plantedCatalog(reviewLanguage);
      installServerCatalog(catalog);
      const { catalog: body, text } = await catalogOf(await get());
      const lang = entryOf(body, "acmecatlang");
      const posture = stringsOf(postureTextsOf(data)).filter((part) => MARKER.test(part));
      expect(posture.length).toBe(3);
      if (reviewLanguage) {
        expect(lang.agentRail).toEqual(expectedRail(lang) as never);
        const reads = lang.agentRail?.reads;
        expect(Object.keys(reads ?? {}).sort()).toEqual(["body", "qualifier", "title"]);
        for (const [member, part] of [
          ["qualifier", posture[0]],
          ["title", posture[1]],
          ["body", posture[2]],
        ] as const) {
          expect(reads?.[member].startsWith(`${part} ${rows}`)).toBe(true);
        }
        expect(reads?.qualifier).toBe(`${posture[0]} ${rows} rows, ${seconds} s`);
        expect(reads?.body).toBe(`${posture[2]} ${rows} rows and ${seconds} seconds each.`);
        // No other text of the language: copy, investigation, grounding, advice, hand-over terms, MCP, request form.
        const other = stringsOf(data.agent).filter((part) => MARKER.test(part) && !posture.includes(part));
        expect(other.length).toBeGreaterThan(0);
        expect(other.filter((part) => text.includes(JSON.stringify(part).slice(1, -1)))).toEqual([]);
        // No fill is left unfilled.
        expect(text.includes('"fill"')).toBe(false);
      } else {
        // With no row the engine is granted no language, so it carries no words and no posture text is served.
        expect(lang.agentRail).toBeNull();
        expect(posture.filter((part) => text.includes(part))).toEqual([]);
      }
      forgetServerCatalog();
    }

    // A package engine granted a module language carries null: its words are Studio's code.
    installServerCatalog(agentPackageCatalog());
    const executing = entryOf((await catalogOf(await get())).catalog, AGENT_PACKAGE_ENGINES.EXECUTING);
    expect(executing.grants.statementLanguage).toBe("sql");
    expect(executing.agentRail).toBeNull();
  });

  test("each engine's granted statement language, decides-alone and SQL text reading stand beside its declared confirmation part", async () => {
    for (const reviewLanguage of [false, true]) {
      const { catalog, data, keyword } = plantedCatalog(reviewLanguage);
      installServerCatalog(catalog);
      const { catalog: body, text } = await catalogOf(await get());
      const lang = entryOf(body, "acmecatlang");
      // The declared confirmation part as declared, whatever Studio grants.
      expect(lang.client.languageConfirmation).toEqual({ name: data.name, confirmation: data.confirmation });
      expect(lang.client.languageConfirmation?.confirmation.decidesAlone).toBe(true);
      expect(Object.keys(lang.client.languageConfirmation ?? {}).sort()).toEqual(["confirmation", "name"]);
      // Studio's grants beside it: restrictive with no row, the row's with one that reviews the data.
      expect([
        reviewLanguage,
        lang.grants.statementLanguage,
        lang.grants.decidesAlone,
        lang.grants.readsSqlText,
      ]).toEqual(reviewLanguage ? [true, data.name, true, false] : [false, null, false, true]);
      // No row reviews a grammar of either planted engine, so neither is granted a grammar review or an exempt form.
      for (const id of ["acmecatlang", "acmecatsql"]) {
        const { grants } = entryOf(body, id);
        expect([id, grants.reviewedGrammar, grants.confirmExemptForms]).toEqual([id, false, []]);
      }
      for (const id of ["acmecatlang", "acmecatsql"]) {
        expect([id, entryOf(body, id).sqlText]).toEqual([id, null]);
      }
      expect(text.includes(keyword)).toBe(false);
      forgetServerCatalog();
    }
  });

  test("a read while boot composes the catalog answers a server error, never the bundled set", async () => {
    beginServerCatalogBoot();
    const pending = await get();
    expect(pending.status).toBe(500);
    expect(await pending.json()).toEqual({
      error:
        "The client catalog was read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.",
      code: ApiErrorCode.INTERNAL_ERROR,
      statusCode: 500,
    });
    expect(pending.headers.get("ETag")).toBeNull();
    endServerCatalogBootUnfinished();
    const unfinished = await get();
    expect(unfinished.status).toBe(500);
    expect(((await unfinished.json()) as { error: string }).error).toBe(
      "The client catalog was read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no engine is served.",
    );
  });
});
