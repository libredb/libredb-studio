/**
 * The native files of the provider packages in Studio's packaging: no packaging script names a native file, a native
 * package or a package that declares one, since the bundled step (scripts/bundled-providers.ts) keeps and requires each
 * stated target's declared files and the load probe (scripts/lib/probe-native-addons.mjs) loads them, both reading the
 * packages' own manifests. So a new provider package with a native addon needs no edit of a packaging file.
 *
 * Every word the guard refuses is read from the manifests of the repository's provider packages that declare
 * `runtime.native`: the package's name and directory, each declared native package, and the basename and the directory
 * of every declared `file`, the basename of every library, and each `runtime.env` name the manifest declares as a path
 * (the server resolves such a value against the launch directory, so the launcher names none). The callers are asserted as text, since a real payload,
 * AppImage or Windows zip build is out of reach in a unit test; the behaviour of the step and the probe is their own
 * tests', and
 * tests/integration/packaging-native-addons.test.ts packs, keeps, requires and loads the real packages on the running
 * platform.
 *
 * The release builds the payload on darwin, the arm64 runners and Windows only at a tag, so the dispatch-only
 * payload-rehearsal.yml runs the release's own build and smoke steps there without a tag and publishes nothing; its
 * tests below hold it to the release's steps.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { bundledList, bundledPackages } from "../../scripts/bundled-set.mjs";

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
  readonly pathVariables: readonly string[];
}

/**
 * Every bundled provider package whose manifest declares `runtime.native`, in the list's order, read from the bundled
 * install (`bundledPackages`, scripts/bundled-set.mjs); its directory is relative to the repository. A published package
 * declares its native packages as `optionalDependencies`, which are read with its `dependencies`.
 */
