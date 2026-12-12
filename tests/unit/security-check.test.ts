import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  checkPosture,
  engineOwner,
  findControlTable,
  isExecuted,
  linkTargets,
  parseTables,
  PROGRAMME_CONTROL_IDS,
  readEngineLayout,
} from "../../scripts/security-check.mjs";

const SCRIPT = path.resolve(import.meta.dir, "../../scripts/security-check.mjs");

/**
 * The guard's own guard. Phase 2's digest-pinning check was structurally unable to fail; these
 * cases exist so this one is not. Each violation family gets a case that PRODUCES it.
 */

/**
 * What `bun tests/run-tests.ts --list` would answer, as the gate asks it for real.
 * One entry per layer the rule covers, including `tests/isolated/`, which used to be
 * counted only because a bash runner happened to name the file.
 */
const DISCOVERED_TESTS = new Set([
  ...PROGRAMME_CONTROL_IDS.map((id) => `tests/security/c-${id}.test.ts`),
  "tests/security/headers.test.ts",
  "tests/unit/a.test.tsx",
  "tests/isolated/factory-singleton.test.ts",
  "tests/evals/agent-loop.test.ts",
  "packages/acme/tests/unit/options.test.ts",
]);
const PLAYWRIGHT_CONFIG = `export default defineConfig({ testDir: "./e2e", projects: [] });`;

/**
 * A planted engine layout, the shape `readEngineLayout` reads from the repository: engine ids (one with a hyphen, as an
 * id may have), the package that holds a provider manifest, a legacy provider directory whose name is not an id, and a
 * statement language the grant register grants to one engine alone.
 */
const LAYOUT = {
  engineIds: new Set(["acme", "acme-cloud"]),
  providerPackages: new Set(["acme"]),
  legacyDirectories: new Set(["acmefam"]),
  singleEngineLanguages: new Set(["acmeql"]),
};

const HEADER = "| ID | Control | Status | Enforced in | Verified by |";
const DIVIDER = "|---|---|---|---|---|";

function page(rows: string[]): string {
  return ["# Security Posture", "", HEADER, DIVIDER, ...rows, ""].join("\n");
}

function row(id: string, status: string, verified: string, enforced = "[`src/proxy.ts`](../src/proxy.ts)"): string {
  return `| ${id} | Something | ${status} | ${enforced} | ${verified} |`;
}

/** A complete, clean page: one row per programme control, all linking a file that exists and runs. */
function cleanRows(): string[] {
  return PROGRAMME_CONTROL_IDS.map((id) =>
    row(id, "Implemented", `[\`tests/security/c-${id}.test.ts\`](../tests/security/c-${id}.test.ts)`),
  );
}

const CLEAN_SECURITY_TESTS = PROGRAMME_CONTROL_IDS.map((id) => `tests/security/c-${id}.test.ts`);

function run(overrides: Record<string, unknown> = {}) {
  return checkPosture({
    posture: page(cleanRows()),
    discoveredTests: DISCOVERED_TESTS,
    playwrightConfig: PLAYWRIGHT_CONFIG,
    engineLayout: LAYOUT,
    exists: () => true,
    securityTestFiles: CLEAN_SECURITY_TESTS,
    ...overrides,
  });
}

