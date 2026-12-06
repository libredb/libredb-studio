/**
 * The resolver that tells a test where a type-id's code and integration test are, in the provider package whose
 * manifest declares it (CLAUDE.md, the provider triad under "Rules & patterns"); the document leg is paused until
 * M18b, so no case needs a doc.
 *
 * Every case is planted in a throwaway root, because the repository holds none of the refusals.
 */
import { afterEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { plantedRoot, removePlantedRoot } from "../../helpers/planted-package";
import { providerTriad, providerTriadViolations } from "../../helpers/provider-layout";

const CODE = "export {};\n";
const DOC = "# Placeholder\n";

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
 * A complete provider package for `type`, whose provider manifest declares `type` stating `data` as its statement
 * language data.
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
 * A complete provider package in `packages/provider-<directoryId>/`, whose provider manifest declares each key of `engines` in order, stating its value as that engine's statement language data, and which holds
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

function without(files: Record<string, string>, ...removed: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([file]) => !removed.includes(file)));
}

/** The message `providerTriad` throws, so each case can match its substrings. */
function refusal(made: string, type: string): string {
  try {
    providerTriad(made, type);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`providerTriad(${type}) resolved, but this case expects a refusal`);
}

describe("the package layout", () => {
  test("resolves a complete provider package", () => {
    const made = root(providerPackage("snowflake"));
    const directory = path.join(made, "packages", "provider-snowflake");

    expect(providerTriad(made, "snowflake")).toEqual({
      type: "snowflake",
      code: path.join(directory, "src"),
      integrationTest: path.join(directory, "tests", "integration", "snowflake-provider.test.ts"),
      agent: null,
    });
  });

  test("a provider package with no doc resolves", () => {
    const made = root(providerPackage("snowflake"));

    expect(Object.keys(providerTriad(made, "snowflake")).sort()).toEqual(["agent", "code", "integrationTest", "type"]);
  });

  test("a type-id no provider package declares is refused", () => {
    const made = root(providerPackage("snowflake"));

    expect(refusal(made, "acmeunserved")).toBe(
      "acmeunserved is declared by no provider package: no packages/provider-<name>/libredb-provider.json declares an engine acmeunserved.",
    );
  });
});

describe("missing legs", () => {
  const pkg = providerPackage("snowflake");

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
      label: "an empty root",
      files: {},
      named: ["snowflake is declared by no provider package"],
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

    expect([providerTriad(made, "alpha"), providerTriad(made, "beta")]).toEqual([
      {
        type: "alpha",
        code: path.join(directory, "src"),
        integrationTest: path.join(directory, "tests", "integration", "alpha-provider.test.ts"),
        agent: null,
      },
      {
        type: "beta",
        code: path.join(directory, "src"),
        integrationTest: path.join(directory, "tests", "integration", "beta-provider.test.ts"),
        agent: null,
      },
    ]);
  });

  test("the second type-id's integration test is required", () => {
    const made = root(without(pair, `${ALPHA}/tests/integration/beta-provider.test.ts`));

    expect(refusal(made, "beta")).toBe(`beta: ${ALPHA}/tests/integration/beta-provider.test.ts is missing.`);
  });

  test("a type-id two packages declare is refused", () => {
    const made = root({ ...pair, ...providerPackageServing("gamma", { gamma: null, beta: null }) });

    expect(refusal(made, "beta")).toBe(
      `beta is declared by more than one provider package: ${ALPHA}, packages/provider-gamma. Each type-id is declared by exactly one package.`,
    );
  });

  test("an integration test for a type-id the package's manifest does not declare is refused", () => {
    const made = root({
      ...pair,
      ...providerPackage("gamma"),
      [`${ALPHA}/tests/integration/gamma-provider.test.ts`]: CODE,
    });
    const line = `${ALPHA} holds tests/integration/gamma-provider.test.ts, but ${ALPHA}/libredb-provider.json declares no engine gamma: a package's integration tests are for the type-ids its provider manifest declares.`;

    expect(refusal(made, "alpha")).toBe(line);
    expect(refusal(made, "beta")).toBe(line);
    // Gamma's own resolution names the same line from the other side, the loop over every workspace package.
    expect(refusal(made, "gamma").split("\n")).toContain(line);
  });

  test("a directory whose own type-id its manifest does not declare is refused", () => {
    const made = root(providerPackageServing("delta", { beta: null }));

    expect(refusal(made, "beta")).toBe(
      "packages/provider-delta is named for delta, but packages/provider-delta/libredb-provider.json declares no engine delta: a provider package's directory names one of the type-ids its manifest declares.",
    );
  });

  test("the second type-id's language stated as data keeps no agent leg", () => {
    const planted = providerPackageServing("alpha", { alpha: null, beta: { name: "sql" } });
    const leg = "src/lib/agent/languages/sql/engines/beta.ts";

    expect(providerTriad(root(planted), "beta").agent).toBeNull();
    expect(refusal(root({ ...planted, [leg]: CODE }), "beta")).toBe(
      `beta declares sql as data in ${ALPHA}/libredb-provider.json, so ${leg} has no place: the change that writes a language as data deletes its agent leg.`,
    );
  });

  test("a package test named for no engine id is not a type-id's integration test", () => {
    const made = root({ ...pair, [`${ALPHA}/tests/integration/agent-provider.test.ts`]: CODE });

    expect(providerTriadViolations(made, ["alpha", "beta"])).toEqual([]);
  });

  test("a package's own fault is listed once by providerTriadViolations", () => {
    const made = root({
      ...pair,
      ...providerPackage("gamma"),
      [`${ALPHA}/tests/integration/gamma-provider.test.ts`]: CODE,
    });

    expect(providerTriadViolations(made, ["alpha", "beta"])).toEqual([
      `${ALPHA} holds tests/integration/gamma-provider.test.ts, but ${ALPHA}/libredb-provider.json declares no engine gamma: a package's integration tests are for the type-ids its provider manifest declares.`,
    ]);
  });

  test("a stray doc file in a package claims no type-id", () => {
    const made = root({
      ...providerPackage("elasticsearch"),
      "packages/provider-elasticsearch/docs/libredb.md": DOC,
      ...providerPackage("libredb"),
    });

    expect(providerTriad(made, "libredb").code).toBe(path.join(made, "packages", "provider-libredb", "src"));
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
      ...providerPackage("libredb"),
    });

    expect(providerTriadViolations(made, ["libredb"])).toEqual([]);
  });
});

describe("the agent leg of a statement language a provider package declares as data", () => {
  // A planted type-id and language: the rule is the manifest's, read apart from any register row.
  const type = "acmelegdata";
  const language = "acmelegdatalang";
  const legs = [`src/lib/agent/languages/${language}/engines/${type}.ts`];

  test("a provider package whose manifest states its language as data resolves with no agent leg, its overlay being its manifest's", () => {
    const made = root(providerPackage(type, { name: language }));

    expect(providerTriad(made, type)).toMatchObject({ type, agent: null });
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
    const made = root(
      without(providerPackage("postgres"), "packages/provider-postgres/tests/integration/postgres-provider.test.ts"),
    );
    const violations = providerTriadViolations(made, ["libredb", "postgres"]);

    expect(violations).toEqual([
      expect.stringContaining("libredb is declared by no provider package"),
      expect.stringContaining("packages/provider-postgres/tests/integration/postgres-provider.test.ts"),
    ]);
  });

  test("is empty when every type-id resolves", () => {
    const made = root({ ...providerPackage("libredb"), ...providerPackage("postgres") });

    expect(providerTriadViolations(made, ["libredb", "postgres"])).toEqual([]);
  });
});
