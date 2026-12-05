/**
 * The resolver that tells a test where a type-id's code and integration test are, in the legacy layout or as a
 * workspace package (CLAUDE.md, the provider triad under "Rules & patterns"); the document leg is paused in both
 * layouts, so no case needs a doc.
 *
 * The legacy cases read the repository as it is; every refusal is planted in a throwaway root, because the
 * repository holds none of them.
 */
import { afterEach, describe, expect, test } from "bun:test";
import path from "node:path";
import type { DatabaseType } from "@/lib/types";
import { plantedRoot, REPOSITORY_ROOT, removePlantedRoot } from "../../helpers/planted-package";
import { legacyStatementLanguageTable } from "../../helpers/legacy-register";
import { providerTriad, providerTriadViolations } from "../../helpers/provider-layout";

const CODE = "export {};\n";
const DOC = "# Placeholder\n";
const PROVIDERS = ["src", "lib", "db", "providers"] as const;

const roots: string[] = [];

function root(files: Readonly<Record<string, string>>): string {
  const made = plantedRoot({ copy: [], workspaces: true, linkNodeModules: false, files });
  roots.push(made);
  return made;
}

afterEach(() => {
  for (const made of roots.splice(0)) removePlantedRoot(made);
});

function manifest(name: string): string {
  return `${JSON.stringify({ name: `@libredb/${name}`, private: true })}\n`;
}

/**
 * A complete provider package for `type`, with no legacy file, whose provider manifest declares `type` stating `data`
 * as its statement language data.
 */
function providerPackage(type: string, data: { readonly name: string } | null = null): Record<string, string> {
  const directory = `packages/provider-${type}`;
  return {
    [`${directory}/package.json`]: manifest(`provider-${type}`),
    [`${directory}/libredb-provider.json`]: `${JSON.stringify({ engines: [{ id: type, statementLanguageData: data }] })}\n`,
    [`${directory}/src/index.ts`]: CODE,
    [`${directory}/tests/integration/${type}-provider.test.ts`]: CODE,
  };
}

/**
 * A complete provider package in `packages/provider-<directoryId>/`, with no legacy file, whose provider manifest
 * declares each key of `engines` in order, stating its value as that engine's statement language data, and which holds
 * each declared type-id's integration test.
 */
function providerPackageServing(
  directoryId: string,
  engines: Readonly<Record<string, { readonly name: string } | null>>,
): Record<string, string> {
  const directory = `packages/provider-${directoryId}`;
  const declared = Object.entries(engines).map(([id, data]) => ({ id, statementLanguageData: data }));
  return {
    [`${directory}/package.json`]: manifest(`provider-${directoryId}`),
    [`${directory}/libredb-provider.json`]: `${JSON.stringify({ engines: declared })}\n`,
    [`${directory}/src/index.ts`]: CODE,
    ...Object.fromEntries(
      Object.keys(engines).map((id) => [`${directory}/tests/integration/${id}-provider.test.ts`, CODE]),
    ),
  };
}

/** A complete legacy triad for `type` whose code is the file `code`, without the agent leg. */
function legacyTriad(type: string, code: string): Record<string, string> {
  return {
    [code]: CODE,
    [`tests/integration/db/${type}-provider.test.ts`]: CODE,
  };
}

/** The agent leg's one core file for `type` speaking `language`: its overlay module. */
function agentLeg(type: string, language: string): Record<string, string> {
  return {
    [`src/lib/agent/languages/${language}/engines/${type}.ts`]: CODE,
  };
}

/** The declaration of `type` (src/lib/db/engine-declarations/<type>.json), stating `data` as its statement language data. */
function declaration(type: string, data: { readonly name: string } | null): Record<string, string> {
  return {
    [`src/lib/db/engine-declarations/${type}.json`]: `${JSON.stringify({ id: type, statementLanguageData: data })}\n`,
  };
}

function without(files: Record<string, string>, ...removed: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([file]) => !removed.includes(file)));
}

/** A neutral type-id the published union does not hold, read as a `DatabaseType` the way the helpers take one. */
function typeId(name: string): DatabaseType {
  return name as DatabaseType;
}

/** The message `providerTriad` throws, so each case can match its substrings. */
function refusal(made: string, type: Parameters<typeof providerTriad>[1]): string {
  try {
    providerTriad(made, type);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`providerTriad(${type}) resolved, but this case expects a refusal`);
}

