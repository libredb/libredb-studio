import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertNoViolations,
  CHILD_IMPORT_META,
  childViolations,
  hostViolations,
  inputPackage,
  repoPath,
  WEBVIEW_FORBIDDEN_PACKAGES,
  WEBVIEW_SDK_ENTRIES,
  WEBVIEW_SINGLE_COPY,
  webviewOutputViolations,
  webviewViolations,
} from "../../../scripts/bundle-checks.mjs";
import { bundledPackages } from "../../../../scripts/bundled-set.mjs";
import { SDK_BROWSER_ENTRIES } from "../../../../tests/helpers/sdk-browser-entries";

const wd = "/repo/vscode-extension";

interface Import {
  path: string;
  kind: string;
  external?: boolean;
  original?: string;
}

/**
 * A metafile as esbuild writes it, cut to the fields the checks read: each external import is listed under the
 * input that makes it (here the first) and under the output that carries it.
 */
function metafile(inputs: string[], externals: string[] = []) {
  const imports: Import[] = externals.map((path) => ({ path, kind: "require-call", external: true }));
  return {
    inputs: Object.fromEntries(inputs.map((path, at) => [path, { bytes: 1, imports: at === 0 ? imports : [] }])),
    outputs: { "dist/x.js": { imports } },
  };
}

/** A host metafile with one input and no external import. */
function hostInput(input: string) {
  return {
    inputs: { [input]: { bytes: 1, imports: [] } },
    outputs: { "dist/extension.js": { bytes: 1, inputs: {}, imports: [] } },
  };
}

/** One input that leaves one import external, and the output that carries it, as esbuild writes both. */
function oneExternal(importer: string, path: string, kind: string) {
  return {
    inputs: { [importer]: { bytes: 1, imports: [{ path, kind, external: true }] } },
    outputs: { "dist/backend.js": { bytes: 1, inputs: {}, imports: [{ path, kind, external: true }] } },
  };
}

describe("repoPath and inputPackage", () => {
  it("names an input by its path from the repository root", () => {
    assert.equal(repoPath("../src/lib/types.ts", wd), "src/lib/types.ts");
    assert.equal(repoPath("src/host/extension.ts", wd), "vscode-extension/src/host/extension.ts");
    assert.equal(repoPath("../node_modules/pg/lib/index.js", wd), "node_modules/pg/lib/index.js");
  });

  it("names the innermost package an input belongs to, a scope kept whole", () => {
    assert.equal(inputPackage("../node_modules/@scope/pkg/dist/a.js"), "@scope/pkg");
    assert.equal(inputPackage("../node_modules/a/node_modules/b/x.js"), "b");
    assert.equal(inputPackage("../src/lib/types.ts"), null);
  });
});

