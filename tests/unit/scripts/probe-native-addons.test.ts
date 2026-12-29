/**
 * The load probe (scripts/lib/probe-native-addons.mjs, `node scripts/lib/probe-native-addons.mjs <providers directory>
 * [--native-target <os>-<cpu>[-<libc>] ...]`): over a bundled providers directory it holds every stated target to the
 * addon and libraries its package's manifest declares, and loads each present addon of the running platform with
 * `process.dlopen` in a child of its own, so a payload or an image proves its addons load without naming one.
 *
 * Each planted directory lives under the system's temporary directory. The loadable addon is a copy of the host's
 * better-sqlite3 prebuild, a Node-API addon that loads under any Node.js, picked by the probe's own reading of the
 * running platform (on Linux, glibc where the process report names a glibc runtime, else musl); the broken one is a text
 * file. The loader's message differs by platform (an ELF, Mach-O or PE error), so only its presence is asserted. The
 * probe runs as `node` on PATH, as the payload, image and Windows callers run it; its standard output is split on CRLF
 * or LF, since Windows ends a child's lines with CRLF. No addon is loaded in this process.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { bundledArguments, nativeTargetName } from "../../../scripts/bundled-providers";
import {
  hostTarget,
  NATIVE_PATH_PATTERNS,
  probeArguments,
  TARGET_VOCABULARY,
  targetName,
} from "../../../scripts/lib/probe-native-addons.mjs";
import { bundledPackages } from "../../../scripts/bundled-set.mjs";

const REPOSITORY_ROOT = fs.realpathSync.native(path.resolve(import.meta.dir, "..", "..", ".."));
const PROBE = path.join(REPOSITORY_ROOT, "scripts", "lib", "probe-native-addons.mjs");
const PREFIX = "probe-native-addons";
const USAGE =
  "Usage: node scripts/lib/probe-native-addons.mjs <providers directory> [--native-target <os>-<cpu>[-<libc>] ...]";

const scratch = fs.realpathSync.native(scratchDirectory("libredb-probe-native-addons-test-"));
let counter = 0;

/** Most tests of this file run the probe, a `node` child that may run for 30 s, so the file's bound is above that. */
setDefaultTimeout(60_000);

afterAll(() => removeScratch(scratch));

/** The running platform's target, as the probe reads it, split into a manifest's members. */
const HOST = (() => {
  const [os, cpu, libc] = hostTarget().split("-") as [string, string, string | undefined];
  return libc === undefined ? { os, cpu } : { os, cpu, libc };
})();

/** The host's better-sqlite3 prebuild, named `<platform>-<arch>.node`, or `linuxmusl-<arch>.node` on a musl Linux. */
const LOADABLE = path.join(
  REPOSITORY_ROOT,
  "node_modules",
  "better-sqlite3",
  "prebuilds",
  `${HOST.libc === "musl" ? "linuxmusl" : HOST.os}-${HOST.cpu}.node`,
);

/** A declared native target as a planted manifest states it. */
interface PlantedTarget {
  readonly os: string;
  readonly cpu: string;
  readonly libc?: string;
  readonly file: string;
  readonly libraries?: readonly string[];
}

/** A planted package of a providers directory: its name, its declared targets and the bytes of each file it holds. */
interface PlantedPackage {
  readonly name: string;
  readonly targets?: readonly PlantedTarget[];
  readonly files: Readonly<Record<string, string | Buffer>>;
}

/** A new providers directory holding `packages`, each at `<name>/1.0.0/` beside a lock file the probe does not read. */
function providers(packages: readonly PlantedPackage[]): string {
  counter += 1;
  const directory = path.join(scratch, `providers-${counter}`);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "providers.lock.json"), "{}\n");
  for (const pkg of packages) {
    const at = path.join(directory, ...pkg.name.split("/"), "1.0.0");
    fs.mkdirSync(at, { recursive: true });
    const runtime =
      pkg.targets === undefined
        ? { entry: "dist/index.mjs" }
        : {
            entry: "dist/index.mjs",
            native: [{ package: "planted-native", version: "1.0.0", targets: pkg.targets, nodeApi: 8 }],
          };
    fs.writeFileSync(
      path.join(at, MANIFEST_FILE_NAME),
      `${JSON.stringify({ engines: [{ id: "planted" }], runtime })}\n`,
    );
    for (const [file, bytes] of Object.entries(pkg.files)) {
      fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
      fs.writeFileSync(path.join(at, file), bytes);
    }
  }
  return directory;
}

/** The probe's exit code and its standard output and error lines, run by `node` on PATH over `argv`. */
function probe(argv: readonly string[]): { status: number | null; output: string[]; errors: string[] } {
  const run = spawnSync("node", [PROBE, ...argv], { encoding: "utf8", timeout: 30_000 });
  if (run.error !== undefined) throw run.error;
  const lines = (text: string): string[] => text.split(/\r?\n/).filter((line) => line !== "");
  return { status: run.status, output: lines(run.stdout), errors: lines(run.stderr) };
}