describe("parseTables and findControlTable", () => {
  test("finds the control table by its header, not by a heading a translator could change", () => {
    const table = findControlTable(parseTables(page(cleanRows())));

    expect(table?.rows).toHaveLength(PROGRAMME_CONTROL_IDS.length);
  });

  test("the programme ends with the reserved role for Kubernetes-discovered connections, the OpenShift self review, admin rule and platform check, the Kubernetes discovery controls, the operator's own namespace, the OpenShift console plugin's server, a seed's agent credential, a seed's read roots, the shared Google sign-in, the provider built without the SSH tunnel's secret fields, the review record every agent and MCP statement gate reads, the one scrub of a provider's text on the agent, hand-over and MCP paths, the operator's CA certificates handed to the providers whose TLS does not read Node's store, the connection that never opens Studio's own storage files, core's decision about every SSH tunnel before it dials, the server's confirmation of a run, the fields an engine declares for a seed file alone, Studio's grant of every policy and MCP claim a declaration requests, then the name a verifying TLS mode checks", () => {
    expect(PROGRAMME_CONTROL_IDS.slice(-21)).toEqual([
      "3.30",
      "3.31",
      "3.32",
      "3.33",
      "3.34",
      "3.35",
      "3.36",
      "3.37",
      "3.38",
      "3.39",
      "3.40",
      "3.41",
      "3.42",
      "3.43",
      "3.44",
      "3.45",
      "3.46",
      "3.47",
      "3.48",
      "3.49",
      "3.50",
    ]);
    expect(PROGRAMME_CONTROL_IDS).toHaveLength(63);
  });

  test("ignores a table that is not the control table", () => {
    const other = ["| A | B |", "|---|---|", "| 1 | 2 |", ""].join("\n");

    expect(findControlTable(parseTables(other))).toBeNull();
  });

  test("a line starting with a pipe that is not a table is not mistaken for one", () => {
    expect(parseTables("| not a table\nnor this\n")).toEqual([]);
  });
});

describe("linkTargets", () => {
  test("extracts every markdown link target in a cell", () => {
    expect(linkTargets("[`a`](../a.ts), [`b`](../b.ts)")).toEqual(["a.ts", "b.ts"]);
  });

  test("returns nothing for a cell with no link", () => {
    expect(linkTargets("Implemented")).toEqual([]);
  });

  test("ignores an absolute URL, which names nothing in this repository", () => {
    expect(linkTargets("[docs](https://example.com/x)")).toEqual([]);
  });
});

describe("isExecuted", () => {
  const context = { discoveredTests: DISCOVERED_TESTS, playwrightConfig: PLAYWRIGHT_CONFIG };

  test("a tests/security file the runner collects is run", () => {
    expect(isExecuted("tests/security/headers.test.ts", context).executed).toBe(true);
  });

  test("a tests/unit .test.tsx file is run", () => {
    expect(isExecuted("tests/unit/a.test.tsx", context).executed).toBe(true);
  });

  test("a disabled file is NOT run even though it exists", () => {
    expect(isExecuted("tests/security/headers.test.ts.disabled", context).executed).toBe(false);
  });

  test("a tests/isolated file is run because the runner discovers it, and a file that is not there is not", () => {
    expect(isExecuted("tests/isolated/factory-singleton.test.ts", context).executed).toBe(true);
    // The negative is what the rule is for: a path named by docs/SECURITY.md that no
    // longer exists (renamed, deleted, or never created) is not a verified control.
    expect(isExecuted("tests/isolated/never-written.test.ts", context).executed).toBe(false);
  });

  test("an eval test counts too, which the old hardcoded directory list missed", () => {
    expect(isExecuted("tests/evals/agent-loop.test.ts", context).executed).toBe(true);
  });

  test("a provider package's test the runner collects is run, and one it does not collect is not", () => {
    // The Verified by column requires a test, and the runner runs every packages/*/tests file (tests/run-tests.ts).
    const verifying = { ...context, requireTest: true };
    expect(isExecuted("packages/acme/tests/unit/options.test.ts", verifying)).toEqual({
      executed: true,
      reason: "tests/run-tests.ts",
    });
    expect(isExecuted("packages/acme/tests/unit/never-written.test.ts", verifying)).toEqual({
      executed: false,
      reason: "not collected by tests/run-tests.ts",
    });
    // A package's source file is not a test.
    expect(isExecuted("packages/acme/src/options.ts", verifying)).toEqual({
      executed: false,
      reason: "not a test",
    });
  });

  test("an e2e spec is run when playwright's testDir is the e2e directory", () => {
    expect(isExecuted("e2e/security-headers.spec.ts", context).executed).toBe(true);
  });

  test("an e2e spec is NOT counted when playwright points somewhere else", () => {
    const moved = { ...context, playwrightConfig: 'export default defineConfig({ testDir: "./other" });' };

    expect(isExecuted("e2e/security-headers.spec.ts", moved).executed).toBe(false);
  });

  test("a source file is not a test and is not subject to this check", () => {
    expect(isExecuted("src/proxy.ts", context).executed).toBe(true);
  });

  test("a non-test file is rejected when the caller requires a test (the Verified by column)", () => {
    expect(isExecuted("SECURITY.md", { ...context, requireTest: true })).toEqual({
      executed: false,
      reason: "not a test",
    });
  });

  test("a real test still passes when the caller requires a test", () => {
    expect(isExecuted("tests/security/headers.test.ts", { ...context, requireTest: true }).executed).toBe(true);
  });
});