describe("hostViolations", () => {
  const offending = [
    "../src/lib/db/providers/embedded/libredb.ts",
    "../src/lib/db/factory.ts",
    "../src/lib/db/engine-catalog/catalog.generated.ts",
    "../src/lib/db/engine-catalog/connection-flags.generated.ts",
    "../node_modules/pg/lib/index.js",
    "../src/components/ResultsGrid.tsx",
    "../src/lib/sql/run-target.ts",
    "../src/lib/editor/x.ts",
    "../src/lib/query-generators.ts",
    "../src/lib/db-ui-config.ts",
  ];
  for (const input of offending) {
    it(`refuses ${input}`, () => {
      const violations = hostViolations(metafile(["src/host/extension.ts", input], ["vscode"]), wd);
      assert.equal(violations.length, 1, violations.join("\n"));
      assert.ok(violations[0].startsWith(`${repoPath(input, wd)}: `), violations[0]);
    });
  }

  for (const external of ["pg", "../src/lib/db/factory"]) {
    it(`refuses an external import of ${external}`, () => {
      const violations = hostViolations(metafile(["src/host/extension.ts"], ["vscode", external]), wd);
      assert.deepEqual(violations, [`${external}: an external import other than vscode or a Node builtin`]);
    });
  }

  it("leaves vscode and Node builtins external, with or without the node: prefix", () => {
    const clean = metafile(["src/host/extension.ts"], ["vscode", "node:child_process", "path"]);
    assert.deepEqual(hostViolations(clean, wd), []);
  });

  it("refuses any input under src/lib/db/engine-catalog, naming the rule", () => {
    assert.deepEqual(hostViolations(hostInput("../src/lib/db/engine-catalog/catalog.generated.ts"), wd), [
      "src/lib/db/engine-catalog/catalog.generated.ts: the host never bundles the engine catalog",
    ]);
  });

  it("keeps a host of its own sources, LibreDB types, vscode-jsonrpc and an external vscode", () => {
    const clean = metafile(
      [
        "src/host/extension.ts",
        "../src/lib/types.ts",
        "../src/lib/db/type-id-sentences.ts",
        "../src/lib/one-line-quote.ts",
        "../node_modules/vscode-jsonrpc/lib/node/main.js",
      ],
      ["vscode"],
    );
    assert.deepEqual(hostViolations(clean, wd), []);
  });

  // The host splits a connection's secrets through P7's leaf; the modules that seal them on the server stay out.
  const serverOnly: [string, string][] = [
    [
      "src/lib/storage/encryption.ts",
      "the host never bundles the server's storage encryption; it splits secrets through src/lib/storage/secret-fields.ts",
    ],
    [
      "src/lib/storage/connection-secrets.ts",
      "the host never bundles connection-secrets; it splits secrets through src/lib/storage/secret-fields.ts",
    ],
    ["src/lib/config/auth-env.ts", "the host never bundles the server's auth environment"],
  ];
  for (const [path, rule] of serverOnly) {
    it(`refuses ${path}, which the child may bundle`, () => {
      assert.deepEqual(hostViolations(hostInput(`../${path}`), wd), [`${path}: ${rule}`]);
      const child = {
        ...hostInput(`../${path}`),
        outputs: { "dist/backend.js": { bytes: 1, inputs: {}, imports: [] } },
      };
      assert.deepEqual(childViolations(child, wd), []);
    });
  }

  // Part 3 criterion 23: what the child bundles for the editors stays out of the host, each by its own rule.
  const childOnly: [string, string][] = [
    ["src/lib/sql/run-target.ts", "the host never bundles src/lib/sql"],
    ["src/lib/editor/tab-language.ts", "the host never bundles src/lib/editor"],
    ["src/lib/query-generators.ts", "the host never bundles the query generators"],
  ];
  for (const [path, rule] of childOnly) {
    it(`refuses ${path} with its rule's sentence`, () => {
      assert.deepEqual(hostViolations(hostInput(`../${path}`), wd), [`${path}: ${rule}`]);
    });
  }

  it("refuses workspace package code in the host", () => {
    assert.deepEqual(hostViolations(hostInput("../packages/planted/src/index.ts"), wd), [
      "packages/planted/src/index.ts: the host never bundles workspace package code",
    ]);
    // The SDK's object paths entry included: src/lib/db/object-path.ts, which the host's tree reads, states no order
    // and re-exports none, so every reader of the order imports the SDK's and the host carries none of it.
    assert.deepEqual(hostViolations(hostInput("../node_modules/@libredb/provider-sdk/dist/objects/index.js"), wd), [
      "node_modules/@libredb/provider-sdk/dist/objects/index.js: the host's only package is vscode-jsonrpc",
    ]);
  });

  it("keeps the secret-field leaf and the id generator", () => {
    assert.deepEqual(hostViolations(hostInput("../src/lib/storage/secret-fields.ts"), wd), []);
    assert.deepEqual(hostViolations(hostInput("../src/lib/ids.ts"), wd), []);
  });
});