const SNOWFLAKE_LEGACY_CODE = "src/lib/db/providers/sql/snowflake/index.ts";
/**
 * A planted directory layout of LibreDB's provider, which the repository keeps as a flat file: the one legacy engine
 * left since PostgreSQL's and DuckDB's moves into their provider packages (#3177).
 */
const LIBREDB_DIRECTORY_CODE = "src/lib/db/providers/embedded/libredb/index.ts";
const LIBREDB_LEGACY_CODE = "src/lib/db/providers/embedded/libredb.ts";

describe("the legacy layout", () => {
  test("a flat provider file", () => {
    expect(providerTriad(REPOSITORY_ROOT, "libredb").code).toBe(
      path.join(REPOSITORY_ROOT, ...PROVIDERS, "embedded", "libredb.ts"),
    );
  });

  // No legacy provider in the repository keeps a directory with index.ts since DuckDB's move into its provider
  // package; the planted cases below hold that layout (backlog PP398).

  test("the integration test and the agent leg", () => {
    // LibreDB's, since PostgreSQL, whose legs these were, moved into its provider package (#3177).
    const engines = path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "libredbkv", "engines");
    expect(providerTriad(REPOSITORY_ROOT, "libredb")).toEqual({
      type: "libredb",
      layout: "legacy",
      code: path.join(REPOSITORY_ROOT, ...PROVIDERS, "embedded", "libredb.ts"),
      integrationTest: path.join(REPOSITORY_ROOT, "tests", "integration", "db", "libredb-provider.test.ts"),
      agent: { overlay: path.join(engines, "libredb.ts") },
    });
    // Every legacy engine keeps an agent leg since Snowflake, the last that kept none, moved into its provider package
    // (backlog PP392).
  });

  test("a legacy provider with no doc resolves, its document leg paused until M18b", () => {
    const made = root({
      ...legacyTriad("libredb", LIBREDB_DIRECTORY_CODE),
      ...declaration("libredb", null),
      ...agentLeg("libredb", "libredbkv"),
    });

    expect(providerTriad(made, "libredb")).toEqual({
      type: "libredb",
      layout: "legacy",
      code: path.join(made, ...PROVIDERS, "embedded", "libredb"),
      integrationTest: path.join(made, "tests", "integration", "db", "libredb-provider.test.ts"),
      agent: { overlay: path.join(made, "src", "lib", "agent", "languages", "libredbkv", "engines", "libredb.ts") },
    });
  });

  test.each([
    {
      label: "the same family",
      files: legacyTriad("libredb", LIBREDB_LEGACY_CODE),
      extra: LIBREDB_DIRECTORY_CODE,
      named: [LIBREDB_LEGACY_CODE, "src/lib/db/providers/embedded/libredb"],
    },
    {
      label: "two families",
      files: legacyTriad("libredb", LIBREDB_DIRECTORY_CODE),
      extra: "src/lib/db/providers/document/libredb/index.ts",
      named: ["src/lib/db/providers/embedded/libredb", "src/lib/db/providers/document/libredb"],
    },
  ])("refuses code in two places: $label", ({ files, extra, named }) => {
    const message = refusal(root({ ...files, [extra]: CODE }), "libredb");

    expect(message).toContain("more than one place");
    for (const location of named) expect(message).toContain(location);
  });
});

describe("the package layout", () => {
  test("resolves a complete provider package", () => {
    const made = root(providerPackage("snowflake"));
    const directory = path.join(made, "packages", "provider-snowflake");

    expect(providerTriad(made, "snowflake")).toEqual({
      type: "snowflake",
      layout: "package",
      code: path.join(directory, "src"),
      integrationTest: path.join(directory, "tests", "integration", "snowflake-provider.test.ts"),
      agent: null,
    });
  });

  test("a provider package with no doc resolves", () => {
    const made = root(providerPackage("snowflake"));

    expect(Object.keys(providerTriad(made, "snowflake")).sort()).toEqual([
      "agent",
      "code",
      "integrationTest",
      "layout",
      "type",
    ]);
  });

  test("names every legacy leg that remains beside the package", () => {
    const made = root({ ...providerPackage("snowflake"), ...legacyTriad("snowflake", SNOWFLAKE_LEGACY_CODE) });
    const message = refusal(made, "snowflake");

    expect(message).toContain("in both layouts");
    for (const leg of ["src/lib/db/providers/sql/snowflake", "tests/integration/db/snowflake-provider.test.ts"]) {
      expect(message).toContain(leg);
    }
  });
});