const NATIVE_PACKAGES: readonly NativePackage[] = bundledPackages(ROOT).flatMap(({ directory: absolute }) => {
  const directory = relative(ROOT, absolute).split(sep).join("/");
  const manifest = JSON.parse(readRepoFile(`${directory}/libredb-provider.json`)) as {
    readonly runtime?: {
      readonly native?: NativePackage["native"];
      readonly env?: readonly { readonly name: string; readonly path?: true }[];
    };
  };
  if (manifest.runtime?.native === undefined) return [];
  const pkg = JSON.parse(readRepoFile(`${directory}/package.json`)) as {
    readonly name: string;
    readonly dependencies?: Record<string, string>;
    readonly optionalDependencies?: Record<string, string>;
  };
  const pathVariables = (manifest.runtime.env ?? []).filter((entry) => entry.path === true).map((entry) => entry.name);
  return [
    {
      name: pkg.name,
      directory,
      dependencies: { ...pkg.dependencies, ...pkg.optionalDependencies },
      native: manifest.runtime.native,
      pathVariables,
    },
  ];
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
      ...pkg.pathVariables,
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
  ...readdirSync(join(ROOT, "scripts", "lib"))
    .filter((entry) => entry.endsWith(".sh"))
    .sort()
    .map((entry) => ({ file: `scripts/lib/${entry}` })),
  { file: "scripts/generate-elkjs-notice.mjs" },
  { file: ".github/workflows/release-artifacts.yml", from: "\n  windows-package:\n", to: "\n  publish:\n" },
  { file: ".github/workflows/payload-rehearsal.yml" },
  { file: "Dockerfile" },
  { file: "Dockerfile.alpine" },
  { file: "Dockerfile.alpine-slim" },
  { file: "bin/studio.js" },
  { file: "bin/lib/launcher-utils.mjs" },
  ...readdirSync(join(ROOT, "vscode-extension", "scripts"))
    .filter((entry) => entry.endsWith(".mjs"))
    .sort()
    .map((entry) => ({ file: `vscode-extension/scripts/${entry}` })),
  ...readdirSync(join(ROOT, "packaging", "winget"))
    .filter((entry) => entry.endsWith(".tmpl"))
    .sort()
    .map((entry) => ({ file: `packaging/winget/${entry}` })),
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

/**
 * A Dockerfile's instruction lines, comments dropped and backslash continuations joined, as the daemon reads them; each
 * `FROM <base> AS <name>` opens a stage.
 */
function dockerStages(
  dockerfile: string,
): { readonly base: string; readonly name: string; readonly lines: string[] }[] {
  const stages: { base: string; name: string; lines: string[] }[] = [];
  const instructions = dockerfile
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n")
    .replace(/\\\r?\n\s*/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of instructions) {
    const from = /^FROM\s+(\S+)\s+AS\s+(\S+)$/i.exec(line);
    if (from) stages.push({ base: from[1] as string, name: from[2] as string, lines: [] });
    else stages.at(-1)?.lines.push(line);
  }
  return stages;
}

/** A Dockerfile's stage by name, or a thrown error naming it. */
function stageOf(dockerfile: string, file: string, name: string): { readonly base: string; readonly lines: string[] } {
  const stage = dockerStages(dockerfile).find((candidate) => candidate.name === name);
  if (stage === undefined) throw new Error(`${file} has no stage ${name}`);
  return stage;
}

describe("the images", () => {
  /** Every Dockerfile at the repository root, each an image the build matrix publishes. */
  const IMAGES = readdirSync(ROOT)
    .filter((entry) => entry === "Dockerfile" || entry.startsWith("Dockerfile."))
    .sort();
  /** The build matrix's variant table, read out of the prepare job's shell (packaging-image-variants.test.ts). */
  const MATRIX = JSON.parse(
    /VARIANTS='(\[[^']*\])'/.exec(readRepoFile(".github/workflows/docker-build-push.yml"))?.[1] ?? "[]",
  ) as { readonly variant: string; readonly dockerfile: string }[];
  /**
   * The variants the bundled list states (scripts/bundled-set.mjs), each a distribution's packing policy
   * (scripts/bundled-providers.ts).
   */
  const LISTED = bundledList(ROOT);
  if (!LISTED.ok) throw new Error(LISTED.refusal);
  const LISTED_VARIANTS = [...LISTED.variants.keys()];
  const PROBE = "scripts/lib/probe-native-addons.mjs";

  test.each(IMAGES)(
    "%s writes its providers directory with the bundled step for its libc, checks no file by hand, and probes it under its runner's Node",
    (file) => {
      const dockerfile = readRepoFile(file);
      const runner = stageOf(dockerfile, file, "runner");
      // The runner's libc is the one the image loads with: an Alpine base runs on musl, any other on glibc.
      const libc = /alpine/.test(runner.base) ? "musl" : "glibc";
      // A variant the bundled list states for this image's matrix entry is the image's packing policy, stated by name.
      const variant = MATRIX.find((entry) => entry.dockerfile === file)?.variant;
      expect(variant).toBeDefined();
      const policy = LISTED_VARIANTS.includes(variant as string) ? ` --variant ${variant}` : "";

      const bundled = stageOf(dockerfile, file, "bundled-providers");
      const step = bundled.lines.filter((line) => line.includes("scripts/bundled-providers.ts"));
      expect(step).toHaveLength(1);
      const commands = (step[0] as string).split(";").map((command) => command.replace(/^RUN\s+/, "").trim());
      expect(commands).toContain(
        `bun scripts/bundled-providers.ts --out /usr/src/bundled-providers --native-target "linux-\${ARCH}-${libc}"${policy}`,
      );
      // The step requires every stated target's declared files, so no command tests, finds or counts one.
      expect(commands.filter((command) => command.includes("/usr/src/bundled-providers"))).toEqual([
        "mkdir /usr/src/bundled-providers",
        `bun scripts/bundled-providers.ts --out /usr/src/bundled-providers --native-target "linux-\${ARCH}-${libc}"${policy}`,
      ]);
      const lines = dockerStages(dockerfile).flatMap((stage) => stage.lines);
      expect(lines.filter((line) => line.includes("--without-native"))).toEqual([]);

      // The probe is bind mounted from the builder, which holds the build context, so the image gains no file; it runs
      // after the providers directory is in place, under the runner's own Node, and states no target, since the
      // bundled step one stage earlier required them.
      expect(existsSync(join(ROOT, PROBE))).toBe(true);
      const builder = stageOf(dockerfile, file, "builder");
      expect(builder.lines).toContain("WORKDIR /usr/src/app");
      expect(builder.lines).toContain("COPY . .");
      const probe = `RUN --mount=type=bind,from=builder,source=/usr/src/app/${PROBE},target=/tmp/probe-native-addons.mjs node /tmp/probe-native-addons.mjs /app/providers`;
      expect(runner.lines.filter((line) => line.includes("probe-native-addons"))).toEqual([probe]);
      const copied = runner.lines.findIndex((line) =>
        / --from=bundled-providers \/usr\/src\/bundled-providers \.\/providers$/.test(line),
      );
      expect(copied).toBeGreaterThanOrEqual(0);
      expect(runner.lines.indexOf(probe)).toBeGreaterThan(copied);
      // Nothing else of the runner reaches into a package of the directory.
      expect(runner.lines.filter((line) => line.includes("/app/providers/"))).toEqual([]);
    },
  );
});

interface WorkflowStep {
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, unknown>>;
}

interface WorkflowJob {
  readonly "runs-on"?: string;
  readonly strategy?: unknown;
  readonly defaults?: unknown;
  readonly permissions?: unknown;
  readonly steps: readonly WorkflowStep[];
}