describe("checkPosture", () => {
  test("a page in sync produces no violations", () => {
    expect(run()).toEqual([]);
  });

  describe("a link to the plugins repository's SDK", () => {
    const COMMIT = "3b19c8c1d3eddca958fbb396153101f1a6a1d76c";
    const PINNED = `https://github.com/libredb/libredb-studio-plugins/blob/${COMMIT}/sdk/src/net/tls.ts`;
    const PINNED_TEST = `https://github.com/libredb/libredb-studio-plugins/blob/${COMMIT}/sdk/tests/net/tls.test.ts`;

    /** The clean page with control 0.1's cells replaced. */
    function withRow(enforced: string, verified: string) {
      const rows = cleanRows();
      rows[0] = row("0.1", "Implemented", verified, enforced);
      return run({
        posture: page(rows),
        securityTestFiles: CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-0.1.test.ts"),
      });
    }

    test("pinned to a commit and under sdk/, it is evidence in either cell, and verifies a control alone", () => {
      expect(withRow(`[\`tls.ts\`](${PINNED})`, `[\`tls.test.ts\`](${PINNED_TEST})`)).toEqual([]);
    });

    test("a pinned SDK file outside sdk/tests/ is no verifier: it is refused in the Verified by cell, as a local file that is no test is", () => {
      expect(withRow("[`src/proxy.ts`](../src/proxy.ts)", `[\`tls.ts\`](${PINNED})`)).toEqual([
        `docs/SECURITY.md: control 0.1 links ${PINNED} in its Verified by cell, which is never executed (not a test of the plugins repository's SDK, under sdk/tests/)`,
        "docs/SECURITY.md: control 0.1 claims 'Implemented' but links nothing that verifies it",
      ]);
    });

    for (const [what, url] of [
      [
        "a branch name instead of a commit",
        "https://github.com/libredb/libredb-studio-plugins/blob/main/sdk/src/net/tls.ts",
      ],
      ["another repository", `https://github.com/libredb/libredb-studio/blob/${COMMIT}/sdk/src/net/tls.ts`],
      [
        "another top directory",
        `https://github.com/libredb/libredb-studio-plugins/blob/${COMMIT}/providers/redis/src/index.ts`,
      ],
      ["another host", "https://example.com/sdk/src/net/tls.ts"],
    ]) {
      test(`${what} is refused by name, in either cell`, () => {
        const refusal = (cell: string) =>
          `docs/SECURITY.md: control 0.1 links ${url} in its ${cell} cell, an absolute URL that is not a file of the plugins repository's SDK pinned to a commit (https://github.com/libredb/libredb-studio-plugins/blob/<40 hex>/sdk/<path>)`;
        expect(withRow(`[\`x\`](${url})`, `[\`t\`](${PINNED_TEST})`)).toEqual([refusal("Enforced in")]);
        expect(withRow("[`src/proxy.ts`](../src/proxy.ts)", `[\`x\`](${url})`)).toEqual([
          refusal("Verified by"),
          "docs/SECURITY.md: control 0.1 claims 'Implemented' but links nothing that verifies it",
        ]);
      });
    }
  });

  test("names a linked file that does not exist", () => {
    const violations = run({ exists: (p: string) => p !== "tests/security/c-1.3.test.ts" });

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("tests/security/c-1.3.test.ts");
    expect(violations[0]).toContain("does not exist");
  });

  test("names a linked test that exists but never runs", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", "[`t`](../tests/security/c-0.1.test.ts.disabled)");

    const violations = checkPosture({
      posture: page(rows),
      discoveredTests: DISCOVERED_TESTS,
      playwrightConfig: PLAYWRIGHT_CONFIG,
      engineLayout: LAYOUT,
      exists: () => true,
      securityTestFiles: CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-0.1.test.ts"),
    });

    expect(violations.some((v) => v.includes("is never executed"))).toBe(true);
  });

  test("names a security test that no row accounts for", () => {
    const violations = run({
      securityTestFiles: [...CLEAN_SECURITY_TESTS, "tests/security/orphan.test.ts"],
    });

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("tests/security/orphan.test.ts");
    expect(violations[0]).toContain("no control row");
  });

  test("rejects a status outside the closed vocabulary", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Shipped", "[`t`](../tests/security/c-0.1.test.ts)");

    const violations = checkPosture({
      posture: page(rows),
      discoveredTests: DISCOVERED_TESTS,
      playwrightConfig: PLAYWRIGHT_CONFIG,
      engineLayout: LAYOUT,
      exists: () => true,
      securityTestFiles: CLEAN_SECURITY_TESTS,
    });

    expect(violations.some((v) => v.includes("Shipped"))).toBe(true);
  });

  test("rejects a claim with nothing verifying it", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", "none yet");

    const violations = checkPosture({
      posture: page(rows),
      discoveredTests: DISCOVERED_TESTS,
      playwrightConfig: PLAYWRIGHT_CONFIG,
      engineLayout: LAYOUT,
      exists: () => true,
      securityTestFiles: CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-0.1.test.ts"),
    });

    expect(violations.some((v) => v.includes("claims 'Implemented' but links nothing"))).toBe(true);
  });

  test("allows 'Not implemented' to link nothing, because there is nothing to verify", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Not implemented", "-");

    const violations = checkPosture({
      posture: page(rows),
      discoveredTests: DISCOVERED_TESTS,
      playwrightConfig: PLAYWRIGHT_CONFIG,
      engineLayout: LAYOUT,
      exists: () => true,
      securityTestFiles: CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-0.1.test.ts"),
    });

    expect(violations).toEqual([]);
  });

  test("names a programme control the page forgot", () => {
    const violations = checkPosture({
      posture: page(cleanRows().slice(1)),
      discoveredTests: DISCOVERED_TESTS,
      playwrightConfig: PLAYWRIGHT_CONFIG,
      engineLayout: LAYOUT,
      exists: () => true,
      securityTestFiles: CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-0.1.test.ts"),
    });

    expect(violations.some((v) => v.includes("missing 0.1"))).toBe(true);
  });

  test("names a row the programme does not have", () => {
    const rows = [...cleanRows(), row("9.9", "Implemented", "[`t`](../tests/security/c-9.9.test.ts)")];
    const violations = checkPosture({
      posture: page(rows),
      discoveredTests: DISCOVERED_TESTS,
      playwrightConfig: PLAYWRIGHT_CONFIG,
      engineLayout: LAYOUT,
      exists: () => true,
      securityTestFiles: [...CLEAN_SECURITY_TESTS, "tests/security/c-9.9.test.ts"],
    });

    expect(violations.some((v) => v.includes("not in the programme"))).toBe(true);
  });

  test("rejects a 'Verified by' link that is not a test at all", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", "[`policy`](../SECURITY.md)");
    const violations = checkPosture({
      posture: page(rows),
      discoveredTests: DISCOVERED_TESTS,
      playwrightConfig: PLAYWRIGHT_CONFIG,
      engineLayout: LAYOUT,
      exists: () => true,
      securityTestFiles: CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-0.1.test.ts"),
    });

    expect(violations.some((v) => v.includes("SECURITY.md") && v.includes("not a test"))).toBe(true);
  });

  test("still allows a non-test source file in the 'Enforced in' column", () => {
    const rows = cleanRows();
    rows[0] = row(
      "0.1",
      "Implemented",
      "[`t`](../tests/security/c-0.1.test.ts)",
      "[`docs/SECURITY.md`](../docs/SECURITY.md)",
    );

    expect(
      checkPosture({
        posture: page(rows),
        discoveredTests: DISCOVERED_TESTS,
        playwrightConfig: PLAYWRIGHT_CONFIG,
        engineLayout: LAYOUT,
        exists: () => true,
        securityTestFiles: CLEAN_SECURITY_TESTS,
      }),
    ).toEqual([]);
  });

  test("sabotage: a duplicate control id is caught even though every id individually belongs to the programme", () => {
    const rows = [...cleanRows(), row("0.1", "Implemented", "[`t`](../tests/security/c-0.1-again.test.ts)")];
    const violations = checkPosture({
      posture: page(rows),
      discoveredTests: DISCOVERED_TESTS,
      playwrightConfig: PLAYWRIGHT_CONFIG,
      engineLayout: LAYOUT,
      exists: () => true,
      securityTestFiles: [...CLEAN_SECURITY_TESTS, "tests/security/c-0.1-again.test.ts"],
    });

    expect(violations.some((v) => v.includes("duplicate") && v.includes("0.1"))).toBe(true);
  });

  test("a page whose control table cannot be found fails loudly instead of passing vacuously", () => {
    const violations = checkPosture({
      posture: "# Security Posture\n\nno table here\n",
      discoveredTests: DISCOVERED_TESTS,
      playwrightConfig: PLAYWRIGHT_CONFIG,
      engineLayout: LAYOUT,
      exists: () => true,
      securityTestFiles: CLEAN_SECURITY_TESTS,
    });

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("no control table");
  });
});

