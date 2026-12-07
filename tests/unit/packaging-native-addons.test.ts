/**
 * The native files of the provider packages in Studio's packaging: no packaging script names a native file, a native
 * package or a package that declares one, since the bundled step (scripts/bundled-providers.ts) keeps and requires each
 * stated target's declared files and the load probe (scripts/lib/probe-native-addons.mjs) loads them, both reading the
 * packages' own manifests. So a new provider package with a native addon needs no edit of a packaging file.
 *
 * Every word the guard refuses is read from the manifests of the repository's provider packages that declare
 * `runtime.native`: the package's name and directory, each declared native package, and the basename and the directory
 * of every declared `file` and the basename of every library. The callers are asserted as text, since a real payload,
 * AppImage or Windows zip build is out of reach in a unit test; the behaviour of the step and the probe is their own
 * tests', and
 * tests/integration/packaging-native-addons.test.ts packs, keeps, requires and loads the real packages on the running
 * platform.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { providerPackageDirectories } from "../../scripts/workspace-packages.mjs";

const ROOT = join(import.meta.dir, "..", "..");

function readRepoFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

/** A provider package that declares native files: its name, its directory, its dependencies and its declarations. */
interface NativePackage {
  readonly name: string;
  readonly directory: string;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly native: readonly {
    readonly package: string;
    readonly targets: readonly { readonly file: string; readonly libraries?: readonly string[] }[];
  }[];
}

/** Every provider package of the repository whose manifest declares `runtime.native`, in directory order. */
const NATIVE_PACKAGES: readonly NativePackage[] = providerPackageDirectories(ROOT).flatMap((directory) => {
  const manifest = JSON.parse(readRepoFile(`${directory}/libredb-provider.json`)) as {
    readonly runtime?: { readonly native?: NativePackage["native"] };
  };
  if (manifest.runtime?.native === undefined) return [];
  const pkg = JSON.parse(readRepoFile(`${directory}/package.json`)) as {
    readonly name: string;
    readonly dependencies?: Record<string, string>;
  };
  return [{ name: pkg.name, directory, dependencies: pkg.dependencies ?? {}, native: manifest.runtime.native }];
});

/** Every dependency of a package that declares native files, and every native package it declares. */
const DRIVERS: readonly string[] = NATIVE_PACKAGES.flatMap((pkg) =>
  Object.keys(pkg.dependencies).concat(pkg.native.map((entry) => entry.package)),
);

/** The last segment of a POSIX path, and the path before it. */
function split(file: string): { readonly directory: string; readonly base: string } {
  const at = file.lastIndexOf("/");
  return { directory: file.slice(0, at), base: file.slice(at + 1) };
}

/** Every word the guard refuses, read from the manifests; see the module's docblock. */
const NATIVE_WORDS: readonly string[] = [
  ...new Set(
    NATIVE_PACKAGES.flatMap((pkg) => [
      pkg.name,
      pkg.directory,
      ...pkg.native.flatMap((entry) => [
        entry.package,
        ...entry.targets.flatMap((target) => [
          split(target.file).base,
          split(target.file).directory,
          ...(target.libraries ?? []).map((library) => split(library).base),
        ]),
      ]),
    ]),
  ),
].sort();

/** The lines of a file from the first line holding `from` up to the line before the first later one holding `to`. */
interface ScannedPart {
  readonly file: string;
  readonly from?: string;
  readonly to?: string;
}

/** The packaging files and parts the guard scans, each brought to naming no native word by the change that added it. */
const SCANNED: readonly ScannedPart[] = [
  { file: "scripts/build-standalone-payload.sh" },
  { file: "scripts/build-desktop-appimage.sh" },
  { file: ".github/workflows/release-artifacts.yml", from: "\n  windows-package:\n", to: "\n  publish:\n" },
];

/** A scanned part's lines, each with its line number in the whole file. */
function scannedLines(part: ScannedPart): readonly { readonly number: number; readonly text: string }[] {
  const text = readRepoFile(part.file);
  const start = part.from === undefined ? 0 : text.indexOf(part.from);
  const end = part.to === undefined ? text.length : text.indexOf(part.to, start);
  if (start < 0 || end < 0) throw new Error(`${part.file}: the part from ${part.from} to ${part.to} is not found`);
  const first = text.slice(0, start).split("\n").length;
  return text
    .slice(start, end)
    .split("\n")
    .map((line, index) => ({ number: first + index, text: line }));
}

