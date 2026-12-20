import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  checkDeclarations,
  checkPosture,
  engineOwner,
  findControlTable,
  formatListing,
  isExecuted,
  linkTargets,
  parseTables,
  PROGRAMME_CONTROL_IDS,
  readDeclarations,
  readEngineLayout,
  runCheck,
  SDK_EVIDENCE,
} from "../../scripts/security-check.mjs";
import { plantedBundledList, plantedInstalledPackage } from "../helpers/planted-bundled-list";
import { shippedEngineIds } from "../helpers/shipped-engines";

const SCRIPT = path.resolve(import.meta.dir, "../../scripts/security-check.mjs");
const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../..");

/**
 * A test that runs the CLI waits for a node process that parses about 1,160 test files. Four copies of the checker at
 * once on one core (`taskset -c 0`), the way a slow CI runner is reproduced, took 9.4 to 10.6 s each, and up to 17.9 s
 * on a loaded machine, past bun's 5 s default that failed both CLI tests on CI, so these tests state their own bound.
 */
const CLI_TIMEOUT = 30_000;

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
  "tests/unit/db/acme/options.test.ts",
]);
const PLAYWRIGHT_CONFIG = `export default defineConfig({ testDir: "./e2e", projects: [] });`;

/**
 * A planted engine layout, the shape `readEngineLayout` reads from the repository: engine ids (one with a hyphen, as an
 * id may have), a legacy provider directory whose name is not an id, and a
 * statement language the grant register grants to one engine alone.
 */
