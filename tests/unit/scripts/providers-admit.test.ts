/**
 * The provider installer's child admission (scripts/providers-admit.ts): the server's own boot admission over a bundled
 * and an operator providers directory, its outcome written to a result file that names each refusal by directory, name,
 * version, code and rule, and an exit code that says whether the operator directory is admitted. Each case writes its
 * directories under a scratch root with the lock command, every package the session fixture's
 * (tests/helpers/package-session-fixture.ts) under its own name and engine id, since the loader's registry keeps every
 * package this process admits; this file runs in its own process (tests/run-tests.ts).
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import type { BootAdmission } from "@/lib/provider-host/boot";
import * as providersLock from "@/lib/provider-host/providers-lock";
import type { EditableEngine } from "../../helpers/package-catalog";
import { type SessionPackage, sessionPackageFiles } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import {
  ADMISSION_RESULT_SCHEMA,
  type AdmissionResult,
  admissionResult,
  admitArguments,
  main,
  USAGE,
} from "../../../scripts/providers-admit";
import { main as lockMain } from "../../../scripts/providers-lock";

const scratch = fs.realpathSync.native(scratchDirectory("libredb-providers-admit-test-"));
let counter = 0;

afterAll(() => {
  removeScratch(scratch);
});

/** A planted package: the session fixture's, with `extra` files where given. */
type Planted = SessionPackage & { readonly extra?: Record<string, string> };

/** A providers directory holding `packages` at 1.0.0, locked by the lock command. */
function directory(label: string, packages: readonly Planted[]): string {
  counter += 1;
  const providers = path.join(scratch, `${label}-${counter}`);
  fs.mkdirSync(providers);
  for (const pkg of packages) {
    const files = {
      "package.json": `${JSON.stringify({ name: pkg.name, version: "1.0.0", type: "module" })}\n`,
      ...sessionPackageFiles(pkg),
      ...pkg.extra,
    };
    for (const [file, text] of Object.entries(files)) {
      const into = path.join(providers, ...pkg.name.split("/"), "1.0.0", ...file.split("/"));
      fs.mkdirSync(path.dirname(into), { recursive: true });
      fs.writeFileSync(into, text);
    }
  }
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(lockMain(["--dir", providers])).toBe(0);
  } finally {
    log.mockRestore();
  }
  return providers;
}

/** A path for a new result file under the scratch root. */
function resultPath(): string {
  counter += 1;
  return path.join(scratch, `result-${counter}.json`);
}