describe("the provider packages' native files in the packaging", () => {
  test("the repository holds a provider package that declares native files, so the guard has words to refuse", () => {
    expect(NATIVE_PACKAGES.length).toBeGreaterThan(0);
    expect(NATIVE_WORDS.length).toBeGreaterThan(0);
  });

  test("no packaging script, image build file, launcher module or release step names a native file, a native package or a package that declares one", () => {
    const hits = SCANNED.flatMap((part) =>
      scannedLines(part).flatMap((line) =>
        NATIVE_WORDS.filter((word) => line.text.includes(word)).map(
          (word) => `${part.file}, line ${line.number}: ${word}`,
        ),
      ),
    );
    expect(hits).toEqual([]);
  });

  test("a package that declares native files pins each dependency exactly, and Studio's own install names none of them", () => {
    const root = JSON.parse(readRepoFile("package.json")) as Record<string, Record<string, string> | undefined>;
    const studio = new Set(
      ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((field) =>
        Object.keys(root[field] ?? {}),
      ),
    );
    const loose = NATIVE_PACKAGES.flatMap((pkg) =>
      Object.entries(pkg.dependencies)
        .filter(([, range]) => !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(range))
        .map(([name, range]) => `${pkg.name}: ${name} ${range}`),
    );
    expect(loose).toEqual([]);
    const shared = DRIVERS.filter((name) => studio.has(name));
    expect(shared).toEqual([]);
  });

  test("neither build names a driver of a package that declares native files as an external: nothing of Studio imports it", () => {
    const externals = [
      /serverExternalPackages:\s*\[([^\]]*)\]/.exec(readRepoFile("next.config.ts"))?.[1],
      /external:\s*\[([\s\S]*?)\n {2}\]/.exec(readRepoFile("tsup.config.ts"))?.[1],
    ];
    expect(externals.every((list) => list !== undefined)).toBe(true);
    const named = DRIVERS.filter((name) => externals.some((list) => list?.includes(`"${name}"`)));
    expect(named).toEqual([]);
  });
});

describe("the payload builder and the AppImage builder", () => {
  const payload = readRepoFile("scripts/build-standalone-payload.sh");
  const build = payload.slice(0, payload.indexOf('if [ "$RUN_SMOKE" = "true" ]'));
  const appimage = readRepoFile("scripts/build-desktop-appimage.sh");

  test("the payload builder and the AppImage builder run the bundled step with their targets and check no file by hand", () => {
    // The payload keeps both libcs on Linux, because npx serves Alpine from the same tarball.
    expect(build).toContain(
      'linux) NATIVE_TARGETS=(--native-target "linux-${ARCH}-glibc" --native-target "linux-${ARCH}-musl") ;;',
    );
    expect(build).toContain('*) NATIVE_TARGETS=(--native-target "${OS}-${ARCH}") ;;');
    expect(build).toContain(
      'bun scripts/bundled-providers.ts --out "$BUN_BUNDLED_PROVIDERS_DIR" "${NATIVE_TARGETS[@]}"',
    );
    // The AppImage replaces the payload's providers directory with one of the glibc target alone: linuxdeploy fails on
    // a musl file's libc.musl dependency, and removing a file from a locked directory would make boot refuse it whole.
    expect(appimage).toContain(
      'bun scripts/bundled-providers.ts --out "$GLIBC_PROVIDERS_DIR" --native-target "linux-${ARCH}-glibc"',
    );
    expect(appimage).toContain('rm -rf "$STAGE_PAYLOAD/providers"');
    expect(appimage).toContain('mv "$GLIBC_PROVIDERS_DIR" "$STAGE_PAYLOAD/providers"');
    // The directory is staged before the bundler, which drives linuxdeploy, walks the AppDir.
    expect(appimage.indexOf('mv "$GLIBC_PROVIDERS_DIR"')).toBeLessThan(appimage.indexOf('bunx "@tauri-apps/cli'));

    // The step requires every stated target's files, so neither script tests, counts or removes a providers file.
    for (const script of [build, appimage]) {
      expect(script).not.toMatch(/_DRIVER_DIR\b/);
      expect(script).not.toMatch(/find "\$(?:BUNDLED_PROVIDERS_DIR|STAGE_PAYLOAD\/providers)"/);
      expect(script).not.toMatch(/-f "\$(?:BUNDLED_PROVIDERS_DIR|STAGE_PAYLOAD\/providers)/);
    }
  });

  test("the release job's Windows zip smoke runs the load probe on the extracted zip with the bundled node.exe", () => {
    const workflow = readRepoFile(".github/workflows/release-artifacts.yml");
    const job = workflow.slice(workflow.indexOf("\n  windows-package:\n"), workflow.indexOf("\n  publish:\n"));
    const smoke = job.slice(job.indexOf("- name: Smoke test the final zip via libredb-studio.exe"));

    expect(smoke).toContain("- name: Smoke test the final zip via libredb-studio.exe");
    expect(smoke).toContain(
      '(cd "$SMOKE_DIR" && ./node/node.exe "$(cygpath -w "$GITHUB_WORKSPACE/scripts/lib/probe-native-addons.mjs")" providers --native-target win32-x64)',
    );
    // The probe runs before the launcher boots the server, so a missing or broken addon fails the step by name.
    expect(smoke.indexOf("probe-native-addons.mjs")).toBeLessThan(smoke.indexOf("exec ./libredb-studio.exe"));
    // Studio's own storage driver is no provider's, so its probe stays.
    expect(smoke).toContain(
      `(cd "$SMOKE_DIR" && ./node/node.exe -e "require('better-sqlite3')(':memory:').close(); console.log('db driver probe ok')")`,
    );
    expect(smoke).not.toMatch(/\.\/node\/node\.exe -e "[^"]*require\('\.\/providers\//);
  });

  test("the release job installs the dependencies the bundled step needs before it builds the AppImage", () => {
    const workflow = readRepoFile(".github/workflows/release-artifacts.yml");
    const job = workflow.slice(
      workflow.indexOf("\n  desktop-appimage:\n"),
      workflow.indexOf("bash scripts/build-desktop-appimage.sh dist-desktop"),
    );

    expect(job).toContain("\n  desktop-appimage:\n");
    expect(job).toContain("uses: ./.github/actions/bun-install");
  });
});