describe("missing legs", () => {
  const pkg = providerPackage("snowflake");
  const legacy = legacyTriad("snowflake", SNOWFLAKE_LEGACY_CODE);

  test.each([
    {
      label: "a package without its integration test",
      files: without(pkg, "packages/provider-snowflake/tests/integration/snowflake-provider.test.ts"),
      named: ["packages/provider-snowflake/tests/integration/snowflake-provider.test.ts"],
    },
    {
      label: "a package without its provider manifest",
      files: without(pkg, "packages/provider-snowflake/libredb-provider.json"),
      named: ["packages/provider-snowflake/libredb-provider.json"],
    },
    {
      label: "a package without its src directory",
      files: without(pkg, "packages/provider-snowflake/src/index.ts"),
      named: ["packages/provider-snowflake/src"],
    },
    {
      label: "a legacy provider without its integration test",
      files: without(legacy, "tests/integration/db/snowflake-provider.test.ts"),
      named: ["tests/integration/db/snowflake-provider.test.ts"],
    },
    {
      label: "a legacy provider without its code",
      files: without(legacy, SNOWFLAKE_LEGACY_CODE),
      named: [
        "has no code",
        "src/lib/db/providers/<family>/snowflake.ts",
        "src/lib/db/providers/<family>/snowflake/index.ts",
      ],
    },
    {
      label: "an empty root",
      files: {},
      named: ["has no code", "tests/integration/db/snowflake-provider.test.ts"],
    },
  ])("$label", ({ files, named }) => {
    const message = refusal(root(files), "snowflake");

    for (const part of named) expect(message).toContain(part);
  });
});