interface Workflow {
  readonly on: Readonly<Record<string, unknown>>;
  readonly permissions?: unknown;
  readonly jobs: Readonly<Record<string, WorkflowJob>>;
}

function readWorkflow(file: string): Workflow {
  return parseYaml(readRepoFile(`.github/workflows/${file}`)) as Workflow;
}

/** A job of a workflow, or a thrown error naming it, so a renamed job fails here by name. */
function jobOf(workflow: Workflow, file: string, id: string): WorkflowJob {
  const job = workflow.jobs[id];
  if (job === undefined) throw new Error(`${file} has no job ${id}`);
  return job;
}

/** The one line of a run script holding `text`, trimmed. */
function lineHolding(run: string | undefined, text: string): string {
  const lines = (run ?? "").split("\n").filter((line) => line.includes(text));
  if (lines.length !== 1) throw new Error(`expected one line holding ${text}, found ${lines.length}`);
  return (lines[0] as string).trim();
}

describe("the payload rehearsal", () => {
  const FILE = "payload-rehearsal.yml";
  const release = readWorkflow("release-artifacts.yml");
  const releaseBuild = jobOf(release, "release-artifacts.yml", "build");
  const releaseWindows = jobOf(release, "release-artifacts.yml", "windows-package");

  test("runs only when dispatched, reads the repository and publishes nothing", () => {
    const rehearsal = readWorkflow(FILE);
    expect(Object.keys(rehearsal.on)).toEqual(["workflow_dispatch"]);
    expect(rehearsal.permissions).toEqual({ contents: "read" });
    expect(Object.keys(rehearsal.jobs).sort()).toEqual(["build", "windows"]);
    for (const job of Object.values(rehearsal.jobs)) {
      expect(job.permissions).toBeUndefined();
      for (const step of job.steps) {
        expect(step.uses ?? "").not.toMatch(/upload-artifact|release|login|docker/);
        expect(step.run ?? "").not.toMatch(/\bgh\s|\bnpm publish\b|\bdocker\b|--clobber/);
      }
    }
    expect(readRepoFile(`.github/workflows/${FILE}`)).not.toContain("secrets.");
  });

  test("builds and smokes the payload on the release's four build targets with the release's own steps", () => {
    const build = jobOf(readWorkflow(FILE), FILE, "build");
    expect(build.strategy).toEqual(releaseBuild.strategy);
    expect(build["runs-on"]).toBe(releaseBuild["runs-on"] as string);
    // The release's steps, without the upload: the rehearsal keeps nothing.
    expect(build.steps).toEqual(
      releaseBuild.steps.filter((step) => !(step.uses ?? "").startsWith("actions/upload-artifact@")),
    );
    expect(build.steps.map((step) => step.run)).toContain("bash scripts/build-standalone-payload.sh dist --smoke");
  });

  test("the Windows leg builds the payload zip and runs the release's load probe on it with the bundled node.exe", () => {
    const windows = jobOf(readWorkflow(FILE), FILE, "windows");
    expect(windows["runs-on"]).toBe(releaseWindows["runs-on"] as string);
    expect(windows.defaults).toEqual(releaseWindows.defaults);
    // The release's steps up to the payload build; the launcher's Go steps and the re-pack load no native file.
    const shared = [
      "Checkout code",
      "Setup Node.js",
      "Setup Bun",
      "Install dependencies",
      "Build the standalone payload zip",
    ];
    expect(windows.steps.slice(0, shared.length)).toEqual(
      shared.map((name) => releaseWindows.steps.find((step) => step.name === name) as WorkflowStep),
    );
    expect(windows.steps.length).toBe(shared.length + 1);

    const releaseSmoke = releaseWindows.steps.find(
      (step) => step.name === "Smoke test the final zip via libredb-studio.exe",
    )?.run;
    const smoke = windows.steps[shared.length]?.run ?? "";
    // The zip is the one the build wrote, named from package.json as the build script names it.
    expect(smoke).toContain(`VERSION=$(node -p "require('./package.json').version")`);
    expect(smoke).toContain('-xf "dist/libredb-studio-standalone-${VERSION}-win32-x64.zip" -C "$SMOKE_DIR"');
    // The release's bundled runtime, which the probe loads each addon with, as the release's smoke does.
    expect(smoke).toContain('bash packaging/windows/fetch-node.sh "$SMOKE_DIR"');
    const storageProbe = lineHolding(releaseSmoke, "db driver probe ok");
    const nativeProbe = lineHolding(releaseSmoke, "probe-native-addons.mjs");
    expect(smoke).toContain(storageProbe);
    expect(smoke).toContain(nativeProbe);
    expect(smoke.indexOf("fetch-node.sh")).toBeLessThan(smoke.indexOf(nativeProbe));
  });
});