const LAYOUT = {
  engineIds: new Set(["acme", "acme-cloud"]),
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

  test("the programme ends with the reserved role for Kubernetes-discovered connections, the OpenShift self review, admin rule and platform check, the Kubernetes discovery controls, the operator's own namespace, the OpenShift console plugin's server, a seed's agent credential, a seed's read roots, the metadata egress of the server's own cloud identity, the provider built without the SSH tunnel's secret fields, the review record every agent and MCP statement gate reads, the one scrub of a provider's text on the agent, hand-over and MCP paths, the operator's CA certificates handed to the providers whose TLS does not read Node's store, the connection that never opens Studio's own storage files, core's decision about every SSH tunnel before it dials, the server's confirmation of a run, the fields an engine declares for a seed file alone, Studio's grant of every policy and MCP claim a declaration requests, then the name a verifying TLS mode checks", () => {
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
    expect(PROGRAMME_CONTROL_IDS).toHaveLength(66);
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
    const TAG = "@libredb/provider-sdk@0.2.0";
    const COMMIT = "3b19c8c1d3eddca958fbb396153101f1a6a1d76c";
    const PINNED = `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/sdk/src/net/tls.ts`;
    const PINNED_TEST = `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/sdk/tests/net/tls.test.ts`;

    /** The clean page with control 0.1's cells replaced. */
    function withRow(enforced: string, verified: string) {
      const rows = cleanRows();
      rows[0] = row("0.1", "Implemented", verified, enforced);
      return run({
        posture: page(rows),
        securityTestFiles: CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-0.1.test.ts"),
      });
    }

    test("at a release tag of the SDK and under sdk/, it is evidence in either cell, and verifies a control alone", () => {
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
        "a branch name instead of a release tag",
        "https://github.com/libredb/libredb-studio-plugins/blob/main/sdk/src/net/tls.ts",
      ],
      [
        "a commit instead of a release tag",
        `https://github.com/libredb/libredb-studio-plugins/blob/${COMMIT}/sdk/src/net/tls.ts`,
      ],
      [
        "another package's release tag",
        "https://github.com/libredb/libredb-studio-plugins/blob/@libredb/provider-redis@0.1.1/sdk/src/net/tls.ts",
      ],
      ["another repository", `https://github.com/libredb/libredb-studio/blob/${TAG}/sdk/src/net/tls.ts`],
      [
        "another top directory",
        `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/providers/redis/src/index.ts`,
      ],
      ["another host", "https://example.com/sdk/src/net/tls.ts"],
    ]) {
      test(`${what} is refused by name, in either cell`, () => {
        const refusal = (cell: string) =>
          `docs/SECURITY.md: control 0.1 links ${url} in its ${cell} cell, an absolute URL that is not a file under sdk/ of the plugins repository at a release tag of the SDK (\`@libredb/provider-sdk@<version>\`)`;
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
    expect(engineOwner("src/lib/db/engine-declarations", LAYOUT)).toBe("an engine declaration");
    const language = "a module of a statement language one engine alone speaks";
    expect(engineOwner("src/lib/languages/acmeql", LAYOUT)).toBe(language);
    expect(engineOwner("src/lib/agent/languages/acmeql", LAYOUT)).toBe(language);
    expect(engineOwner("tests/unit/db/acme", LAYOUT)).toBe("a test in an engine's test tree");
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

  /** An empty bundled list: a root the bundled set reads as bundling no package. */
  const NO_PACKAGES = plantedBundledList([]);

  test("reads engine ids from the manifests of the bundled set", () => {
    const root = plant({
      ...plantedBundledList(["@libredb/provider-acme", "@libredb/provider-beta"]),
      ...plantedInstalledPackage("@libredb/provider-acme", { engines: [{ id: "acme" }, { id: "acme-cloud" }] }),
      ...plantedInstalledPackage("@libredb/provider-beta", { engines: [{ id: "beta" }] }),
    });

    expect([...readEngineLayout(root).engineIds].sort()).toEqual(["acme", "acme-cloud", "beta"]);
  });

  test("the real repository's engine ids are the shipped engines, so a link to a shipped engine's test is refused", () => {
    const layout = readEngineLayout(REPOSITORY_ROOT);
    const ids = shippedEngineIds();
    const posture = [page(cleanRows()), ...ids.map((id) => `See [${id}](../tests/unit/db/${id}/x.test.ts).`), ""].join(
      "\n",
    );

    expect([...layout.engineIds].sort()).toEqual([...ids].sort());
    expect(run({ posture, engineLayout: layout })).toHaveLength(ids.length);
  });

  test("refuses a root whose bundled list the bundled set refuses, with its refusal", () => {
    // The refusal names the list by its absolute path, in the platform's separators.
    expect(() => readEngineLayout(plant({ "README.md": "" }))).toThrow(
      path.join("distribution", "bundled", "package.json"),
    );
  });

  test("refuses a bundled manifest that is not JSON with the bundled set's refusal, naming the file", () => {
    const root = plant({
      ...plantedBundledList(["@libredb/provider-acme"]),
      ...plantedInstalledPackage("@libredb/provider-acme", "{"),
    });

    // The bundled set names the manifest by its absolute path, in the platform's separators.
    expect(() => readEngineLayout(root)).toThrow(
      path.join("distribution", "bundled", "node_modules", "@libredb", "provider-acme", "libredb-provider.json"),
    );
  });

  test("refuses a bundled manifest that has no engines array of string ids, naming the file", () => {
    for (const manifest of [{ engines: {} }, { engines: [{}] }, { engines: [{ id: 3 }] }]) {
      const root = plant({
        ...plantedBundledList(["@libredb/provider-acme"]),
        ...plantedInstalledPackage("@libredb/provider-acme", manifest),
      });

      // The check names the manifest by its repository-relative path, with forward slashes on every platform.
      expect(() => readEngineLayout(root)).toThrow(
        "distribution/bundled/node_modules/@libredb/provider-acme/libredb-provider.json: expected an engines array whose every entry has a string id",
      );
    }
  });

  test("reads the legacy provider directory names and the languages the register grants to one engine alone", () => {
    const root = plant({
      ...NO_PACKAGES,
      "src/lib/db/providers/sql/acmefam/client.ts": "",
      "src/lib/db/providers/sql/shared.ts": "",
      "src/lib/grant-register/register.json": REGISTER,
    });

    const layout = readEngineLayout(root);

    expect([...layout.legacyDirectories]).toEqual(["acmefam"]);
    expect([...layout.singleEngineLanguages]).toEqual(["acmeql"]);
  });

  test("a root that bundles no package and has none of the rest reads empty sets", () => {
    const layout = readEngineLayout(plant(NO_PACKAGES));

    expect([layout.engineIds, layout.legacyDirectories, layout.singleEngineLanguages].map((s) => s.size)).toEqual([
      0, 0, 0,
    ]);
  });

  test("refuses a register that is not an array of rows with a string engine and a grants object, naming the file", () => {
    for (const register of [
      {},
      [{ grants: {} }],
      [{ engine: "acme" }],
      [{ engine: "acme", grants: null }],
      [{ engine: "acme", grants: { statementLanguage: 3 } }],
    ]) {
      const root = plant({ ...NO_PACKAGES, "src/lib/grant-register/register.json": JSON.stringify(register) });

      expect(() => readEngineLayout(root)).toThrow("src/lib/grant-register/register.json");
    }
    expect(() => readEngineLayout(plant({ ...NO_PACKAGES, "src/lib/grant-register/register.json": "[" }))).toThrow(
      "src/lib/grant-register/register.json",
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
      "[`t`](../tests/security/c-0.1.test.ts), [`options`](../tests/unit/db/acme/options.test.ts)",
    );

    expect(run({ posture: page(rows) })).toEqual([
      "docs/SECURITY.md: control 0.1 links tests/unit/db/acme/options.test.ts, which is an engine's (a test in an engine's test tree): a row links only Studio's own files and tests",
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
    rows[0] = `| 0.1 | Bounded as [acme does](../src/lib/db/engine-declarations/acme.json) | Implemented | [\`src/proxy.ts\`](../src/proxy.ts) | [\`t\`](../tests/security/c-0.1.test.ts) |`;
    rows[1] = `| 0.2 | Something | Implemented, see [acme](../src/lib/db/engine-declarations#bounds) | [\`src/proxy.ts\`](../src/proxy.ts) | [\`t\`](../tests/security/c-0.2.test.ts) |`;

    expect(run({ posture: page(rows) })).toEqual([
      "docs/SECURITY.md: control 0.1 links src/lib/db/engine-declarations/acme.json, which is an engine's (an engine declaration): a row links only Studio's own files and tests",
      "docs/SECURITY.md: control 0.2 has status 'Implemented, see [acme](../src/lib/db/engine-declarations#bounds)', which is not one of Implemented, Partial, Not implemented",
      "docs/SECURITY.md: control 0.2 links src/lib/db/engine-declarations, which is an engine's (an engine declaration): a row links only Studio's own files and tests",
    ]);
  });

  test("sabotage: a row or prose link to an engine's directory with no trailing slash is refused", () => {
    const rows = cleanRows();
    rows[3] = row(
      "0.4",
      "Implemented",
      "[`t`](../tests/security/c-0.4.test.ts)",
      "[`decl`](../src/lib/db/engine-declarations)",
    );
    const posture = [page(rows), "See [the providers](../src/lib/db/providers).", ""].join("\n");
    const line = posture.split("\n").findIndex((l) => l.startsWith("See ")) + 1;

    expect(run({ posture })).toEqual([
      "docs/SECURITY.md: control 0.4 links src/lib/db/engine-declarations, which is an engine's (an engine declaration): a row links only Studio's own files and tests",
      `docs/SECURITY.md: line ${line} links src/lib/db/providers, which is an engine's (a legacy provider's file): the page links only Studio's own files and tests`,
    ]);
  });

  test("sabotage: a link in the page's prose to an engine's file is refused, naming the line", () => {
    const posture = [
      page(cleanRows()),
      "## Notes",
      "",
      "See [the guide](./GOVERNANCE.md#key-rotation), [the policy](https://example.com/p) and [this](#controls).",
      "And [acme's tests](../tests/unit/db/acme/x.test.ts#bounds) and [the overlay](../src/lib/agent/languages/sql/engines/acme.ts).",
      "",
    ].join("\n");
    const line = posture.split("\n").findIndex((l) => l.startsWith("And ")) + 1;

    expect(run({ posture })).toEqual([
      `docs/SECURITY.md: line ${line} links tests/unit/db/acme/x.test.ts, which is an engine's (a test in an engine's test tree): the page links only Studio's own files and tests`,
      `docs/SECURITY.md: line ${line} links src/lib/agent/languages/sql/engines/acme.ts, which is an engine's (an engine's agent overlay): the page links only Studio's own files and tests`,
    ]);
  });
});

describe("readDeclarations", () => {
  /** The declarations and refusals of one source string, read as the file `tests/unit/x.test.ts`. */
  const read = (source: string, file = "tests/unit/x.test.ts") => readDeclarations(file, source);

  /** A test a declaring describe registers, so its callback is not empty. */
  const TEST = 'test("t", () => {})';

  test("a plain describe titled 'control <id>: ...' declares that id, at the line of its call", () => {
    expect(
      read(`import { describe, test } from "bun:test";\n\ndescribe("control 1.1: x", () => {\n  ${TEST}\n});\n`),
    ).toEqual({
      declarations: [{ file: "tests/unit/x.test.ts", line: 3, ids: ["1.1"], title: "control 1.1: x" }],
      refusals: [],
    });
  });

  test("a title may declare several ids, comma and space separated", () => {
    expect(read(`describe("control 3.32, 3.33: x", () => ${TEST});`).declarations.map((d) => d.ids)).toEqual([
      ["3.32", "3.33"],
    ]);
  });

  test("a nested describe, test.describe and describe.skipIf and describe.if declare too", () => {
    const source = [
      'describe("outer", () => {',
      `  describe("control 1.2: nested", () => ${TEST});`,
      "});",
      `test.describe("control 1.3: playwright", () => ${TEST});`,
      `describe.skipIf(process.platform === "win32")("control 3.1: conditional", () => ${TEST});`,
      `describe.if(true)("control 3.2: conditional", () => ${TEST});`,
      `describe(\`control 3.6: a template without substitutions\`, () => ${TEST});`,
    ].join("\n");

    expect(read(source)).toEqual({
      declarations: [
        { file: "tests/unit/x.test.ts", line: 2, ids: ["1.2"], title: "control 1.2: nested" },
        { file: "tests/unit/x.test.ts", line: 4, ids: ["1.3"], title: "control 1.3: playwright" },
        { file: "tests/unit/x.test.ts", line: 5, ids: ["3.1"], title: "control 3.1: conditional" },
        { file: "tests/unit/x.test.ts", line: 6, ids: ["3.2"], title: "control 3.2: conditional" },
        {
          file: "tests/unit/x.test.ts",
          line: 7,
          ids: ["3.6"],
          title: "control 3.6: a template without substitutions",
        },
      ],
      refusals: [],
    });
  });

  test("a declaration inside a comment does not count", () => {
    const source = ['// describe("control 1.1: x", () => {});', '/* describe("control 1.2: y", () => {}); */'].join(
      "\n",
    );

    expect(read(source)).toEqual({ declarations: [], refusals: [] });
  });

  test("a title that names a control in the middle is prose, not a declaration", () => {
    expect(read('describe("the seal of control 3.6: x", () => {});')).toEqual({ declarations: [], refusals: [] });
  });

  for (const [what, call, reason] of [
    [
      "describe.skip",
      'describe.skip("control 1.1: x", () => {});',
      "describe.skip is not an admitted describe form: a control is declared only on describe, describe.skipIf, describe.if or test.describe",
    ],
    [
      "describe.todo",
      'describe.todo("control 1.1: x");',
      "describe.todo is not an admitted describe form: a control is declared only on describe, describe.skipIf, describe.if or test.describe",
    ],
    [
      "describe.each",
      'describe.each([1, 2])("control 1.1: x %d", () => {});',
      "describe.each is not an admitted describe form: a control is declared only on describe, describe.skipIf, describe.if or test.describe",
    ],
    [
      "test.describe.skip",
      'test.describe.skip("control 1.1: x", () => {});',
      "test.describe.skip is not an admitted describe form: a control is declared only on describe, describe.skipIf, describe.if or test.describe",
    ],
    ["test", 'test("control 1.1: x", () => {});', "test declares a control: declare it on a describe"],
    ["it", 'it("control 1.1: x", () => {});', "it declares a control: declare it on a describe"],
    [
      "an upper-case prefix",
      'describe("Control 1.1: x", () => {});',
      "malformed declaration 'Control 1.1: x': expected 'control <id>, <id>: <text>' with ids ascending",
    ],
    [
      "a missing colon",
      'describe("control 1.1 x", () => {});',
      "malformed declaration 'control 1.1 x': expected 'control <id>, <id>: <text>' with ids ascending",
    ],
    [
      "a list without the space",
      'describe("control 1.1,3.2: x", () => {});',
      "malformed declaration 'control 1.1,3.2: x': expected 'control <id>, <id>: <text>' with ids ascending",
    ],
    [
      "ids out of order",
      'describe("control 3.10, 3.9: x", () => {});',
      "malformed declaration 'control 3.10, 3.9: x': expected 'control <id>, <id>: <text>' with ids ascending",
    ],
    [
      "a title with substitutions",
      "describe(`control ${id}: x`, () => {});",
      "a declaration whose title has substitutions cannot be read without running it",
    ],
  ]) {
    test(`refuses ${what} by file and line`, () => {
      expect(read(`\n${call}`)).toEqual({
        declarations: [],
        refusals: [{ file: "tests/unit/x.test.ts", line: 2, reason }],
      });
    });
  }

  test("a .tsx file parses as TSX, so JSX text the TS kind reads as a comment does not hide a declaration", () => {
    // Read as TS, `<code>` is a type assertion and the `/*` in its text opens a comment that runs to the end.
    const source = `const hint = <code>tests/*.test.ts</code>;\n\ndescribe("control 0.1: x", () => {\n  ${TEST};\n});\n`;

    expect(read(source, "tests/security/x.test.tsx").declarations.map((d) => d.ids)).toEqual([["0.1"]]);
    expect(read(source, "tests/security/x.TEST.TSX").declarations.map((d) => d.ids)).toEqual([["0.1"]]);
  });

  test("a declaration on a nested describe is read when every describe around it is an admitted form", () => {
    const source = [
      'describe("outer", () => {',
      '  describe.skipIf(process.platform === "win32")("conditional", () => {',
      '    test.describe("playwright", async () => {',
      '      describe.if(true)("gated", function () {',
      `        describe("control 0.2: nested", () => ${TEST});`,
      "      });",
      "    });",
      "  });",
      "});",
      `describe("concise", () => describe("control 0.3: x", () => ${TEST}));`,
    ].join("\n");

    expect(read(source)).toEqual({
      declarations: [
        { file: "tests/unit/x.test.ts", line: 5, ids: ["0.2"], title: "control 0.2: nested" },
        { file: "tests/unit/x.test.ts", line: 10, ids: ["0.3"], title: "control 0.3: x" },
      ],
      refusals: [],
    });
  });

  const PLACEMENT =
    "a declaration sits only at the file's top level or directly in the callback of a describe, describe.skipIf, describe.if or test.describe placed the same way";
  const DECLARING = `describe("control 0.2: x", () => {\n    ${TEST};\n  });`;
  for (const [what, source, inside] of [
    ["inside a parked describe.skip", `describe.skip("parked", () => {\n  ${DECLARING}\n});`, "describe.skip"],
    ["inside describe.todo", `describe.todo("parked", () => {\n  ${DECLARING}\n});`, "describe.todo"],
    ["inside describe.each", `describe.each([1])("parked %d", () => {\n  ${DECLARING}\n});`, "describe.each"],
    // The form is substituted, so scripts/only-check.mjs does not read this source text as a focused call.
    ["inside describe.only", `${"describe.only"}("focused", () => {\n  ${DECLARING}\n});`, "describe.only"],
    ["inside a test", `test("outer", () => {\n  ${DECLARING}\n});`, "test"],
    ["inside an if", `if (false) {\n  ${DECLARING}\n}`, "an if statement"],
    ["under an if without a block", `if (false)\n  ${DECLARING}`, "an if statement"],
    ["inside a loop", `for (const x of []) {\n  ${DECLARING}\n}`, "a loop"],
    ["inside a function", `function parked() {\n  ${DECLARING}\n}`, "a function that is not a describe's callback"],
    [
      "inside an arrow no describe calls",
      `const parked = () => {\n  ${DECLARING}\n};`,
      "a function that is not a describe's callback",
    ],
    [
      "under a describe that sits inside describe.skip",
      `describe.skip("parked", () => {\n  describe("inner", () => {\n  ${DECLARING}\n  });\n});`,
      "describe.skip",
    ],
    ["as the value of an expression", `const suite = ${DECLARING}`, "a VariableDeclaration"],
  ]) {
    test(`refuses a declaration ${what}, naming what it sits in`, () => {
      const line = source.split("\n").findIndex((text) => text.includes("control 0.2")) + 1;

      expect(read(source)).toEqual({
        declarations: [],
        refusals: [
          { file: "tests/unit/x.test.ts", line, reason: `describe declares a control inside ${inside}: ${PLACEMENT}` },
        ],
      });
    });
  }

  test("refuses a declaring describe whose callback registers no test, beside the describe that holds the tests", () => {
    const source = `describe("control 0.2: x", () => {});\ndescribe("the real tests", () => ${TEST});\ndescribe("control 0.3: y");`;
    const reason =
      "describe declares a control but registers no test: declare it on the describe whose tests verify the control";

    expect(read(source)).toEqual({
      declarations: [],
      refusals: [
        { file: "tests/unit/x.test.ts", line: 1, reason },
        { file: "tests/unit/x.test.ts", line: 3, reason },
      ],
    });
  });

  for (const [what, body] of [
    ["only a hook", "beforeEach(() => {});"],
    ["only test.skip", 'test.skip("t", () => {});'],
    ["only test.todo", 'test.todo("t");'],
    ["only it.skipIf(true)", 'it.skipIf(true)("t", () => {});'],
    ["only test.if(false)", 'test.if(false)("t", () => {});'],
    ["its tests only under a nested describe.skip", 'describe.skip("parked", () => {\n    test("t", () => {});\n  });'],
    [
      "its tests only under a nested describe.skipIf(true)",
      'describe.skipIf(true)("parked", () => {\n    test("t", () => {});\n  });',
    ],
    [
      "its tests only under a nested Playwright test.describe.skip",
      'test.describe.skip("parked", () => {\n    test("t", () => {});\n  });',
    ],
    ["only Playwright's test.beforeEach", "test.beforeEach(async () => {});"],
    ["only Playwright's test.use", 'test.use({ locale: "en" });'],
    ["only Playwright's test.describe.configure", 'test.describe.configure({ mode: "serial" });'],
    ["only an empty nested test.describe", 'test.describe("inner", () => {});'],
  ]) {
    test(`refuses a declaring describe that holds ${what}, since no test of it runs`, () => {
      expect(read(`describe("control 0.2: x", () => {\n  ${body}\n});`)).toEqual({
        declarations: [],
        refusals: [
          {
            file: "tests/unit/x.test.ts",
            line: 1,
            reason:
              "describe declares a control but registers no test: declare it on the describe whose tests verify the control",
          },
        ],
      });
    });
  }

  test("counts a test bare or followed by .each(), .skipIf(), .if(), .concurrent or .failing, under describe.each too", () => {
    const source = [
      `describe("control 0.1: each", () => {\n  test.each([1])("t %d", () => {});\n});`,
      `describe("control 0.2: skipIf", () => {\n  it.skipIf(process.platform === "win32")("t", () => {});\n});`,
      `describe("control 0.3: if", () => {\n  test.if(true)("t", () => {});\n});`,
      `describe("control 0.4: concurrent", () => {\n  test.concurrent("t", async () => {});\n});`,
      `describe("control 0.5: failing", () => {\n  it.failing("t", () => {});\n});`,
      `describe("control 0.6: nested", () => {\n  describe.skipIf(false)("inner", () => {\n    ${TEST};\n  });\n});`,
      `describe("control 0.7: table", () => {\n  describe.each([1])("row %d", () => {\n    ${TEST};\n  });\n});`,
    ].join("\n");

    expect(read(source)).toEqual({
      declarations: ["0.1", "0.2", "0.3", "0.4", "0.5", "0.6", "0.7"].map((id) => {
        const line = source.split("\n").findIndex((text) => text.includes(`"control ${id}: `));
        return {
          file: "tests/unit/x.test.ts",
          line: line + 1,
          ids: [id],
          title: source.split("\n")[line].split('"')[1],
        };
      }),
      refusals: [],
    });
  });
});

/** The declarations of the clean page: each row's linked test declares that row. */
const CLEAN_DECLARATIONS = PROGRAMME_CONTROL_IDS.map((id) => ({
  file: `tests/security/c-${id}.test.ts`,
  line: 3,
  ids: [id],
  title: `control ${id}: x`,
}));

function runDeclarations(overrides: Record<string, unknown> = {}) {
  return checkDeclarations({
    posture: page(cleanRows()),
    declarations: CLEAN_DECLARATIONS,
    refusals: [],
    discoveredTests: DISCOVERED_TESTS,
    playwrightConfig: PLAYWRIGHT_CONFIG,
    securityTestFiles: CLEAN_SECURITY_TESTS,
    sdkEvidence: {},
    ...overrides,
  });
}

/** The clean declarations with control `id`'s replaced by `replacement`. */
function declarationsWith(id: string, ...replacement: { file: string; line: number; ids: string[]; title: string }[]) {
  return [...CLEAN_DECLARATIONS.filter((d) => d.ids[0] !== id), ...replacement];
}

describe("checkDeclarations", () => {
  test("a page and declarations in sync produce no violations", () => {
    expect(runDeclarations()).toEqual([]);
  });

  test("FORM: a refusal readDeclarations made is reported by file and line", () => {
    expect(
      runDeclarations({ refusals: [{ file: "tests/unit/a.test.tsx", line: 7, reason: "test declares a control" }] }),
    ).toEqual(["tests/unit/a.test.tsx:7: test declares a control"]);
  });

  test("FORM: a declaration in a helper or a disabled file is refused, as no runner executes it", () => {
    const violations = runDeclarations({
      declarations: [
        ...CLEAN_DECLARATIONS,
        { file: "tests/helpers/x.ts", line: 4, ids: ["0.1"], title: "control 0.1: x" },
        { file: "tests/unit/a.test.ts.disabled", line: 5, ids: ["0.2"], title: "control 0.2: x" },
      ],
    });

    expect(violations).toContain(
      `tests/helpers/x.ts:4: declares control 0.1 in a file no runner executes (not collected by tests/run-tests.ts)`,
    );
    expect(violations).toContain(
      `tests/unit/a.test.ts.disabled:5: declares control 0.2 in a file no runner executes (not collected by tests/run-tests.ts)`,
    );
  });

  test("NAME: a declaration of an id that is no row is refused, and a retired id is refused as retired", () => {
    const violations = runDeclarations({
      declarations: [
        ...CLEAN_DECLARATIONS,
        { file: "tests/unit/a.test.tsx", line: 9, ids: ["9.9"], title: "control 9.9: x" },
        { file: "tests/unit/a.test.tsx", line: 12, ids: ["3.9"], title: "control 3.9: x" },
      ],
    });

    expect(violations).toContain("tests/unit/a.test.tsx:9: declares control 9.9, which is no row of docs/SECURITY.md");
    expect(violations).toContain("tests/unit/a.test.tsx:12: declares control 3.9, a retired id of docs/SECURITY.md");
  });

  test("RUN: an Implemented or Partial row no executed test declares is refused", () => {
    const rows = cleanRows();
    rows[1] = row("0.2", "Partial", "[`t`](../tests/security/c-0.2.test.ts)");

    const violations = runDeclarations({ posture: page(rows), declarations: declarationsWith("0.2") });

    expect(violations).toContain("docs/SECURITY.md: control 0.2 claims 'Partial' but no executed test declares it");
  });

  test("RUN: a row whose only declaration is in a file the runner does not collect is refused", () => {
    const declarations = declarationsWith("0.1", {
      file: "tests/security/c-0.1.test.ts",
      line: 3,
      ids: ["0.1"],
      title: "control 0.1: x",
    });
    const discoveredTests = new Set([...DISCOVERED_TESTS].filter((f) => f !== "tests/security/c-0.1.test.ts"));

    const violations = runDeclarations({ declarations, discoveredTests });

    expect(violations).toContain("docs/SECURITY.md: control 0.1 claims 'Implemented' but no executed test declares it");
  });

  test("RUN: an e2e declaration counts only while playwright's testDir is the e2e directory", () => {
    const rows = cleanRows();
    rows[11] = row("1.1", "Implemented", "[`e2e`](../e2e/security-headers.spec.ts)");
    const declarations = declarationsWith("1.1", {
      file: "e2e/security-headers.spec.ts",
      line: 37,
      ids: ["1.1"],
      title: "control 1.1: x",
    });
    const securityTestFiles = CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-1.1.test.ts");
    const moved = 'export default defineConfig({ testDir: "./other" });';

    expect(runDeclarations({ posture: page(rows), declarations, securityTestFiles })).toEqual([]);
    expect(
      runDeclarations({ posture: page(rows), declarations, securityTestFiles, playwrightConfig: moved }),
    ).toContain("docs/SECURITY.md: control 1.1 claims 'Implemented' but no executed test declares it");
  });

  test("ACCOUNT: a tests/security file that declares no control is refused", () => {
    expect(runDeclarations({ securityTestFiles: [...CLEAN_SECURITY_TESTS, "tests/security/orphan.test.ts"] })).toEqual([
      "docs/SECURITY.md: tests/security/orphan.test.ts declares no control - declare the row it verifies or delete the test",
    ]);
  });

  test("CLAIM: a 'Not implemented' row a test declares is refused", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Not implemented", "[`t`](../tests/security/c-0.1.test.ts)");

    expect(runDeclarations({ posture: page(rows) })).toEqual([
      "docs/SECURITY.md: control 0.1 is 'Not implemented' but tests/security/c-0.1.test.ts:3 declares it - raise its status or drop the declaration",
    ]);
  });

  describe("SDK", () => {
    const TAG = "@libredb/provider-sdk@0.2.0";
    const PINNED_TEST = `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/sdk/tests/net/tls.test.ts`;

    /** The clean page whose control 0.1 also links `url` in its Verified by cell. */
    function pageLinking(url: string) {
      const rows = cleanRows();
      rows[0] = row("0.1", "Implemented", `[\`t\`](../tests/security/c-0.1.test.ts), [\`sdk\`](${url})`);
      return page(rows);
    }

    test("an entry that names a row and the pinned SDK tests its row links is clean", () => {
      expect(runDeclarations({ posture: pageLinking(PINNED_TEST), sdkEvidence: { "0.1": [PINNED_TEST] } })).toEqual([]);
    });

    for (const [what, url] of [
      ["a branch name", "https://github.com/libredb/libredb-studio-plugins/blob/main/sdk/tests/net/tls.test.ts"],
      ["an SDK source file", `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/sdk/src/net/tls.ts`],
      ["a query", `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/sdk/tests/net/tls.test.ts?plain=1`],
    ]) {
      test(`an entry naming ${what} is refused`, () => {
        expect(runDeclarations({ posture: pageLinking(url), sdkEvidence: { "0.1": [url] } })).toEqual([
          `scripts/security-check.mjs: SDK_EVIDENCE for control 0.1 names ${url}, which is not a test under sdk/tests/ of the plugins repository at a release tag of the SDK`,
        ]);
      });
    }

    test("an entry naming no row is refused", () => {
      expect(runDeclarations({ sdkEvidence: { "9.9": [PINNED_TEST] } })).toContain(
        "scripts/security-check.mjs: SDK_EVIDENCE names control 9.9, which is no row of docs/SECURITY.md",
      );
    });

    test("an entry and the page's links must name the same SDK tests, in both directions", () => {
      const other = `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/sdk/tests/net/request.test.ts`;

      expect(runDeclarations({ posture: pageLinking(PINNED_TEST), sdkEvidence: { "0.1": [other] } })).toEqual([
        `scripts/security-check.mjs: SDK_EVIDENCE for control 0.1 names ${other}, which its Verified by cell does not link`,
        `docs/SECURITY.md: control 0.1 links ${PINNED_TEST} in its Verified by cell, which SDK_EVIDENCE does not name`,
      ]);
    });

    test("the shipped SDK_EVIDENCE names only pinned SDK tests", () => {
      const urls = Object.values(SDK_EVIDENCE).flat();

      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) expect(url).toMatch(/\/blob\/@libredb\/provider-sdk@[0-9.]+\/sdk\/tests\//);
    });
  });

  test("EQUIVALENCE: a linked verifier that does not declare its row is refused", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", "[`t`](../tests/security/c-0.1.test.ts), [`a`](../tests/unit/a.test.tsx)");

    expect(runDeclarations({ posture: page(rows) })).toEqual([
      "docs/SECURITY.md: control 0.1 links tests/unit/a.test.tsx in its Verified by cell, but no describe of tests/unit/a.test.tsx declares control 0.1",
    ]);
  });

  test("EQUIVALENCE: a declaration whose file its row does not link is refused", () => {
    const declarations = [
      ...CLEAN_DECLARATIONS,
      { file: "tests/unit/a.test.tsx", line: 8, ids: ["0.1"], title: "control 0.1: x" },
    ];

    expect(runDeclarations({ declarations })).toEqual([
      "tests/unit/a.test.tsx:8: declares control 0.1, but control 0.1's Verified by cell does not link tests/unit/a.test.tsx",
    ]);
  });
});

describe("formatListing", () => {
  test("prints the rows in id order, each with its declarations' file:line and title, then its SDK tests", () => {
    const posture = page([
      row("1.10", "Implemented", "x"),
      row("1.2", "Partial", "x"),
      row("0.1", "Not implemented", "-"),
    ]);
    const declarations = [
      { file: "tests/unit/b.test.ts", line: 9, ids: ["1.2", "1.10"], title: "control 1.2, 1.10: both" },
      { file: "tests/unit/a.test.ts", line: 4, ids: ["1.10"], title: "control 1.10: one" },
    ];
    const sdk =
      "https://github.com/libredb/libredb-studio-plugins/blob/@libredb/provider-sdk@0.2.0/sdk/tests/a.test.ts";

    expect(formatListing({ posture, declarations, sdkEvidence: { "1.2": [sdk] } })).toEqual(
      [
        "0.1  Not implemented",
        "1.2  Partial",
        "  tests/unit/b.test.ts:9  control 1.2, 1.10: both",
        `  ${sdk}  (the provider SDK's test)`,
        "1.10  Implemented",
        "  tests/unit/a.test.ts:4  control 1.10: one",
        "  tests/unit/b.test.ts:9  control 1.2, 1.10: both",
        "",
      ].join("\n"),
    );
  });
});

describe("runCheck", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** The fixture's one security test, which declares every row in one title. */
  const ALL = "tests/security/all.test.ts";
  /** A test file the fixture's runner runs and the fixture's page does not link. */
  const EXTRA = "tests/unit/extra.test.ts";
  const sdkEvidence = SDK_EVIDENCE as Record<string, string[]>;

  /**
   * A repository the checker runs in, `files` added to it, each tracked by git: a page whose every row is Implemented
   * and verified by `ALL` (and by the SDK's tests `SDK_EVIDENCE` names for it), `ALL` declaring every row, a runner
   * whose `--list` answers `ALL` and `EXTRA`, a playwright config and a bundled list naming no package.
   */
  function fixture(files: Record<string, string> = {}): string {
    const root = mkdtempSync(path.join(tmpdir(), "security-check-cli-"));
    roots.push(root);
    const rows = PROGRAMME_CONTROL_IDS.map((id) =>
      row(
        id,
        "Implemented",
        [`[\`all\`](../${ALL})`, ...(sdkEvidence[id] ?? []).map((url) => `[\`sdk\`](${url})`)].join(", "),
        "-",
      ),
    );
    const tree: Record<string, string> = {
      ...plantedBundledList([]),
      "docs/SECURITY.md": page(rows),
      "playwright.config.ts": PLAYWRIGHT_CONFIG,
      "tests/run-tests.ts": `if (process.argv.includes("--list")) console.log(${JSON.stringify(`${ALL}\n${EXTRA}`)});\n`,
      [ALL]: `describe("control ${PROGRAMME_CONTROL_IDS.join(", ")}: all", () => {\n  test("t", () => {});\n});\n`,
      ...files,
    };
    for (const [file, text] of Object.entries(tree)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    execFileSync("git", ["add", "--all"], { cwd: root });
    return root;
  }

  /** A file that declares control 0.1 on a describe holding a test. */
  const DECLARES = 'describe("control 0.1: x", () => {\n  test("t", () => {});\n});\n';

  test("a repository in sync passes, read from the files git tracks", () => {
    expect(runCheck(fixture(), [])).toEqual({
      status: 0,
      stdout: "OK: 66 controls, 1 declarations in 1 test files, 1 security tests accounted for\n",
      stderr: "",
    });
  });

  test("a declaration the page does not link fails the run", () => {
    const result = runCheck(fixture({ [EXTRA]: DECLARES }), []);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `ERROR: ${EXTRA}:1: declares control 0.1, but control 0.1's Verified by cell does not link ${EXTRA}\n`,
    );
  });

  test("a refusal of the reader fails the run", () => {
    const result = runCheck(fixture({ [EXTRA]: 'test("control 0.1: x", () => {});\n' }), []);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`ERROR: ${EXTRA}:1: test declares a control: declare it on a describe\n`);
  });

  test("a declaration with substitutions or spelled with escapes is read and refused, whatever the file's text holds", () => {
    const result = runCheck(
      fixture({
        "tests/unit/substituted.test.ts": "describe(`control ${id}: x`, () => {});\n",
        "tests/unit/escaped.test.ts": 'describe("\\u0043ontrol 0.1: x", () => {});\n',
      }),
      [],
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "ERROR: tests/unit/substituted.test.ts:1: a declaration whose title has substitutions cannot be read without running it\n",
    );
    expect(result.stderr).toContain(
      "ERROR: tests/unit/escaped.test.ts:1: malformed declaration 'Control 0.1: x': expected 'control <id>, <id>: <text>' with ids ascending\n",
    );
  });

  test("a declaration that spells Control in upper case with no escape is read and refused", () => {
    const result = runCheck(
      fixture({ [EXTRA]: 'describe("Control 0.1: x", () => {\n  test("t", () => {});\n});\n' }),
      [],
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `ERROR: ${EXTRA}:1: malformed declaration 'Control 0.1: x': expected 'control <id>, <id>: <text>' with ids ascending\n`,
    );
  });

  test(
    "the CLI run on --root of a repository out of sync exits 1 and writes the violation to stderr",
    () => {
      const result = Bun.spawnSync(["node", SCRIPT, "--root", fixture({ [EXTRA]: DECLARES })]);

      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toContain(
        `ERROR: ${EXTRA}:1: declares control 0.1, but control 0.1's Verified by cell does not link ${EXTRA}\n`,
      );
    },
    CLI_TIMEOUT,
  );

  test("a helper, a disabled test and a script of any suffix or case are read, so their declarations are refused", () => {
    const files = [
      "tests/helpers/suite.ts",
      "tests/unit/a.test.ts.bak2",
      "tests/unit/b.test.ts.DISABLED",
      "tests/unit/C.TEST.TS",
    ];
    const result = runCheck(fixture(Object.fromEntries(files.map((file) => [file, DECLARES]))), []);

    expect(result.status).toBe(1);
    for (const file of files) {
      expect(result.stderr).toContain(
        `ERROR: ${file}:1: declares control 0.1 in a file no runner executes (not collected by tests/run-tests.ts)\n`,
      );
    }
  });

  test("a tracked file missing from the working tree is named, not thrown", () => {
    const root = fixture({ [EXTRA]: DECLARES });
    rmSync(path.join(root, EXTRA));

    const result = runCheck(root, []);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `ERROR: ${EXTRA}: tracked by git but missing from the working tree - restore it, or remove it with git rm\n`,
    );
  });

  test("--list prints the listing and still fails the run on a violation", () => {
    const result = runCheck(fixture({ [EXTRA]: 'test("control 0.1: x", () => {});\n' }), ["--list"]);

    expect(result.status).toBe(1);
    expect(result.stdout).toStartWith(`0.1  Implemented\n  ${ALL}:1  control 0.1, `);
    expect(result.stderr).toContain(`ERROR: ${EXTRA}:1: test declares a control: declare it on a describe\n`);
  });
});

describe("control 3.3: security-check CLI", () => {
  // This verifies control 3.3 ("This page is checked against the repository on every build"):
  // every other test above proves the RULES are right against synthetic fixtures, but 3.3 is a
  // claim about docs/SECURITY.md itself, and only running the checker against the actual
  // repository proves that claim.
  test(
    "passes against the real docs/SECURITY.md and the real repository",
    () => {
      const result = Bun.spawnSync(["node", SCRIPT]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toMatch(
        /^OK: 66 controls, \d+ declarations in \d+ test files, \d+ security tests accounted for$/m,
      );
    },
    CLI_TIMEOUT,
  );

  test(
    "--list prints every row with its declarations, then runs the checks with the same exit status",
    () => {
      const result = Bun.spawnSync(["node", SCRIPT, "--list"]);
      const stdout = result.stdout.toString();

      expect(result.exitCode).toBe(0);
      expect(stdout).toMatch(/^3\.3 {2}Implemented\n {2}tests\/unit\/security-check\.test\.ts:\d+ {2}control 3\.3: /m);
      expect(stdout).toMatch(/^OK: 66 controls, /m);
    },
    CLI_TIMEOUT,
  );
});