describe("a package serves each type-id its manifest declares", () => {
  const ALPHA = "packages/provider-alpha";
  const pair = providerPackageServing("alpha", { alpha: null, beta: null });

  test("a package serves each type-id its manifest declares", () => {
    const made = root(pair);
    const directory = path.join(made, "packages", "provider-alpha");

    expect([providerTriad(made, typeId("alpha")), providerTriad(made, typeId("beta"))]).toEqual([
      {
        type: typeId("alpha"),
        layout: "package",
        code: path.join(directory, "src"),
        integrationTest: path.join(directory, "tests", "integration", "alpha-provider.test.ts"),
        agent: null,
      },
      {
        type: typeId("beta"),
        layout: "package",
        code: path.join(directory, "src"),
        integrationTest: path.join(directory, "tests", "integration", "beta-provider.test.ts"),
        agent: null,
      },
    ]);
  });

  test("a type-id with a legacy leg left beside the package that declares it is in both layouts", () => {
    const made = root({ ...pair, ...legacyTriad("beta", "src/lib/db/providers/x/beta.ts") });
    const message = refusal(made, typeId("beta"));

    expect(message).toContain("beta is in both layouts");
    for (const leg of [ALPHA, "src/lib/db/providers/x/beta.ts", "tests/integration/db/beta-provider.test.ts"]) {
      expect(message).toContain(leg);
    }
  });

  test("the second type-id's integration test is required", () => {
    const made = root(without(pair, `${ALPHA}/tests/integration/beta-provider.test.ts`));

    expect(refusal(made, typeId("beta"))).toBe(`beta: ${ALPHA}/tests/integration/beta-provider.test.ts is missing.`);
  });

  test("a type-id two packages declare is refused", () => {
    const made = root({ ...pair, ...providerPackageServing("gamma", { gamma: null, beta: null }) });

    expect(refusal(made, typeId("beta"))).toBe(
      `beta is declared by more than one provider package: ${ALPHA}, packages/provider-gamma. Each type-id is declared by exactly one package.`,
    );
  });

  test("an integration test for a type-id the package's manifest does not declare is refused", () => {
    const made = root({
      ...pair,
      ...declaration("gamma", null),
      [`${ALPHA}/tests/integration/gamma-provider.test.ts`]: CODE,
    });
    const line = `${ALPHA} holds tests/integration/gamma-provider.test.ts, but ${ALPHA}/libredb-provider.json declares no engine gamma: a package's integration tests are for the type-ids its provider manifest declares.`;

    expect(refusal(made, typeId("alpha"))).toBe(line);
    expect(refusal(made, typeId("beta"))).toBe(line);
    // The legacy gamma's own resolution names the same line from the other side, the loop over every workspace package.
    const stray = root({ ...pair, [`${ALPHA}/tests/integration/gamma-provider.test.ts`]: CODE });
    expect(refusal(stray, typeId("gamma")).split("\n")).toContain(line);
  });

  test("a directory whose own type-id its manifest does not declare is refused", () => {
    const made = root(providerPackageServing("delta", { beta: null }));

    expect(refusal(made, typeId("beta"))).toBe(
      "packages/provider-delta is named for delta, but packages/provider-delta/libredb-provider.json declares no engine delta: a provider package's directory names one of the type-ids its manifest declares.",
    );
  });

  test("the second type-id's language stated as data keeps no agent leg", () => {
    const planted = providerPackageServing("alpha", { alpha: null, beta: { name: "sql" } });
    const leg = "src/lib/agent/languages/sql/engines/beta.ts";

    expect(providerTriad(root(planted), typeId("beta")).agent).toBeNull();
    expect(refusal(root({ ...planted, [leg]: CODE }), typeId("beta"))).toBe(
      `beta declares sql as data in ${ALPHA}/libredb-provider.json, so ${leg} has no place: the change that writes a language as data deletes its agent leg.`,
    );
  });

  test("a package test named for no engine id is not a type-id's integration test", () => {
    const made = root({ ...pair, [`${ALPHA}/tests/integration/agent-provider.test.ts`]: CODE });

    expect(providerTriadViolations(made, [typeId("alpha"), typeId("beta")])).toEqual([]);
  });

  test("a package's own fault is listed once by providerTriadViolations", () => {
    const made = root({
      ...pair,
      ...declaration("gamma", null),
      [`${ALPHA}/tests/integration/gamma-provider.test.ts`]: CODE,
    });

    expect(providerTriadViolations(made, [typeId("alpha"), typeId("beta")])).toEqual([
      `${ALPHA} holds tests/integration/gamma-provider.test.ts, but ${ALPHA}/libredb-provider.json declares no engine gamma: a package's integration tests are for the type-ids its provider manifest declares.`,
    ]);
  });

  test("a stray doc file in a package claims no type-id", () => {
    const made = root({
      ...providerPackage("elasticsearch"),
      "packages/provider-elasticsearch/docs/libredb.md": DOC,
      ...legacyTriad("libredb", LIBREDB_LEGACY_CODE),
      ...declaration("libredb", null),
      ...agentLeg("libredb", "libredbkv"),
    });

    expect(providerTriad(made, "libredb").layout).toBe("legacy");
  });

  test("refuses a package named for no type-id that holds a type-id's integration test", () => {
    const made = root({
      "packages/provider-search/package.json": manifest("provider-search"),
      "packages/provider-search/src/index.ts": CODE,
      "packages/provider-search/tests/integration/elasticsearch-provider.test.ts": CODE,
    });
    const message = refusal(made, "elasticsearch");

    expect(message.split("\n")).toContain(
      "packages/provider-search holds tests/integration/elasticsearch-provider.test.ts, but packages/provider-search holds no libredb-provider.json to declare an engine elasticsearch: a package's integration tests are for the type-ids its provider manifest declares.",
    );
  });

  test("a package that holds no type-id's integration test claims nothing", () => {
    const made = root({
      "packages/provider-sdk/package.json": manifest("provider-sdk"),
      "packages/provider-sdk/src/index.ts": CODE,
      "packages/provider-sdk/docs/README.md": DOC,
      ...legacyTriad("libredb", LIBREDB_DIRECTORY_CODE),
      ...declaration("libredb", null),
      ...agentLeg("libredb", "libredbkv"),
    });

    expect(providerTriad(made, "libredb").layout).toBe("legacy");
  });
});

/**
 * The engine the agent leg's cases plant: the first legacy register row whose engine speaks a statement language,
 * read at run time so the rule is held by whichever engine speaks one, and throwing by name when none is left.
 */
function speakingEngine(): { readonly type: DatabaseType; readonly language: string } {
  const entry = Object.entries(legacyStatementLanguageTable()).find(([, language]) => language !== null);
  if (entry === undefined || entry[1] === null) {
    throw new Error("no legacy register row speaks a statement language, so the agent leg's cases have no engine");
  }
  return { type: entry[0] as DatabaseType, language: entry[1] };
}