describe("childViolations", () => {
  const cases: [string, string[], string[], string][] = [
    ["an external vscode", [], ["vscode"], "vscode"],
    ["next", ["../node_modules/next/dist/server/web/exports.js"], [], "node_modules/next/"],
    ["React", ["../node_modules/react/index.js"], [], "node_modules/react/index.js"],
    ["Monaco", ["../node_modules/monaco-editor/esm/x.js"], [], "node_modules/monaco-editor/esm/x.js"],
    ["the governance start", ["../src/lib/governance/start.ts"], [], "src/lib/governance/start.ts"],
    ["the query-events sink", ["../src/lib/query-events/sink.ts"], [], "src/lib/query-events/sink.ts"],
    ["a component", ["../src/components/x.tsx"], [], "src/components/x.tsx"],
    [
      "a native addon input",
      ["../node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.node"],
      [],
      "node_modules/ssh2/",
    ],
    ["an external not on CHILD_EXTERNALS", [], ["better-sqlite3"], "better-sqlite3"],
    ["the Oracle driver left external, which its provider package bundles", [], ["oracledb"], "oracledb"],
  ];
  for (const [label, inputs, externals, prefix] of cases) {
    it(`refuses ${label}`, () => {
      const violations = childViolations(metafile(["src/backend/main.ts", ...inputs], externals), wd);
      assert.equal(violations.length, 1, violations.join("\n"));
      assert.ok(violations[0].startsWith(prefix), violations[0]);
    });
  }

  it("gives the CJS child an import.meta.url and filename of its own file, and fails the build on any other empty import.meta", () => {
    assert.deepEqual(CHILD_IMPORT_META.inject, ["scripts/child-import-meta.mjs"]);
    assert.deepEqual(CHILD_IMPORT_META.define, {
      "import.meta.url": "libredbImportMetaUrl",
      "import.meta.filename": "__filename",
    });
    assert.deepEqual(CHILD_IMPORT_META.logOverride, { "empty-import-meta": "error" });
  });

  it("keeps a child of the factory, a driver, Node built-ins and the listed externals", () => {
    const clean = metafile(
      ["src/backend/main.ts", "../src/lib/db/factory.ts", "../node_modules/pg/lib/index.js"],
      ["node:fs", "fs", "../build/Release/sshcrypto.node"],
    );
    assert.deepEqual(childViolations(clean, wd), []);
  });

  // Part 3 "Backend additions" 3: the child takes in the editor language, the generators and the run target, whose
  // Monaco imports are type-only, so Monaco itself never reaches it.
  it("keeps a child of the editor language, the generators and the run target", () => {
    const clean = metafile([
      "src/backend/main.ts",
      "../src/lib/editor/tab-language.ts",
      "../src/lib/query-generators.ts",
      "../src/lib/sql/run-target.ts",
    ]);
    assert.deepEqual(childViolations(clean, wd), []);
  });

  it("refuses Monaco's editor API as one violation naming monaco-editor", () => {
    const monaco = "../node_modules/monaco-editor/esm/vs/editor/editor.api.js";
    assert.deepEqual(childViolations(metafile(["src/backend/main.ts", monaco]), wd), [
      "node_modules/monaco-editor/esm/vs/editor/editor.api.js: the child never bundles Monaco",
    ]);
  });

  it("reports vscode, or an external not on CHILD_EXTERNALS, once however many inputs import it", () => {
    const twice = metafile(["src/backend/main.ts", "src/backend/start.ts"], ["vscode", "left-pad"]);
    twice.inputs["src/backend/start.ts"].imports = twice.inputs["src/backend/main.ts"].imports;
    assert.deepEqual(childViolations(twice, wd), [
      "vscode: the child never imports vscode",
      "left-pad: an external import that is not on CHILD_EXTERNALS",
    ]);
  });

  // A driver reaches no bundle since the engines moved into provider packages, which the child does not bundle, so an
  // optional package a driver requires inside its own try has no requirer the child could accept.
  it("an optional require left external is refused like any external the child does not list", () => {
    assert.deepEqual(
      childViolations(oneExternal("../node_modules/mongodb/lib/deps.js", "snappy", "require-call"), wd),
      ["snappy: an external import that is not on CHILD_EXTERNALS"],
    );
  });

  it("ignores what an input lists as external but no output leaves external: an elided type import, esbuild's runtime", () => {
    const elided = {
      inputs: {
        "../src/lib/db/providers/document/mongodb/agent-read.ts": {
          bytes: 1,
          imports: [
            { path: "mongodb", kind: "import-statement", external: true },
            { path: "<runtime>", kind: "import-statement", external: true },
            { path: "snappy", kind: "import-statement", external: true },
          ],
        },
      },
      outputs: { "dist/backend.js": { bytes: 1, inputs: {}, imports: [] } },
    };
    assert.deepEqual(childViolations(elided, wd), []);
  });
});