/** A target that is never the running platform's: no CI runner or developer machine is an AIX on ppc64. */
const FOREIGN = { os: "aix", cpu: "ppc64" } as const;

describe("the load probe", () => {
  test("loads every declared addon of the running platform that is present", () => {
    const addon = fs.readFileSync(LOADABLE);
    const directory = providers([
      {
        name: "@planted/provider-loaded",
        targets: [{ ...HOST, file: "dist/native/addon.node", libraries: ["dist/native/libplanted.so"] }],
        files: { "dist/native/addon.node": addon, "dist/native/libplanted.so": "a library the addon does not load\n" },
      },
      {
        name: "planted-plain",
        targets: [{ ...HOST, file: "native/plain.node" }],
        files: { "native/plain.node": addon },
      },
    ]);
    for (const argv of [[directory], [directory, "--native-target", hostTarget()]]) {
      expect([argv, probe(argv)]).toEqual([
        argv,
        {
          status: 0,
          output: [
            "loaded @planted/provider-loaded 1.0.0 dist/native/addon.node",
            "present @planted/provider-loaded 1.0.0 dist/native/libplanted.so",
            "loaded planted-plain 1.0.0 native/plain.node",
          ],
          errors: [],
        },
      ]);
    }
  });

  test("names the file and the loader's message when one does not load", () => {
    const directory = providers([
      {
        name: "@planted/provider-broken",
        targets: [{ ...HOST, file: "dist/native/addon.node" }],
        files: { "dist/native/addon.node": "not an addon\n" },
      },
      {
        name: "@planted/provider-loaded",
        targets: [{ ...HOST, file: "dist/native/addon.node" }],
        files: { "dist/native/addon.node": fs.readFileSync(LOADABLE) },
      },
    ]);
    const run = probe([directory]);
    expect([run.status, run.output]).toEqual([1, ["loaded @planted/provider-loaded 1.0.0 dist/native/addon.node"]]);
    const head = `${PREFIX}: @planted/provider-broken 1.0.0: dist/native/addon.node does not load on ${hostTarget()}: `;
    expect(run.errors.length).toBe(1);
    const [error] = run.errors as [string];
    expect(error.startsWith(head)).toBe(true);
    expect(error.slice(head.length).trim()).not.toBe("");
  });

  test("a stated target must hold its file and libraries", () => {
    const directory = providers([
      {
        name: "@planted/provider-missing",
        targets: [
          { ...FOREIGN, file: "dist/native/aix.node", libraries: ["dist/native/libaix.so", "dist/native/libextra.so"] },
          { os: "sunos", cpu: "x64", file: "dist/native/sunos.node" },
          { os: "openbsd", cpu: "x64", file: "dist/native/openbsd.node" },
        ],
        files: { "dist/native/libaix.so": "library\n" },
      },
    ]);
    const missing = (file: string, target: string): string =>
      `${PREFIX}: @planted/provider-missing 1.0.0: ${file}, which its manifest declares for the stated target ${target}, is not in the directory`;
    expect(probe([directory, "--native-target", "aix-ppc64", "--native-target", "sunos-x64"])).toEqual({
      status: 1,
      output: ["present @planted/provider-missing 1.0.0 dist/native/libaix.so"],
      errors: [
        missing("dist/native/aix.node", "aix-ppc64"),
        missing("dist/native/libextra.so", "aix-ppc64"),
        missing("dist/native/sunos.node", "sunos-x64"),
      ],
    });
    // Unstated, the same missing files are no failure: a directory keeps only the targets its channel ships.
    expect(probe([directory])).toEqual({
      status: 0,
      output: ["present @planted/provider-missing 1.0.0 dist/native/libaix.so"],
      errors: [],
    });
  });

  test("an addon of another platform is reported present and not loaded", () => {
    const directory = providers([
      {
        name: "@planted/provider-foreign",
        targets: [{ ...FOREIGN, file: "dist/native/aix.node", libraries: ["dist/native/libaix.so"] }],
        files: { "dist/native/aix.node": "would not load here\n", "dist/native/libaix.so": "library\n" },
      },
    ]);
    expect(probe([directory, "--native-target", "aix-ppc64"])).toEqual({
      status: 0,
      output: [
        "present @planted/provider-foreign 1.0.0 dist/native/aix.node",
        "present @planted/provider-foreign 1.0.0 dist/native/libaix.so",
      ],
      errors: [],
    });
  });

  test("a directory with no manifest that declares a native file answers 0", () => {
    const empty = providers([]);
    const plain = providers([{ name: "@planted/provider-plain", files: { "dist/index.mjs": "export default {};\n" } }]);
    for (const argv of [[empty], [plain], [plain, "--native-target", hostTarget(), "--native-target", "aix-ppc64"]]) {
      expect([argv, probe(argv)]).toEqual([argv, { status: 0, output: [], errors: [] }]);
    }
  });

  test("a package whose manifest the probe cannot read is named", () => {
    const directory = providers([{ name: "@planted/provider-unread", files: {} }]);
    const at = path.join(directory, "@planted", "provider-unread", "1.0.0");
    const cases: [string | null, string][] = [
      [null, `its ${MANIFEST_FILE_NAME} is missing`],
      ["{", `its ${MANIFEST_FILE_NAME} is not JSON`],
      [
        JSON.stringify({ runtime: { native: [{ targets: [{ os: "linux", cpu: "x64", file: "../outside.node" }] }] } }),
        "its manifest's runtime.native is not a list of packages whose targets each state a string os and cpu, a package-relative file and, where they state libraries, a list of package-relative libraries",
      ],
      [
        JSON.stringify({
          runtime: { native: [{ targets: [{ os: "linux", cpu: "x64", file: "a.node", libraries: "b" }] }] },
        }),
        "its manifest's runtime.native is not a list of packages whose targets each state a string os and cpu, a package-relative file and, where they state libraries, a list of package-relative libraries",
      ],
    ];
    for (const [text, why] of cases) {
      fs.rmSync(path.join(at, MANIFEST_FILE_NAME), { force: true });
      if (text !== null) fs.writeFileSync(path.join(at, MANIFEST_FILE_NAME), text);
      expect([text, probe([directory])]).toEqual([
        text,
        { status: 1, output: [], errors: [`${PREFIX}: @planted/provider-unread 1.0.0: ${why}`] },
      ]);
    }
    const notADirectory = path.join(scratch, "not-a-directory");
    expect(probe([notADirectory])).toEqual({
      status: 1,
      output: [],
      errors: [`${PREFIX}: ${notADirectory}: the providers directory does not exist or is not a directory`],
    });
  });

  test("the usage", () => {
    const directory = providers([]);
    for (const argv of [
      [],
      ["--native-target", "linux-x64"],
      [directory, "extra"],
      [directory, "--native-target"],
      [directory, "--native-target", "linux-x64-gnu"],
      [directory, "--native-target", "plan9-x64"],
      [directory, "--native-target", "linux-sparc"],
      [directory, "--native-target", "linux-x64-glibc-extra"],
      [directory, "--native-target", "linux-x64", "--native-target", "linux-x64"],
      [directory, "--no-native-files"],
    ]) {
      expect([argv, probeArguments(argv)]).toEqual([argv, undefined]);
      expect([argv, probe(argv)]).toEqual([argv, { status: 2, output: [], errors: [USAGE] }]);
    }
    expect(probeArguments([directory, "--native-target", "win32-x64", "--native-target", "linux-arm64-musl"])).toEqual({
      directory,
      targets: ["win32-x64", "linux-arm64-musl"],
    });
  });

  test("a target's name is the bundled step's, for every target the repository's manifests declare", () => {
    // The vocabulary of each part and the form of a file and a library are the manifest schema's, as the bundled step
    // reads them; the probe holds its own copy, since an image's runner stage mounts the probe alone.
    const definitions = (
      JSON.parse(MANIFEST_SCHEMA_TEXT) as {
        $defs: Record<
          string,
          { enum: string[]; properties: Record<string, { pattern: string; items: { pattern: string } }> }
        >;
      }
    ).$defs;
    expect(TARGET_VOCABULARY).toEqual({
      os: definitions.targetOs?.enum,
      cpu: definitions.targetCpu?.enum,
      libc: definitions.targetLibc?.enum,
    });
    expect(NATIVE_PATH_PATTERNS).toEqual({
      file: definitions.nativeTarget?.properties.file?.pattern,
      library: definitions.nativeTarget?.properties.libraries?.items.pattern,
    });

    const declared = bundledPackages(REPOSITORY_ROOT).flatMap(({ manifestFile }) => {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as {
        runtime?: { native?: { targets: PlantedTarget[] }[] };
      };
      return (manifest.runtime?.native ?? []).flatMap((nativePackage) => nativePackage.targets);
    });
    expect(declared.length).toBeGreaterThan(0);
    const out = path.join(scratch, "out");
    for (const target of declared) {
      const name = targetName(target);
      expect([target, name]).toEqual([target, nativeTargetName(target)]);
      expect([name, probeArguments([scratch, "--native-target", name])]).toEqual([
        name,
        { directory: scratch, targets: [name] },
      ]);
      expect([name, bundledArguments(["--out", out, "--native-target", name])?.nativeFiles]).toEqual([
        name,
        { targets: [name] },
      ]);
    }
    // The running platform's target is a name in the same vocabulary.
    expect(probeArguments([scratch, "--native-target", hostTarget()])).toEqual({
      directory: scratch,
      targets: [hostTarget()],
    });
  });
});