/** Runs `main` with the admission's log and the console set aside; answers its exit code and its standard error. */
async function run(argv: readonly string[]): Promise<{ code: number; errors: string[] }> {
  const errors: string[] = [];
  const spies = [
    spyOn(console, "error").mockImplementation((line: unknown) => {
      errors.push(String(line));
    }),
    spyOn(console, "log").mockImplementation(() => {}),
    spyOn(console, "info").mockImplementation(() => {}),
    spyOn(console, "warn").mockImplementation(() => {}),
    spyOn(console, "debug").mockImplementation(() => {}),
  ];
  try {
    return { code: await main(argv), errors };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

/** The result file at `file`, parsed. */
function readResult(file: string): AdmissionResult {
  return JSON.parse(fs.readFileSync(file, "utf8")) as AdmissionResult;
}

/** A declaration file: admission refuses a package holding one as PROVIDER_MODULE_FORMAT. */
const TYPED = { "dist/types.d.ts": "export {};\n" };

describe("the child admission", () => {
  test("two directories boot admits are admitted: exit 0 and a result naming no refusal", async () => {
    const bundled = directory("bundled", [{ name: "@libredb/provider-shipped", engine: "acmeshipped" }]);
    const operator = directory("operator", [{ name: "@libredb/provider-fetched", engine: "acmefetched" }]);
    const result = resultPath();
    expect(await run(["--bundled", bundled, "--operator", operator, "--result", result])).toEqual({
      code: 0,
      errors: [],
    });
    expect(readResult(result)).toEqual({ schema: ADMISSION_RESULT_SCHEMA, admitted: true, lock: null, refusals: [] });
  });

  test("a refused operator package refuses the directory, exit 3, and every refusal is named by directory, name, version, code and rule", async () => {
    const bundled = directory("bundled", [
      { name: "@libredb/provider-kept", engine: "acmekept" },
      { name: "@libredb/provider-shipped-typed", engine: "acmeshippedtyped", extra: TYPED },
    ]);
    const operator = directory("operator", [
      { name: "@libredb/provider-taker", engine: "acmekept" },
      { name: "@libredb/provider-typed", engine: "acmetyped", extra: TYPED },
      { name: "@libredb/provider-clean", engine: "acmeclean" },
    ]);
    const result = resultPath();
    expect((await run([`--result=${result}`, `--operator=${operator}`, `--bundled=${bundled}`])).code).toBe(3);
    expect(readResult(result)).toEqual({
      schema: ADMISSION_RESULT_SCHEMA,
      admitted: false,
      lock: null,
      refusals: [
        {
          directory: "bundled",
          name: "@libredb/provider-shipped-typed",
          version: "1.0.0",
          code: "PROVIDER_MODULE_FORMAT",
          rule: "typescript-module",
        },
        {
          directory: "operator",
          name: "@libredb/provider-taker",
          version: "1.0.0",
          code: "PROVIDER_ID_COLLISION",
          rule: "bundled-package",
        },
        {
          directory: "operator",
          name: "@libredb/provider-typed",
          version: "1.0.0",
          code: "PROVIDER_MODULE_FORMAT",
          rule: "typescript-module",
        },
      ],
    });
  });

  test("an operator package that claims a name of a bundled one is the one refused, exit 3, and the bundled one is not listed", async () => {
    const aliased = (engine: EditableEngine) => {
      engine.editor.fenceAliases = ["acmeclashalias"];
    };
    const bundled = directory("bundled", [{ name: "@libredb/provider-holds", engine: "acmeholds", edit: aliased }]);
    const operator = directory("operator", [
      { name: "@libredb/provider-claims", engine: "acmeclaims", edit: aliased },
      { name: "@libredb/provider-beside", engine: "acmebeside" },
    ]);
    const result = resultPath();
    expect((await run(["--bundled", bundled, "--operator", operator, "--result", result])).code).toBe(3);
    expect(readResult(result)).toEqual({
      schema: ADMISSION_RESULT_SCHEMA,
      admitted: false,
      lock: null,
      refusals: [
        {
          directory: "operator",
          name: "@libredb/provider-claims",
          version: "1.0.0",
          code: "PROVIDER_CATALOG_CONFLICT",
          rule: "fence-alias",
        },
      ],
    });
  });

  test("a refused bundled package alone is listed and admits the operator directory, exit 0", async () => {
    const bundled = directory("bundled", [
      { name: "@libredb/provider-bundled-typed", engine: "acmebundledtyped", extra: TYPED },
    ]);
    const operator = directory("operator", [{ name: "@libredb/provider-own", engine: "acmeown" }]);
    const result = resultPath();
    expect((await run(["--bundled", bundled, "--operator", operator, "--result", result])).code).toBe(0);
    expect(readResult(result)).toEqual({
      schema: ADMISSION_RESULT_SCHEMA,
      admitted: true,
      lock: null,
      refusals: [
        {
          directory: "bundled",
          name: "@libredb/provider-bundled-typed",
          version: "1.0.0",
          code: "PROVIDER_MODULE_FORMAT",
          rule: "typescript-module",
        },
      ],
    });
  });

  test("a lock refused as a whole is named by its directory, code and rule, exit 3", async () => {
    const bundled = directory("bundled", []);
    const operator = directory("operator", []);
    fs.rmSync(path.join(operator, LOCK_FILE_NAME));
    const result = resultPath();
    expect((await run(["--bundled", bundled, "--operator", operator, "--result", result])).code).toBe(3);
    expect(readResult(result)).toEqual({
      schema: ADMISSION_RESULT_SCHEMA,
      admitted: false,
      lock: { directory: "operator", code: "PROVIDER_LOCK_INVALID", rule: "lock-missing" },
      refusals: [],
    });
    // The bundled lock is read first, and the operator's is not read after it is refused.
    fs.rmSync(path.join(bundled, LOCK_FILE_NAME));
    const second = resultPath();
    expect((await run(["--bundled", bundled, "--operator", operator, "--result", second])).code).toBe(3);
    expect(readResult(second).lock).toEqual({
      directory: "bundled",
      code: "PROVIDER_LOCK_INVALID",
      rule: "lock-missing",
    });
  });

  test("any command line but the three absolute paths, each once, prints the usage and writes nothing, exit 2", async () => {
    const bundled = directory("bundled", []);
    const operator = directory("operator", []);
    const result = resultPath();
    const lines: readonly (readonly string[])[] = [
      [],
      ["--bundled", bundled, "--operator", operator],
      ["--bundled", bundled, "--operator", operator, "--result"],
      ["--bundled", bundled, "--operator", operator, "--result", "relative/result.json"],
      ["--bundled", bundled, "--bundled", bundled, "--operator", operator, "--result", result],
      ["--bundled", bundled, "--operator", operator, "--result", result, "--grants", result],
      ["--bundled", bundled, "--operator", operator, "--result", result, "extra"],
    ];
    for (const argv of lines) {
      expect(admitArguments(argv)).toBeNull();
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so the runs go one at a time.
      expect([argv, await run(argv)]).toEqual([argv, { code: 2, errors: [USAGE] }]);
    }
    expect(fs.existsSync(result)).toBe(false);
    expect(admitArguments(["--operator", operator, "--result", result, "--bundled", bundled])).toEqual({
      bundled,
      operator,
      result,
    });
  });

  test("a result file that exists is raised before any package is read, and a failure leaves no result", async () => {
    const bundled = directory("bundled", []);
    const operator = directory("operator", []);
    const existing = resultPath();
    fs.writeFileSync(existing, "kept\n");
    const before = spyOn(providersLock, "readBundledProvidersLock");
    try {
      await expect(run(["--bundled", bundled, "--operator", operator, "--result", existing])).rejects.toThrow("EEXIST");
      expect(before).not.toHaveBeenCalled();
    } finally {
      before.mockRestore();
    }
    expect(fs.readFileSync(existing, "utf8")).toBe("kept\n");
    // A failure during admission is raised on, and the result file created before it is removed.
    const thrown = new Error("planted by the test");
    const read = spyOn(providersLock, "readBundledProvidersLock").mockImplementation(() => {
      throw thrown;
    });
    const result = resultPath();
    try {
      await expect(run(["--bundled", bundled, "--operator", operator, "--result", result])).rejects.toBe(thrown);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
    expect(fs.existsSync(result)).toBe(false);
  });
});

describe("the result of an admission", () => {
  test("names each refused package of both directories, and admits only where no lock and no operator package was refused", () => {
    const state = (directory: "bundled" | "operator", name: string, refusal: { code: string; rule: string } | null) =>
      ({ directory, name, version: "1.0.0", refusal }) as never;
    const admission = (packages: readonly unknown[]): BootAdmission =>
      ({ read: true, admitted: [], refused: [], register: null, packages }) as never;
    expect(admissionResult(admission([]))).toEqual({
      schema: ADMISSION_RESULT_SCHEMA,
      admitted: true,
      lock: null,
      refusals: [],
    });
    expect(
      admissionResult(
        admission([
          state("bundled", "a", { code: "C1", rule: "r1" }),
          state("operator", "b", null),
          state("operator", "c", { code: "C2", rule: "r2" }),
        ]),
      ),
    ).toEqual({
      schema: ADMISSION_RESULT_SCHEMA,
      admitted: false,
      lock: null,
      refusals: [
        { directory: "bundled", name: "a", version: "1.0.0", code: "C1", rule: "r1" },
        { directory: "operator", name: "c", version: "1.0.0", code: "C2", rule: "r2" },
      ],
    });
  });
});