describe("engineOwner", () => {
  test("a legacy provider's file is an engine's", () => {
    expect(engineOwner("src/lib/db/providers/sql/acme.ts", LAYOUT)).toBe("a legacy provider's file");
    expect(engineOwner("src/lib/db/providers/sql/acmefam/client.ts", LAYOUT)).toBe("a legacy provider's file");
  });

  test("a file of a package that holds a provider manifest is an engine's, its tests and docs included", () => {
    for (const file of [
      "packages/acme/src/open.ts",
      "packages/acme/tests/unit/x.test.ts",
      "packages/acme/docs/acme.md",
    ]) {
      expect(engineOwner(file, LAYOUT)).toBe("a provider package's file");
    }
  });

  test("the SDK's and the grant register's files are not an engine's, since neither holds a provider manifest", () => {
    expect(engineOwner("packages/sdk/src/net/tls.ts", LAYOUT)).toBeNull();
    expect(engineOwner("packages/sdk/tests/net/tls.test.ts", LAYOUT)).toBeNull();
    expect(engineOwner("packages/grant-register/src/register.json", LAYOUT)).toBeNull();
  });

  test("an engine declaration and an agent overlay, file or directory, are an engine's", () => {
    expect(engineOwner("src/lib/db/engine-declarations/acme.json", LAYOUT)).toBe("an engine declaration");
    expect(engineOwner("src/lib/agent/languages/sql/engines/acme.ts", LAYOUT)).toBe("an engine's agent overlay");
    expect(engineOwner("src/lib/agent/languages/sql/engines/", LAYOUT)).toBe("an engine's agent overlay");
    expect(engineOwner("src/lib/agent/languages/sql/engines", LAYOUT)).toBe("an engine's agent overlay");
  });

  test("a module of a statement language one engine alone speaks is an engine's, and a shared language's is not", () => {
    const rule = "a module of a statement language one engine alone speaks";
    expect(engineOwner("src/lib/languages/acmeql/policy.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("src/lib/agent/languages/acmeql/tools.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("src/lib/db/operations/acmeql-admission.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("src/lib/agent/languages/sql/composed.ts", LAYOUT)).toBeNull();
    expect(engineOwner("src/lib/languages/sql/policy.ts", LAYOUT)).toBeNull();
    expect(engineOwner("src/lib/db/operations/read-only-statement.ts", LAYOUT)).toBeNull();
  });

  test("a test in an engine's tree is an engine's, by its id or its legacy directory name", () => {
    expect(engineOwner("tests/unit/db/acme/x.test.ts", LAYOUT)).toBe("a test in an engine's test tree");
    expect(engineOwner("tests/unit/db/acme-cloud/x.test.ts", LAYOUT)).toBe("a test in an engine's test tree");
    expect(engineOwner("tests/unit/db/acmefam/x.test.ts", LAYOUT)).toBe("a test in an engine's test tree");
    expect(engineOwner("tests/unit/db/http/x.test.ts", LAYOUT)).toBeNull();
  });

  test("an integration test is an engine's only when its name starts with an engine id or directory name and a hyphen", () => {
    const rule = "a test in an engine's test tree";
    expect(engineOwner("tests/integration/db/acme-provider.test.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("tests/integration/db/acme-trust-material.test.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("tests/integration/db/acme-cloud-provider.test.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("tests/integration/db/acmefam-provider.test.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("tests/integration/db/acmex-provider.test.ts", LAYOUT)).toBeNull();
    expect(engineOwner("tests/integration/db/reserved-storage-paths.test.ts", LAYOUT)).toBeNull();
  });

  test("an engine's directory linked without a trailing slash is an engine's, under every directory rule", () => {
    expect(engineOwner("src/lib/db/providers", LAYOUT)).toBe("a legacy provider's file");
    expect(engineOwner("src/lib/db/providers/sql/acmefam", LAYOUT)).toBe("a legacy provider's file");
    expect(engineOwner("packages/acme", LAYOUT)).toBe("a provider package's file");
    expect(engineOwner("src/lib/db/engine-declarations", LAYOUT)).toBe("an engine declaration");
    const language = "a module of a statement language one engine alone speaks";
    expect(engineOwner("src/lib/languages/acmeql", LAYOUT)).toBe(language);
    expect(engineOwner("src/lib/agent/languages/acmeql", LAYOUT)).toBe(language);
    expect(engineOwner("tests/unit/db/acme", LAYOUT)).toBe("a test in an engine's test tree");
    expect(engineOwner("packages/sdk", LAYOUT)).toBeNull();
    expect(engineOwner("src/lib/languages/sql", LAYOUT)).toBeNull();
    expect(engineOwner("tests/unit/db/acme-fully-qualified-host.test.ts", LAYOUT)).toBeNull();
  });

  test("a core path whose name only contains an engine word is not an engine's", () => {
    const namesakes = { ...LAYOUT, engineIds: new Set([...LAYOUT.engineIds, "kubernetes", "sqlite"]) };
    for (const file of [
      "src/lib/kubernetes-access/gate.ts",
      "src/lib/storage/providers/sqlite.ts",
      "tests/integration/storage/sqlite-credential-reseal.test.ts",
      "tests/security/x.test.ts",
      "docker/discover-kubernetes.mjs",
    ]) {
      expect(engineOwner(file, namesakes)).toBeNull();
    }
  });
});

describe("readEngineLayout", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** A planted repository root holding the given files, each written with its parent directories. */
  function plant(files: Record<string, string>): string {
    const root = mkdtempSync(path.join(tmpdir(), "security-check-layout-"));
    roots.push(root);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    return root;
  }

  const REGISTER = JSON.stringify([
    { engine: "acme", grants: { statementLanguage: "acmeql" } },
    { engine: "beta", grants: { statementLanguage: "sql" } },
    { engine: "gamma", grants: { statementLanguage: "sql" } },
    { engine: "delta", grants: { statementLanguage: null } },
  ]);

  test("reads engine ids from the declarations and the provider manifests, and the packages that hold a manifest", () => {
    const root = plant({
      "src/lib/db/engine-declarations/acme.json": "{}",
      "packages/beta/libredb-provider.json": JSON.stringify({ engines: [{ id: "beta" }] }),
      "packages/sdk/package.json": "{}",
    });

    const layout = readEngineLayout(root);

    expect([...layout.engineIds].sort()).toEqual(["acme", "beta"]);
    expect([...layout.providerPackages]).toEqual(["beta"]);
  });

  test("reads the legacy provider directory names and the languages the register grants to one engine alone", () => {
    const root = plant({
      "src/lib/db/providers/sql/acmefam/client.ts": "",
      "src/lib/db/providers/sql/shared.ts": "",
      "packages/grant-register/src/register.json": REGISTER,
    });

    const layout = readEngineLayout(root);

    expect([...layout.legacyDirectories]).toEqual(["acmefam"]);
    expect([...layout.singleEngineLanguages]).toEqual(["acmeql"]);
  });

  test("a root with none of these reads empty sets", () => {
    const layout = readEngineLayout(plant({ "README.md": "" }));

    expect(
      [layout.engineIds, layout.providerPackages, layout.legacyDirectories, layout.singleEngineLanguages].map(
        (s) => s.size,
      ),
    ).toEqual([0, 0, 0, 0]);
  });

  test("refuses a manifest that is not JSON, naming the file", () => {
    const root = plant({ "packages/beta/libredb-provider.json": "{ engines: " });

    expect(() => readEngineLayout(root)).toThrow("packages/beta/libredb-provider.json");
  });

  test("refuses a manifest whose engines is not an array of objects with a string id, naming the file", () => {
    for (const manifest of [
      {},
      { engines: {} },
      { engines: [{}] },
      { engines: [{ id: 7 }] },
      { engines: ["beta"] },
      [],
    ]) {
      const root = plant({ "packages/beta/libredb-provider.json": JSON.stringify(manifest) });

      expect(() => readEngineLayout(root)).toThrow("packages/beta/libredb-provider.json");
    }
  });

  test("refuses a register that is not an array of rows with a string engine and a grants object, naming the file", () => {
    for (const register of [
      {},
      [{ grants: {} }],
      [{ engine: "acme" }],
      [{ engine: "acme", grants: null }],
      [{ engine: "acme", grants: { statementLanguage: 3 } }],
    ]) {
      const root = plant({ "packages/grant-register/src/register.json": JSON.stringify(register) });

      expect(() => readEngineLayout(root)).toThrow("packages/grant-register/src/register.json");
    }
    expect(() => readEngineLayout(plant({ "packages/grant-register/src/register.json": "[" }))).toThrow(
      "packages/grant-register/src/register.json",
    );
  });
});

describe("the ENGINE check", () => {
  test("sabotage: a row whose Enforced in links an engine's file is refused, naming the control, the path and the rule", () => {
    const rows = cleanRows();
    rows[3] = row(
      "0.4",
      "Implemented",
      "[`t`](../tests/security/c-0.4.test.ts)",
      "[`acme.ts`](../src/lib/db/providers/sql/acme.ts)",
    );

    expect(run({ posture: page(rows) })).toEqual([
      "docs/SECURITY.md: control 0.4 links src/lib/db/providers/sql/acme.ts, which is an engine's (a legacy provider's file): a row links only Studio's own files and tests",
    ]);
  });

  test("sabotage: a row whose Verified by links a test in an engine's tree is refused, even though the runner runs it", () => {
    const rows = cleanRows();
    rows[0] = row(
      "0.1",
      "Implemented",
      "[`t`](../tests/security/c-0.1.test.ts), [`options`](../packages/acme/tests/unit/options.test.ts)",
    );

    expect(run({ posture: page(rows) })).toEqual([
      "docs/SECURITY.md: control 0.1 links packages/acme/tests/unit/options.test.ts, which is an engine's (a provider package's file): a row links only Studio's own files and tests",
    ]);
  });

  test("an engine link is reported beside a missing file, not instead of it", () => {
    const rows = cleanRows();
    rows[0] = row(
      "0.1",
      "Implemented",
      "[`t`](../tests/security/c-0.1.test.ts), [`x`](../tests/unit/db/acme/x.test.ts)",
    );

    const violations = run({ posture: page(rows), exists: (p: string) => p !== "tests/unit/db/acme/x.test.ts" });

    expect(violations).toEqual([
      "docs/SECURITY.md: control 0.1 links tests/unit/db/acme/x.test.ts, which is an engine's (a test in an engine's test tree): a row links only Studio's own files and tests",
      "docs/SECURITY.md: control 0.1 links tests/unit/db/acme/x.test.ts, which does not exist",
    ]);
  });

  test("checkPosture refuses a call without an engine layout instead of passing vacuously", () => {
    expect(() =>
      // @ts-expect-error: the call leaves out engineLayout on purpose, as a caller that forgot it would.
      checkPosture({
        posture: page(cleanRows()),
        discoveredTests: DISCOVERED_TESTS,
        playwrightConfig: PLAYWRIGHT_CONFIG,
        exists: () => true,
        securityTestFiles: CLEAN_SECURITY_TESTS,
      }),
    ).toThrow("engineLayout");
  });

  test("sabotage: a link in a row's Control or Status cell to an engine's file is refused, naming the control", () => {
    const rows = cleanRows();
    rows[0] = `| 0.1 | Bounded as [acme does](../packages/acme/src/index.ts) | Implemented | [\`src/proxy.ts\`](../src/proxy.ts) | [\`t\`](../tests/security/c-0.1.test.ts) |`;
    rows[1] = `| 0.2 | Something | Implemented, see [acme](../packages/acme#bounds) | [\`src/proxy.ts\`](../src/proxy.ts) | [\`t\`](../tests/security/c-0.2.test.ts) |`;

    expect(run({ posture: page(rows) })).toEqual([
      "docs/SECURITY.md: control 0.1 links packages/acme/src/index.ts, which is an engine's (a provider package's file): a row links only Studio's own files and tests",
      "docs/SECURITY.md: control 0.2 has status 'Implemented, see [acme](../packages/acme#bounds)', which is not one of Implemented, Partial, Not implemented",
      "docs/SECURITY.md: control 0.2 links packages/acme, which is an engine's (a provider package's file): a row links only Studio's own files and tests",
    ]);
  });

  test("sabotage: a row or prose link to an engine's directory with no trailing slash is refused", () => {
    const rows = cleanRows();
    rows[3] = row("0.4", "Implemented", "[`t`](../tests/security/c-0.4.test.ts)", "[`pkg`](../packages/acme)");
    const posture = [page(rows), "See [the providers](../src/lib/db/providers).", ""].join("\n");
    const line = posture.split("\n").findIndex((l) => l.startsWith("See ")) + 1;

    expect(run({ posture })).toEqual([
      "docs/SECURITY.md: control 0.4 links packages/acme, which is an engine's (a provider package's file): a row links only Studio's own files and tests",
      `docs/SECURITY.md: line ${line} links src/lib/db/providers, which is an engine's (a legacy provider's file): the page links only Studio's own files and tests`,
    ]);
  });

  test("sabotage: a link in the page's prose to an engine's file is refused, naming the line", () => {
    const posture = [
      page(cleanRows()),
      "## Notes",
      "",
      "See [the guide](./GOVERNANCE.md#key-rotation), [the policy](https://example.com/p) and [this](#controls).",
      "And [acme's doc](../packages/acme/docs/acme.md#bounds) and [the overlay](../src/lib/agent/languages/sql/engines/acme.ts).",
      "",
    ].join("\n");
    const line = posture.split("\n").findIndex((l) => l.startsWith("And ")) + 1;

    expect(run({ posture })).toEqual([
      `docs/SECURITY.md: line ${line} links packages/acme/docs/acme.md, which is an engine's (a provider package's file): the page links only Studio's own files and tests`,
      `docs/SECURITY.md: line ${line} links src/lib/agent/languages/sql/engines/acme.ts, which is an engine's (an engine's agent overlay): the page links only Studio's own files and tests`,
    ]);
  });
});

describe("security-check CLI", () => {
  // This is the real verifier for control 0.4 ("The security policy states only what the code
  // does"): every other test above proves the RULES are right against synthetic fixtures, but 0.4
  // is a claim about docs/SECURITY.md itself, and only running the checker against the actual
  // repository proves that claim. Docs/SECURITY.md's own 0.4 row links this test.
  test("passes against the real docs/SECURITY.md and the real repository", () => {
    const result = Bun.spawnSync(["node", SCRIPT]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("OK");
  });
});