describe("the agent leg", () => {
  const { type, language } = speakingEngine();
  const code = `src/lib/db/providers/family/${type}.ts`;
  const planted = {
    ...legacyTriad(type, code),
    ...declaration(type, null),
  };
  const overlay = `src/lib/agent/languages/${language}/engines/${type}.ts`;

  test("refuses a legacy provider without its overlay module", () => {
    expect(refusal(root(planted), type)).toContain(overlay);
  });

  test("resolves a legacy provider with its overlay module", () => {
    const made = root({ ...planted, ...agentLeg(type, language) });
    const engines = path.join(made, "src", "lib", "agent", "languages", language, "engines");

    expect(providerTriad(made, type).agent).toEqual({ overlay: path.join(engines, `${type}.ts`) });
  });

  test("refuses a legacy provider that speaks a statement language with no declaration to read it from", () => {
    const message = refusal(root({ ...legacyTriad(type, code) }), type);

    expect(message).toContain(`src/lib/db/engine-declarations/${type}.json is missing`);
  });

  test("refuses a provider package whose type-id speaks a statement language", () => {
    const message = refusal(root({ ...providerPackage(type), ...agentLeg(type, language) }), type);

    expect(message).toContain(`${type} speaks ${language}, and a provider package has no place for its agent leg yet`);
  });
});

describe("the agent leg of a statement language declared as data", () => {
  // The picked engine's legacy row grants its language, a module of Studio's; each case plants a declaration or a
  // manifest that states it as data instead, so the rule is read apart from any engine that states its language as
  // data today.
  const { type, language } = speakingEngine();
  const legs = [`src/lib/agent/languages/${language}/engines/${type}.ts`];
  const planted = {
    ...legacyTriad(type, `src/lib/db/providers/family/${type}.ts`),
    ...declaration(type, { name: language }),
  };

  test("resolves with no agent leg, its overlay being its declaration's", () => {
    expect(providerTriad(root(planted), type).agent).toBeNull();
  });

  test("refuses, by name, an overlay module left for the declared language", () => {
    for (const leg of legs) {
      const message = refusal(root({ ...planted, [leg]: CODE }), type);

      expect(message).toBe(
        `${type} declares ${language} as data, so ${leg} has no place: the change that writes a language as data deletes its agent leg.`,
      );
    }
  });

  test("a provider package whose manifest states its language as data resolves with no agent leg, its overlay being its manifest's", () => {
    const made = root(providerPackage(type, { name: language }));

    expect(providerTriad(made, type)).toMatchObject({ type, layout: "package", agent: null });
  });

  test("a provider package refuses a leg file left for the language its manifest declares as data", () => {
    for (const leg of legs) {
      const message = refusal(root({ ...providerPackage(type, { name: language }), [leg]: CODE }), type);

      expect(message).toBe(
        `${type} declares ${language} as data in packages/provider-${type}/libredb-provider.json, so ${leg} has no place: the change that writes a language as data deletes its agent leg.`,
      );
    }
  });
});

describe("providerTriadViolations", () => {
  test("lists each type-id's problems", () => {
    const made = root({
      ...without(legacyTriad("libredb", LIBREDB_LEGACY_CODE), LIBREDB_LEGACY_CODE),
      ...declaration("libredb", null),
      ...agentLeg("libredb", "libredbkv"),
      // The second type-id is a package's, since LibreDB is the one legacy engine left (#3177).
      ...without(providerPackage("postgres"), "packages/provider-postgres/tests/integration/postgres-provider.test.ts"),
    });
    const violations = providerTriadViolations(made, ["libredb", "postgres"]);

    expect(violations).toEqual([
      expect.stringContaining("libredb has no code"),
      expect.stringContaining("packages/provider-postgres/tests/integration/postgres-provider.test.ts"),
    ]);
  });

  test("is empty when every type-id resolves", () => {
    const made = root({
      ...legacyTriad("libredb", LIBREDB_LEGACY_CODE),
      ...declaration("libredb", null),
      ...agentLeg("libredb", "libredbkv"),
      ...providerPackage("postgres"),
    });

    expect(providerTriadViolations(made, ["libredb", "postgres"])).toEqual([]);
  });
});