describe("assertNoViolations", () => {
  it("throws one line per violation under the bundle's label", () => {
    assert.throws(() => assertNoViolations("child", ["a: b"]), { message: "child bundle crosses its boundary:\na: b" });
  });

  it("returns nothing on an empty list", () => {
    assert.equal(assertNoViolations("child", []), undefined);
  });
});

describe("webviewViolations", () => {
  const singles = [
    "../node_modules/react/index.js",
    "../node_modules/react-dom/client.js",
    "../node_modules/get-nonce/dist/es5/index.js",
  ];

  const SDK_DIST = "../node_modules/@libredb/provider-sdk/dist";

  /** An import as esbuild records it: the resolved path and, for a package entry, the specifier as written. */
  const sdkImport = (entry: string, file: string): Import => ({
    path: `${SDK_DIST}/${file}`,
    kind: "import-statement",
    original: `@libredb/provider-sdk/${entry}`,
  });
  const chunkImport = (file: string): Import => ({ path: `${SDK_DIST}/${file}`, kind: "import-statement" });

  /** A clean webview metafile, with `extra` inputs (and the imports `extraImports` names) added. */
  function webview(
    extra: string[] = [],
    options: { drop?: string[]; externals?: string[]; imports?: Record<string, Import[]> } = {},
  ) {
    const imports: Record<string, Import[]> = {
      "../src/lib/sql/spans.ts": [sdkImport("sql", "sql/index.js")],
      "../src/lib/sql/words.ts": [sdkImport("sql", "sql/index.js")],
      "../src/components/results-grid/ResultsGridView.tsx": [sdkImport("rows", "rows/index.js")],
      [`${SDK_DIST}/sql/index.js`]: [chunkImport("chunk-SQL.js")],
      ...options.imports,
    };
    const inputs = [
      "src/webview/main.tsx",
      "../src/components/results-grid/ResultsGridView.tsx",
      "../src/lib/sql/result-order.ts",
      "../src/lib/sql/spans.ts",
      "../src/lib/sql/words.ts",
      `${SDK_DIST}/sql/index.js`,
      `${SDK_DIST}/chunk-SQL.js`,
      `${SDK_DIST}/rows/index.js`,
      ...singles,
      ...extra,
    ].filter((input) => !options.drop?.includes(input));
    const externals = (options.externals ?? []).map((path) => ({ path, kind: "import-statement", external: true }));
    return {
      inputs: Object.fromEntries(inputs.map((input) => [input, { bytes: 1, imports: imports[input] ?? [] }])),
      outputs: { "dist/webview/results.js": { imports: externals } },
    };
  }

  it("keeps a webview of its sources, the grid view, Studio's SQL readers, the SDK's SQL and row helper entries and one React, React DOM and get-nonce", () => {
    assert.deepEqual(webviewViolations(webview(), wd), []);
  });

  it("names the SDK entries the webview may import, each one Studio's browser code may import", () => {
    assert.deepEqual(WEBVIEW_SDK_ENTRIES, [
      "@libredb/provider-sdk/rows",
      "@libredb/provider-sdk/sql",
      "@libredb/provider-sdk/vector",
    ]);
    assert.deepEqual(
      WEBVIEW_SDK_ENTRIES.filter((entry) => !SDK_BROWSER_ENTRIES.includes(entry)),
      [],
    );
  });

  it("refuses an SDK entry the webview may not import, by its importer and specifier", () => {
    const manifest = `${SDK_DIST}/manifest/index.js`;
    const bare = { path: `${SDK_DIST}/index.js`, kind: "import-statement", original: "@libredb/provider-sdk" };
    const metafile = webview(["../src/lib/planted.ts", manifest, `${SDK_DIST}/index.js`], {
      imports: { "../src/lib/planted.ts": [sdkImport("manifest", "manifest/index.js"), bare] },
    });
    assert.deepEqual(webviewViolations(metafile, wd), [
      "src/lib/planted.ts: imports @libredb/provider-sdk/manifest, an SDK entry the webview may not import",
      "src/lib/planted.ts: imports @libredb/provider-sdk, an SDK entry the webview may not import",
      "node_modules/@libredb/provider-sdk/dist/manifest/index.js: an SDK module no entry the webview may import reaches",
      "node_modules/@libredb/provider-sdk/dist/index.js: an SDK module no entry the webview may import reaches",
    ]);
  });

  it("refuses an SDK chunk reached only from an entry the webview may not import", () => {
    const manifest = `${SDK_DIST}/manifest/index.js`;
    const metafile = webview([manifest, `${SDK_DIST}/chunk-MANIFEST.js`], {
      imports: { [manifest]: [chunkImport("chunk-MANIFEST.js"), chunkImport("chunk-SQL.js")] },
    });
    assert.deepEqual(webviewViolations(metafile, wd), [
      "node_modules/@libredb/provider-sdk/dist/manifest/index.js: an SDK module no entry the webview may import reaches",
      "node_modules/@libredb/provider-sdk/dist/chunk-MANIFEST.js: an SDK module no entry the webview may import reaches",
    ]);
  });

  it("names the packages it refuses and the ones it needs exactly once", () => {
    assert.deepEqual(WEBVIEW_FORBIDDEN_PACKAGES, [
      "next",
      "monaco-editor",
      "@monaco-editor/react",
      "@monaco-editor/loader",
      "sonner",
      "pg",
    ]);
    assert.deepEqual(WEBVIEW_SINGLE_COPY, ["react", "react-dom", "get-nonce"]);
  });

  // A provider package's code, and with it its driver, is refused by the workspace package rule, so the list names a
  // driver only where Studio's own code imports it: pg, the storage layer's driver.
  it("the webview's forbidden packages name no driver a provider package depends on, but one Studio depends on itself", () => {
    const repository = join(__dirname, "..", "..", "..", "..");
    const readJson = (path: string) => JSON.parse(readFileSync(join(repository, path), "utf8"));
    const studio = new Set(Object.keys(readJson("package.json").dependencies ?? {}));
    const bundled = bundledPackages(repository);
    const drivers = new Set(
      bundled.flatMap(({ directory }) =>
        Object.keys(JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).dependencies ?? {}),
      ),
    );
    assert.ok(bundled.length > 0, "the bundled set holds no package");
    assert.deepEqual(
      WEBVIEW_FORBIDDEN_PACKAGES.filter((name) => drivers.has(name) && !studio.has(name)),
      [],
    );
  });

  it("refuses an external import", () => {
    assert.deepEqual(webviewViolations(webview([], { externals: ["vscode"] }), wd), [
      "vscode: the webview leaves nothing external",
    ]);
  });

  for (const input of [
    "../node_modules/next/dist/x.js",
    "../node_modules/monaco-editor/esm/x.js",
    "../node_modules/sonner/dist/index.mjs",
    "../node_modules/pg/lib/index.js",
  ]) {
    it(`refuses ${input}`, () => {
      assert.deepEqual(webviewViolations(webview([input]), wd), [
        `${repoPath(input, wd)}: the webview never bundles ${inputPackage(input)}`,
      ]);
    });
  }

  it("refuses any input under src/lib/db/engine-catalog", () => {
    const inputs = [
      "../src/lib/db/engine-catalog/catalog.generated.ts",
      "../src/lib/db/engine-catalog/sql-text.generated.ts",
    ];
    assert.deepEqual(webviewViolations(webview(inputs), wd), [
      "src/lib/db/engine-catalog/catalog.generated.ts: the webview never bundles the engine catalog",
      "src/lib/db/engine-catalog/sql-text.generated.ts: the webview never bundles the engine catalog",
    ]);
  });

  it("refuses any input under src/lib/db/providers, a grammar row's included", () => {
    const inputs = [
      "../src/lib/db/providers/embedded/libredb-editor-syntax.ts",
      "../src/lib/db/providers/embedded/libredb.ts",
    ];
    assert.deepEqual(webviewViolations(webview(inputs), wd), [
      "src/lib/db/providers/embedded/libredb-editor-syntax.ts: the webview never bundles a provider",
      "src/lib/db/providers/embedded/libredb.ts: the webview never bundles a provider",
    ]);
  });

  it("refuses workspace package code", () => {
    assert.deepEqual(webviewViolations(webview(["../packages/planted/src/x.ts"]), wd), [
      "packages/planted/src/x.ts: the webview never bundles workspace package code",
    ]);
  });

  it("refuses host and backend code", () => {
    for (const input of ["src/host/results/html.ts", "src/backend/main.ts"]) {
      assert.deepEqual(webviewViolations(webview([input]), wd), [
        `vscode-extension/${input}: the webview never bundles host or backend code`,
      ]);
    }
  });

  it("refuses a second React directory", () => {
    assert.deepEqual(webviewViolations(webview(["../node_modules/@radix-ui/x/node_modules/react/index.js"]), wd), [
      "react: react is bundled from 2 directories",
    ]);
  });

  it("refuses a webview without get-nonce", () => {
    assert.deepEqual(webviewViolations(webview([], { drop: ["../node_modules/get-nonce/dist/es5/index.js"] }), wd), [
      "get-nonce: get-nonce is bundled from 0 directories",
    ]);
  });
});

describe("webviewOutputViolations", () => {
  const meta = (...outputs: string[]) => ({
    inputs: {},
    outputs: Object.fromEntries(outputs.map((output) => [output, { imports: [] }])),
  });
  const one = meta("dist/webview/results.js");

  it("keeps one IIFE script with no eval and no new Function, minified or not", () => {
    assert.deepEqual(webviewOutputViolations(one, "(()=>{var a=1;})();\n"), []);
    assert.deepEqual(webviewOutputViolations(one, '"use strict";(()=>{var a=1;})();\n'), []);
    assert.deepEqual(
      webviewOutputViolations(
        meta("dist/webview/results.js", "dist/webview/results.js.map"),
        '"use strict";\n(() => {\n})();\n',
      ),
      [],
    );
  });

  it("refuses a webview with other than one script output", () => {
    assert.deepEqual(webviewOutputViolations(meta("dist/webview/results.js", "dist/webview/chunk.js"), "(()=>{})();"), [
      "dist/webview: the webview is one script, results.js, and esbuild wrote 2",
    ]);
  });

  it("refuses a script that is not an IIFE, or that evaluates text", () => {
    assert.deepEqual(webviewOutputViolations(one, "export const a=1;"), [
      "dist/webview/results.js: the webview script is not an IIFE",
    ]);
    assert.deepEqual(webviewOutputViolations(one, "(()=>{eval(x);new Function(y)})();"), [
      "dist/webview/results.js: the webview script calls eval(",
      "dist/webview/results.js: the webview script calls new Function",
    ]);
  });
});
