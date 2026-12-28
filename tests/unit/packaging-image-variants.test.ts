/**
 * Unit tests for the published image variants (issue #840).
 *
 * The product ships three images out of one repository: `Dockerfile` (Debian
 * trixie-slim, the default tag), `Dockerfile.alpine` (musl, same engine set)
 * and `Dockerfile.alpine-slim` (musl, engines traded for size). They are three
 * files rather than one `ARG VARIANT` because Dependabot's docker ecosystem
 * cannot follow an ARG-interpolated `FROM` tag, and a variant that exists for
 * its CVE posture must keep receiving base bumps.
 *
 * Three files also means every invariant this project relies on now has three
 * places to hold. The population is read off the repo root rather than listed
 * here, so a fourth variant inherits every assertion below on the day it lands,
 * and the one list that does name them (the CI build matrix) is checked against
 * that same population.
 *
 * The Monaco assertion is a regression test with a measured cause. The first
 * `-alpine-slim` build deleted `*.worker*.js` from the staged `public/monaco`
 * tree, on the theory that a SQL editor never consults the TypeScript language
 * service. `editor.main.js` bundles the json, css, html and typescript
 * contributions; each one's mode chunk declares its worker stub as a hard AMD
 * dependency (`vs/jsonMode-<hash>` requires `./json.worker-<hash>`), and the
 * loader resolves that graph when the editor loads, not when a buffer of that
 * language is opened. One missing chunk therefore rejected `loader.init()` and
 * no editor mounted at all: the image booted, served /login, seeded the sample
 * database, and had no query editor. It is asserted as text because a real
 * image build is not viable in a unit test; the runtime proof is the Channel
 * E2E job, which runs `e2e/embedded-samples.spec.ts` (it waits on
 * `.monaco-editor`) against every variant this workflow pushes.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { bundledList, bundledPackages } from "../../scripts/bundled-set.mjs";
import { importedModuleNames, withSyntaxParser } from "../../scripts/typescript-syntax.mjs";
import { isSourcePath, moduleSpecifiers, resolveSpecifier } from "./lib/db/provider-imports/scan";

const ROOT = join(import.meta.dir, "..", "..");

function readRepoFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

/** Every Dockerfile at the repo root, which is every image this project publishes. */
const VARIANTS = readdirSync(ROOT)
  .filter((entry) => entry === "Dockerfile" || entry.startsWith("Dockerfile."))
  .sort();

/**
 * Instruction lines: comments dropped first, then backslash continuations joined,
 * exactly as the daemon reads the file. Both steps matter here - a comment may
 * legitimately say "the Monaco workers are not pruned", and the prune that broke
 * the editor was one instruction spread over eight physical lines.
 */
function instructions(dockerfile: string): string[] {
  return dockerfile
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n")
    .replace(/\\\r?\n\s*/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * The shell commands inside those instructions. One `RUN` is a single
 * instruction once its continuations are joined, and these files put a dozen
 * commands in one, so an instruction-level check would read "this RUN mentions
 * the Monaco tree and also contains an rm" and flag a file that does neither
 * thing to the other. Split on the separators that end a command, never on the
 * pipe: `find <tree> | xargs rm` is one command and is exactly the shape of the
 * defect this file guards.
 */
function commands(dockerfile: string): string[] {
  return instructions(dockerfile)
    .flatMap((line) => line.split(/;|&&/))
    .map((command) => command.trim())
    .filter(Boolean);
}

/** The names next.config.ts lists in serverExternalPackages, which Next.js leaves to Node's require at run time. */
function serverExternalPackages(): string[] {
  const listed = /serverExternalPackages:\s*\[([^\]]*)\]/.exec(readRepoFile("next.config.ts"))?.[1];
  if (listed === undefined) throw new Error("next.config.ts has no serverExternalPackages array");
  return [...listed.matchAll(/"([^"]+)"/g)].map((match) => match[1] as string);
}

/** The packages this repository builds itself: the root's `file:` dependencies, by name. */
function localPackageNames(): string[] {
  const manifest = JSON.parse(readRepoFile("package.json")) as Record<string, Record<string, string> | undefined>;
  return ["dependencies", "devDependencies", "optionalDependencies"]
    .flatMap((field) => Object.entries(manifest[field] ?? {}))
    .filter(([, specifier]) => specifier.startsWith("file:"))
    .map(([name]) => name);
}

/** The package a bare specifier names: `@scope/name` or `name`, without a subpath. */
function packageOf(specifier: string): string {
  const segments = specifier.split("/");
  return (specifier.startsWith("@") ? segments.slice(0, 2) : segments.slice(0, 1)).join("/");
}

/**
 * Every package the server's boot reaches: the bare specifiers of `src/instrumentation.ts` and of every `src` file it
 * reaches through `@/` and relative imports, static or dynamic, read from each file's syntax tree as the scanner of
 * `tests/unit/lib/db/provider-imports/scan.ts` reads them, one import distance at a time.
 */
function packagesReachedFromInstrumentation(): Promise<Set<string>> {
  const listed = new Set(
    readdirSync(join(ROOT, "src"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && isSourcePath(entry.name))
      .map((entry) =>
        posix.join(
          "src",
          posix.relative(join(ROOT, "src").split("\\").join("/"), entry.parentPath.split("\\").join("/")),
          entry.name,
        ),
      ),
  );
  const packages = new Set<string>();
  const seen = new Set<string>();
  return withSyntaxParser(async (parser) => {
    for (let level = ["src/instrumentation.ts"]; level.length > 0;) {
      const unseen = [...new Set(level)].filter((file) => !seen.has(file));
      for (const file of unseen) seen.add(file);
      // Which files come next depends on what this distance imports, so each distance waits for the one before it.
      // oxlint-disable-next-line no-await-in-loop -- the next distance is read from this distance's trees
      const trees = await Promise.all(unseen.map((file) => parser.parse(file, readRepoFile(file))));
      level = [];
      for (const [at, file] of unseen.entries()) {
        for (const specifier of importedModuleNames(trees[at] as (typeof trees)[number])) {
          const resolution = resolveSpecifier(file, specifier, listed);
          if (resolution.kind === "package") packages.add(packageOf(specifier));
          else if (resolution.kind === "file") level.push(resolution.path);
        }
      }
    }
    return packages;
  });
}

/** The bundled step's RUN instruction, capturing its `--out` directory. */
const BUNDLED_STEP = /^RUN .*\bbun scripts\/bundled-providers\.ts --out (\S+)/;

/** A Dockerfile's stages in order: each `FROM <base> AS <name>` and its instruction lines after it. */
function dockerStages(dockerfile: string): { base: string; name: string; lines: string[] }[] {
  const stages: { base: string; name: string; lines: string[] }[] = [];
  for (const line of instructions(dockerfile)) {
    const from = /^FROM\s+(?:--platform=\S+\s+)?(\S+)\s+AS\s+(\S+)$/i.exec(line);
    if (from) stages.push({ base: from[1] as string, name: from[2] as string, lines: [] });
    else stages.at(-1)?.lines.push(line);
  }
  return stages;
}

/** The last WORKDIR among instruction lines, the directory a relative destination resolves against. */
function workdirOf(lines: string[]): string {
  const workdir = lines
    .filter((line) => /^WORKDIR\s/.test(line))
    .map((line) => line.replace(/^WORKDIR\s+/, ""))
    .at(-1);
  if (workdir === undefined) throw new Error("the stage sets no WORKDIR");
  return workdir;
}

/**
 * The paths a Dockerfile's stages before the runner delete, with a `for root in ...` loop's `$root/<x>` expanded to
 * each tree the loop names.
 */
function deletedBeforeRunner(dockerfile: string): string[] {
  const before = dockerfile.split(/^FROM .* AS runner$/m)[0] ?? "";
  const roots = /for root in ([^;]+);/.exec(instructions(before).join("\n"))?.[1]?.trim().split(/\s+/) ?? [];
  return commands(before)
    .map((command) => command.replace(/^(?:RUN|do)\s+/, ""))
    .filter((command) => /^rm\s/.test(command))
    .flatMap((command) =>
      command
        .split(/\s+/)
        .slice(1)
        .filter((token) => !token.startsWith("-")),
    )
    .map((token) => token.replace(/^"|"$/g, ""))
    .flatMap((token) =>
      token.startsWith("$root/") ? roots.map((root) => `${root}/${token.slice("$root/".length)}`) : [token],
    );
}

/**
 * Whether a Dockerfile's runner holds `node_modules/<name>`: either the runner COPYs the package there itself, or it
 * copies the standalone tree, into which Next.js traces each external package, and no earlier stage deletes the traced
 * copy or a directory above it.
 */
function runnerCarries(dockerfile: string, name: string): boolean {
  const runner = instructions(dockerfile.split(/^FROM .* AS runner$/m)[1] ?? "");
  const destination = `./node_modules/${name}`;
  if (runner.some((line) => line.startsWith("COPY ") && line.split(/\s+/).at(-1) === destination)) return true;
  if (!runner.some((line) => /^COPY .*\/usr\/src\/app\/\.next\/standalone \.\/$/.test(line))) return false;
  const traced = `.next/standalone/node_modules/${name}`;
  return !deletedBeforeRunner(dockerfile).some((path) => traced === path || traced.startsWith(`${path}/`));
}

/**
 * The drivers the bundled provider packages declare: the `dependencies` and `optionalDependencies` of each bundled
 * package's installed copy (`bundledPackages`, scripts/bundled-set.mjs). A published package's build carries its pure
 * JavaScript drivers, and its native drivers are optional dependencies the bundled step installs beside it under
 * `providers/`, so no image has a reason to copy one into `node_modules` by hand.
 */
function bundledPackageDrivers(): string[] {
  return bundledPackages(ROOT).flatMap(({ directory }) => {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    return [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})];
  });
}

/** The local packages in serverExternalPackages that the server's boot reaches. */
async function bootExternals(): Promise<string[]> {
  const reached = await packagesReachedFromInstrumentation();
  const local = new Set(localPackageNames());
  return serverExternalPackages().filter((name) => local.has(name) && reached.has(name));
}

interface DockerWorkflow {
  on: unknown;
  jobs: Record<
    string,
    {
      if?: string;
      strategy?: { matrix?: unknown };
      steps?: { id?: string; run?: string }[];
    }
  >;
}

const dockerWorkflow = parseYaml(
  readFileSync(join(ROOT, ".github/workflows/docker-build-push.yml"), "utf8"),
) as DockerWorkflow;

/**
 * The variant table the build matrix is generated from.
 *
 * It lives in the `prepare` job's shell rather than in `strategy.matrix`,
 * because a workflow_dispatch may ask for one variant and GitHub cannot filter
 * a literal matrix by an input. Read back out of that script here, so the guard
 * that this list matches the repo root survives the indirection.
 */
function matrixVariants(): { variant: string; dockerfile: string; suffix: string }[] {
  const step = (dockerWorkflow.jobs["prepare"]?.steps ?? []).find((entry) => entry.id === "variants");
  const table = /VARIANTS='(\[[^']*\])'/.exec(step?.run ?? "")?.[1];
  if (!table) throw new Error("prepare has no `variants` step declaring a VARIANTS='[...]' table");
  return JSON.parse(table) as { variant: string; dockerfile: string; suffix: string }[];
}

const STUB_USAGE = "Usage: stub lock usage";
/** The bundled providers directory every variant's ENV names, which the image wrapper requires (docker/libredb-studio.mjs). */
const IMAGE_BUNDLED = "/app/providers";
const wrapperScratches: string[] = [];

afterAll(() => {
  for (const directory of wrapperScratches) rmSync(directory, { recursive: true, force: true });
});

/** A temporary directory for the image wrapper and its stub lock module, removed after the file. */
function wrapperScratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "image-wrapper-"));
  wrapperScratches.push(directory);
  return directory;
}

describe("published image variants", () => {
  test("the repo root holds exactly the three variants that are published", () => {
    // Pinned so a new Dockerfile is a conscious edit: it has to be added to the
    // CI matrix, the tag tables in DOCKERHUB.md and docs/DISTRIBUTION.md, and
    // the payload deny-list, none of which this file can do for it.
    expect(VARIANTS).toEqual(["Dockerfile", "Dockerfile.alpine", "Dockerfile.alpine-slim"]);
  });

  test.each(VARIANTS)("%s stages Monaco before its direct next build", (variant) => {
    // Instructions, not the raw text: every one of these files explains in prose
    // why it calls `next build` directly, and a comment that names the step ahead
    // of the staging line would pass or fail this on its wording.
    const build = instructions(readRepoFile(variant)).join("\n");

    expect(build).toContain("scripts/copy-monaco.mjs");
    expect(build.indexOf("scripts/copy-monaco.mjs")).toBeLessThan(build.indexOf("next build"));
  });

  test.each(VARIANTS)("%s removes nothing from the staged Monaco tree", (variant) => {
    const touchingMonaco = commands(readRepoFile(variant)).filter((line) => line.includes("public/monaco"));

    // The whole staged tree, not just the workers: `copy-monaco.mjs` stages what
    // the AMD loader resolves, and which parts of it a given page pulls is the
    // loader's business, not a packaging decision. An instruction that ASSERTS
    // the tree's contents is fine and is what this file's slim variant uses.
    for (const line of touchingMonaco) {
      expect(line).not.toMatch(/\brm\b|-delete\b|\bmv\b/);
    }
  });

  test.each(VARIANTS)("%s copies the shared entrypoint and the bind-address resolver", (variant) => {
    const dockerfile = readRepoFile(variant);

    expect(dockerfile).toContain("docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh");
    expect(dockerfile).toContain("docker/bind-address.mjs /usr/local/lib/libredb-studio/bind-address.mjs");
    expect(dockerfile).toContain('ENTRYPOINT ["docker-entrypoint.sh"]');
    expect(dockerfile).toContain('CMD ["node", "server.js"]');
  });

  test.each(VARIANTS)("%s copies the discovery exporter root-owned and creates no discovery directory", (variant) => {
    const lines = instructions(readRepoFile(variant));

    // Exactly this instruction: the exporter runs as root with the Docker socket, so a --chown here
    // would let the uid 1001 web process rewrite a script that is host root one redeploy later.
    expect(lines.filter((line) => line.includes("docker/discover.mjs"))).toEqual([
      "COPY docker/discover.mjs /usr/local/lib/libredb-studio/discover.mjs",
    ]);
    // Docker must create the shared volume's root itself (root:root 0755): an image that ships
    // /app/discovery would hand its owner to the volume, and the exporter refuses any other owner.
    expect(lines.join("\n")).not.toContain("/app/discovery");
  });

  test.each(VARIANTS)("%s copies the Kubernetes discovery exporter root-owned, beside the other scripts", (variant) => {
    const lines = instructions(readRepoFile(variant));

    // Exactly this instruction: the exporter's token reads the credential Secrets of every opted-in namespace, so a
    // --chown here would let a uid 1001 process rewrite the script that holds it.
    expect(lines.filter((line) => line.includes("docker/discover-kubernetes.mjs"))).toEqual([
      "COPY docker/discover-kubernetes.mjs /usr/local/lib/libredb-studio/discover-kubernetes.mjs",
    ]);
  });

  test.each(VARIANTS)("%s sets the bundled providers directory the exporters read", (variant) => {
    // Both exporters read the engine facts they forward and request from the bundled packages' manifests under
    // LIBREDB_BUNDLED_PROVIDERS_DIR, and stop with exit code 2 without it. They run from this image with its
    // runner stage's environment, so that stage must copy the directory and name it.
    const runner = instructions(readRepoFile(variant).split(/^FROM .* AS runner$/m)[1] ?? "");
    const workdirs = runner.filter((line) => /^WORKDIR\s/.test(line));
    expect(workdirs.at(-1)).toBe("WORKDIR /app");
    // The Alpine variants copy it owned by the web user; the exporters run in containers of their own, each with its
    // own copy of the image's files, so no process of Studio's container reaches the files an exporter reads.
    const copies = runner.filter((line) => line.includes("/usr/src/bundled-providers"));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(
      /^COPY (?:--chown=\S+ )?--from=bundled-providers \/usr\/src\/bundled-providers \.\/providers$/,
    );
    expect(runner.filter((line) => line.includes("LIBREDB_BUNDLED_PROVIDERS_DIR"))).toEqual([
      "ENV LIBREDB_BUNDLED_PROVIDERS_DIR=/app/providers",
    ]);
  });

  test.each(VARIANTS)(
    "%s names the installer module it copies to the server, for the boot install of store mode",
    (variant) => {
      // The server's boot install runs the installer module as a child (docs/DISTRIBUTION.md, "Provider installer"), and
      // reads where it is from LIBREDB_PROVIDER_INSTALLER, which only Studio's launchers and images set.
      const [, runnerText] = readRepoFile(variant).split(/^FROM .* AS runner$/m);
      const runner = instructions(runnerText ?? "");
      expect(runner.filter((line) => line.includes("LIBREDB_PROVIDER_INSTALLER"))).toEqual([
        "ENV LIBREDB_PROVIDER_INSTALLER=/usr/local/lib/libredb-studio/providers-install.mjs",
      ]);
      expect(runner).toContain(
        "COPY --from=builder /usr/src/app/dist/providers-install.mjs /usr/local/lib/libredb-studio/providers-install.mjs",
      );
    },
  );

  test.each(VARIANTS)(
    "%s carries the lock and installer modules and a wrapper that runs only the providers commands",
    (variant) => {
      const [builderText, runnerText] = readRepoFile(variant).split(/^FROM .* AS runner$/m);
      const builder = instructions(builderText ?? "");
      const nextBuild = builder.findIndex((line) => line.includes("npx next build"));
      expect(nextBuild).toBeGreaterThanOrEqual(0);
      expect(builder.indexOf("RUN node scripts/build-lock-module.mjs")).toBeGreaterThan(nextBuild);
      expect(builder.indexOf("RUN node scripts/build-admit-module.mjs")).toBeGreaterThan(nextBuild);
      expect(builder.indexOf("RUN node scripts/build-install-module.mjs")).toBeGreaterThan(nextBuild);

      // Root-owned, with no --chown: a uid 1001 process must not rewrite what an operator runs.
      const runner = instructions(runnerText ?? "");
      expect(runner.filter((line) => line.includes("providers-lock.mjs"))).toEqual([
        "COPY --from=builder /usr/src/app/dist/providers-lock.mjs /usr/local/lib/libredb-studio/providers-lock.mjs",
      ]);
      // The installer's module and its child admission sit side by side: the installer runs providers-admit.mjs beside it.
      expect(runner.filter((line) => /^COPY .*providers-(install|admit)\.mjs/.test(line))).toEqual([
        "COPY --from=builder /usr/src/app/dist/providers-install.mjs /usr/local/lib/libredb-studio/providers-install.mjs",
        "COPY --from=builder /usr/src/app/dist/providers-admit.mjs /usr/local/lib/libredb-studio/providers-admit.mjs",
      ]);
      const wrapper = runner.filter((line) => line.startsWith("COPY ") && line.includes("docker/libredb-studio.mjs"));
      const chmod = commands(runnerText ?? "").filter((command) =>
        /^(?:RUN\s+)?chmod \S+ \/usr\/local\/lib\/libredb-studio\/libredb-studio\.mjs$/.test(command),
      );
      // Executable in the file's own style: Debian runs chmod, as for its entrypoint; the Alpine files COPY --chmod.
      expect([...wrapper, ...chmod]).toEqual(
        wrapper[0]?.startsWith("COPY --chmod=")
          ? ["COPY --chmod=755 docker/libredb-studio.mjs /usr/local/lib/libredb-studio/libredb-studio.mjs"]
          : [
              "COPY docker/libredb-studio.mjs /usr/local/lib/libredb-studio/libredb-studio.mjs",
              expect.stringMatching(/chmod 755 \/usr\/local\/lib\/libredb-studio\/libredb-studio\.mjs$/),
            ],
      );
      expect(commands(runnerText ?? "")).toContainEqual(
        expect.stringMatching(
          /^(?:RUN\s+)?ln -s \/usr\/local\/lib\/libredb-studio\/libredb-studio\.mjs \/usr\/local\/bin\/libredb-studio$/,
        ),
      );
    },
  );

  test("the image wrapper runs the lock module's main for providers lock, the installer's main and catalog for providers install and catalog, and answers anything else with the usage, exit 2", () => {
    const source = join(ROOT, "docker", "libredb-studio.mjs");
    expect(existsSync(source)).toBe(true);
    expect(readFileSync(source, "utf8").split("\n")[0]).toBe("#!/usr/bin/env node");
    const directory = wrapperScratch();
    copyFileSync(source, join(directory, "libredb-studio.mjs"));
    writeFileSync(
      join(directory, "providers-lock.mjs"),
      [
        `export const USAGE = ${JSON.stringify(STUB_USAGE)};`,
        "export function main(argv) {",
        "  console.log(JSON.stringify(argv));",
        '  return argv.includes("--stub-fails") ? 1 : 0;',
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(directory, "providers-install.mjs"),
      [
        `export const USAGE = ${JSON.stringify(STUB_USAGE)};`,
        "export async function main(argv) {",
        '  console.log(JSON.stringify(["install", ...argv]));',
        '  return argv.includes("--stub-fails") ? 1 : 0;',
        "}",
        "export async function catalog(argv) {",
        '  console.log(JSON.stringify(["catalog", ...argv]));',
        '  return argv.includes("--stub-fails") ? 1 : 0;',
        "}",
        "",
      ].join("\n"),
    );
    // The node on PATH, with a bounded heap and a timeout, in the image's environment, where the Dockerfile's ENV names
    // the bundled providers directory unless `bundled` says otherwise; a child's lines end with CRLF on Windows.
    const run = (...args: string[]) => runWith(IMAGE_BUNDLED, ...args);
    const runWith = (bundled: string | undefined, ...args: string[]) => {
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env.LIBREDB_BUNDLED_PROVIDERS_DIR;
      if (bundled !== undefined) env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
      const result = spawnSync("node", ["--max-old-space-size=256", join(directory, "libredb-studio.mjs"), ...args], {
        encoding: "utf8",
        timeout: 30_000,
        env,
      });
      if (result.error) throw result.error;
      const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
      return { code: result.status, out: lines(result.stdout), err: lines(result.stderr) };
    };
    const target = join(directory, "providers");

    expect(run("providers", "lock", "--dir", target)).toEqual({
      code: 0,
      out: [JSON.stringify(["--dir", target])],
      err: [],
    });
    expect(run("providers", "lock", "--dir", target, "--stub-fails")).toEqual({
      code: 1,
      out: [JSON.stringify(["--dir", target, "--stub-fails"])],
      err: [],
    });
    expect(run("providers", "install", "--set", "/s.json", "--out", target)).toEqual({
      code: 0,
      out: [JSON.stringify(["install", "--set", "/s.json", "--out", target])],
      err: [],
    });
    expect(run("providers", "install", "--stub-fails").code).toBe(1);
    expect(run("providers", "catalog", "--report", "/r.json")).toEqual({
      code: 0,
      out: [JSON.stringify(["catalog", "--report", "/r.json"])],
      err: [],
    });
    expect(run("providers", "catalog", "--stub-fails").code).toBe(1);
    // Only the image names its bundled providers directory: a value the container was started with, the empty one
    // included, or none, is refused before the installer runs, so it is never checked against another directory.
    for (const bundled of [undefined, "", join(directory, "empty"), "/app/providers/"]) {
      for (const args of [
        ["providers", "install", "--set", "/s.json", "--out", target],
        ["providers", "catalog", "--report", "/r.json"],
      ]) {
        expect([bundled, args, runWith(bundled, ...args)]).toEqual([
          bundled,
          args,
          {
            code: 1,
            out: [],
            err: [
              `libredb-studio: LIBREDB_BUNDLED_PROVIDERS_DIR is not ${IMAGE_BUNDLED} in this container, and only the image sets it: start the container without setting it (docs/DISTRIBUTION.md#bundled-providers-directory).`,
            ],
          },
        ]);
      }
    }
    expect(runWith(join(directory, "empty"), "providers", "lock", "--dir", target).code).toBe(0);
    for (const args of [[], ["start"], ["--help"], ["providers"], ["providers", "key"], ["lock", "providers"]]) {
      expect([args, run(...args)]).toEqual([args, { code: 2, out: [], err: [STUB_USAGE] }]);
    }
  }, 60_000);

  test("the image wrapper imports only the lock and installer modules beside it", async () => {
    const source = join(ROOT, "docker", "libredb-studio.mjs");
    expect(existsSync(source)).toBe(true);
    const [specifiers] = await moduleSpecifiers([{ path: source, text: readFileSync(source, "utf8") }]);
    expect([...(specifiers as string[])].sort()).toEqual(["./providers-install.mjs", "./providers-lock.mjs"]);
  });

  test.each(VARIANTS)("%s starts as root so the entrypoint can chown the volume and drop privileges", (variant) => {
    const dockerfile = readRepoFile(variant);

    // docker-entrypoint.sh branches on `id -u`: as root it chowns the mounted
    // data directory and execs through gosu, otherwise it just execs. A USER
    // instruction would take the first branch away silently, and a root-owned
    // volume would then fail with "unable to open database file".
    expect(instructions(dockerfile).some((line) => /^USER\s/.test(line))).toBe(false);
    // The "nobody chose" sentinel for the bind resolver (issue #432).
    expect(dockerfile).toContain('ENV HOSTNAME=""');
  });

  test.each(VARIANTS)(
    "%s gives /app/data and /app/.next group 0 and group permissions equal to the owner's",
    (variant) => {
      const cmds = commands(readRepoFile(variant));

      // OpenShift's restricted-v2 SCC starts the image as an arbitrary UID whose
      // only group is 0, so the root branch of the entrypoint never runs and
      // nothing chowns these two paths for it. Group 0 with the owner's bits is
      // what lets that UID write them. Non-recursive on purpose: a recursive pass
      // over .next would copy the largest layer, which every variant forbids.
      const chgrp = cmds.find((line) => /^(?:RUN\s+)?chgrp 0 [^;&]*\/app\/data/.test(line));
      const chmodData = cmds.find((line) => /^(?:RUN\s+)?chmod g=u \/app\/data$/.test(line));
      const chmodNext = cmds.find((line) => /^(?:RUN\s+)?chmod \S+ \/app\/\.next$/.test(line));

      expect(chgrp).toBeDefined();
      expect(chgrp).toContain("/app/.next");
      expect(chgrp).not.toMatch(/\s-R\b/);
      expect(chmodData).toBeDefined();
      // The sticky bit keeps a group-writable .next from letting that UID unlink
      // or rename what nextjs owns there (BUILD_ID, the manifests, server/),
      // while it can still create the cache directory it needs.
      expect(chmodNext).toMatch(/^(?:RUN\s+)?chmod g=u,\+t \/app\/\.next$/);
    },
  );

  test.each(VARIANTS)("%s ships no .next/cache directory", (variant) => {
    // Next creates .next/cache at run time inside the group-writable parent; an
    // image-made directory would carry the build user's group and mode instead.
    for (const line of commands(readRepoFile(variant))) {
      expect(line).not.toContain(".next/cache");
    }
  });

  test.each(VARIANTS)(
    "%s sets the group and mode after the last command that copies into or chowns /app, .next or data",
    (variant) => {
      const cmds = commands(readRepoFile(variant));
      // A COPY that lands on .next or data replaces the directory's owner, group
      // and mode, and a chown sets the group back to nodejs, so a chgrp or chmod
      // placed before either would be undone without a trace. Commands, not
      // instructions: the Debian chown -R shares one RUN with the chgrp.
      const writes = (line: string) => {
        const copy = /^COPY\b.*\s(\S+)$/.exec(line);
        if (copy) return /^(?:\.\/?|\.\/(?:\.next|data)\b.*|\/app\/?|\/app\/(?:\.next|data)\b.*)$/.test(copy[1]);
        return /^(?:RUN\s+)?chown\b.*\s(?:\/app|\/app\/data|\/app\/\.next|\.next|data)(?:\s|$)/.test(line);
      };
      const lastWrite = cmds.reduce((last, line, index) => (writes(line) ? index : last), -1);
      const chgrp = cmds.findIndex((line) => /^(?:RUN\s+)?chgrp 0 [^;&]*\/app\/data/.test(line));
      const chmods = cmds.flatMap((line, index) => (/^(?:RUN\s+)?chmod g=u\S* \/app\//.test(line) ? [index] : []));

      expect(lastWrite).toBeGreaterThan(-1);
      expect(chgrp).toBeGreaterThan(lastWrite);
      expect(chmods).toHaveLength(2);
      for (const chmod of chmods) expect(chmod).toBeGreaterThan(lastWrite);
    },
  );

  test.each(VARIANTS)("%s prunes the repo tree out of the payload it ships", (variant) => {
    // Next's output file tracing copies into `.next/standalone`, which the
    // runner unpacks onto /app, the project files whose path matches a file
    // read of the server, so without this step every image carries `src/`,
    // `bin/` and the other entries the prune names. Shipping application source in a
    // production image is a security property before it is a size one, and the
    // deny-list already exists for the release tarballs (issue #124) - the
    // images invoke it rather than reimplementing it, so one list serves both
    // artifact families.
    const prunes = commands(readRepoFile(variant)).some((line) => line.includes("prune-standalone-payload.sh"));

    expect(prunes).toBe(true);
  });

  test.each(VARIANTS)("%s drops the README artwork no running container serves", (variant) => {
    // 4.4 MB of screenshots for the README and the marketing pages.
    // src/app/layout.tsx points social previews at raw.githubusercontent.com, so
    // nothing ever requests them from the app's own origin.
    const drops = commands(readRepoFile(variant)).some((line) => /rm -rf[^;]*public\/screenshots/.test(line));

    expect(drops).toBe(true);
  });

  test.each(VARIANTS)("%s ships only the native payload it can load", (variant) => {
    const cmds = commands(readRepoFile(variant));
    const removes = (needle: RegExp) => cmds.some((line) => needle.test(line) && /\brm\b|-delete\b/.test(line));

    // Measured in the published Debian image on 2026-09-18: 19 MB of musl
    // libvips and six unloadable better-sqlite3 prebuilds, none of which any
    // process in a glibc image can open. sharp's libvips packages declare no
    // libc field, so bun installs both whatever the stage runs on. A provider
    // package's native files are that package's: each variant's bundled step
    // keeps the ones its libc and arch load
    // (tests/unit/packaging-native-addons.test.ts holds it).
    expect(removes(/@img/)).toBe(true);
    expect(removes(/better-sqlite3\/prebuilds/)).toBe(true);
    // The SQLite amalgamation the package would COMPILE from. better-sqlite3 13
    // is N-API and loads a prebuild, so it is 9.9 MB of C nothing reads.
    expect(removes(/better-sqlite3\/deps/)).toBe(true);
  });

  test.each(VARIANTS)("%s derives the surviving prebuild from the build arch", (variant) => {
    // A literal arch would silently break the arm64 leg of the manifest, which
    // is built on the same file by the same job.
    expect(readRepoFile(variant)).toContain("node -p 'process.arch'");
  });

  test.each(VARIANTS)("%s names no per-arch native package", (variant) => {
    // The deps stage installs only the package matching the build arch, so a
    // hardcoded platform name silently breaks the arm64 leg of the manifest.
    // Instructions only: the comments name the literal precisely because it is
    // the one that must not be executed.
    for (const line of instructions(readRepoFile(variant))) {
      expect(line).not.toContain("node-bindings-linux-x64");
    }
  });

  test.each(VARIANTS)("%s ships the third-party notices", (variant) => {
    // The web client's chunks bundle elkjs, whose files carry no license header (scripts/generate-elkjs-notice.mjs).
    expect(instructions(readRepoFile(variant))).toContainEqual(
      expect.stringMatching(/^COPY .*\/usr\/src\/app\/THIRD_PARTY_NOTICES\.txt \.\/THIRD_PARTY_NOTICES\.txt$/),
    );
  });

  test.each(VARIANTS)("%s ships the license and the README", (variant) => {
    // The MIT notice travels with every copy. Both used to arrive inside `.next/standalone` through
    // file tracing and no longer do, so the runner copies them by name, as the payload script does.
    expect(instructions(readRepoFile(variant))).toContainEqual(
      expect.stringMatching(/^COPY .*\/usr\/src\/app\/LICENSE \/usr\/src\/app\/README\.md \.\/$/),
    );
  });

  test.each(VARIANTS)(
    "%s packs and locks the listed provider packages in a stage built on its deps stage, outside the source tree",
    (variant) => {
      // The bundled step runs under Bun on the dependency install (scripts/bundled-providers.ts), which only the deps
      // stage has, and writes into an existing empty directory outside the repository (docs/DISTRIBUTION.md, "Bundled
      // providers directory").
      const stages = dockerStages(readRepoFile(variant));
      const running = stages.filter((stage) => stage.lines.some((line) => BUNDLED_STEP.test(line)));
      expect(running.map((stage) => stage.name)).toHaveLength(1);
      const [stage] = running;
      const deps = stages.find((candidate) => candidate.name === "deps");
      expect(deps?.base).toMatch(/^oven\/bun:/);
      expect(stage.base).toBe("deps");

      const stepIndex = stage.lines.findIndex((line) => BUNDLED_STEP.test(line));
      expect(stage.lines.slice(0, stepIndex)).toContain("COPY . .");
      const step = stage.lines[stepIndex];
      const out = BUNDLED_STEP.exec(step)?.[1] ?? "";
      expect(posix.isAbsolute(out)).toBe(true);
      const workdir = workdirOf(deps!.lines.concat(stage.lines));
      expect(out === workdir || out.startsWith(`${workdir}/`)).toBe(false);
      expect(step.split(/;|&&/).map((command) => command.replace(/^RUN\s+/, "").trim())).toContain(`mkdir ${out}`);
    },
  );

  test.each(VARIANTS)(
    "%s sets LIBREDB_BUNDLED_PROVIDERS_DIR to the directory its runner stage copies the bundled providers into",
    (variant) => {
      // The server reads Studio's bundled providers directory from LIBREDB_BUNDLED_PROVIDERS_DIR (docs/DISTRIBUTION.md,
      // "Bundled providers directory"); the chart and the operator inherit the image's ENV. The runner gets no Bun.
      const stages = dockerStages(readRepoFile(variant));
      const runner = stages.find((stage) => stage.name === "runner");
      expect(runner).toBeDefined();
      expect(runner!.base).not.toMatch(/^oven\/bun\b/);
      const bundled = stages.find((stage) => stage.lines.some((line) => BUNDLED_STEP.test(line)));
      expect(bundled).toBeDefined();
      const out = BUNDLED_STEP.exec(bundled!.lines.find((line) => BUNDLED_STEP.test(line)) ?? "")?.[1];

      const copyFlags = (line: string) =>
        line
          .split(/\s+/)
          .slice(1)
          .filter((word) => word.startsWith("--") && !word.startsWith("--from="));
      // The same ownership as the server payload the runner unpacks.
      const payloadCopy = runner!.lines.find((line) => /^COPY .*\/usr\/src\/app\/\.next\/standalone\s+\S+$/.test(line));
      const providersCopies = runner!.lines.filter((line) => line.includes(`--from=${bundled!.name}`));
      expect(providersCopies).toHaveLength(1);
      const copy = providersCopies[0];
      const words = copy.split(/\s+/);
      expect(words.at(-2)).toBe(out);
      expect(payloadCopy).toBeDefined();
      expect(copyFlags(copy)).toEqual(copyFlags(payloadCopy ?? ""));
      const expected = posix.resolve(workdirOf(runner!.lines), words.at(-1) ?? "");
      expect(expected).toBe("/app/providers");

      const settings = (lines: string[]) => lines.filter((line) => /^ENV\s+LIBREDB_BUNDLED_PROVIDERS_DIR\b/.test(line));
      expect(settings(runner!.lines)).toEqual([`ENV LIBREDB_BUNDLED_PROVIDERS_DIR=${expected}`]);
      expect(stages.filter((stage) => stage !== runner).flatMap((stage) => settings(stage.lines))).toEqual([]);
    },
  );

  test.each(VARIANTS)(
    "%s sets NEXT_MANUAL_SIG_HANDLE=true in its runner stage, so Studio's shutdown handler owns the exit",
    (variant) => {
      // With the variable set, Next.js installs no signal handler and Studio's own drains the requests in flight,
      // inserts the queued query events and closes the providers before it exits (docs/DISTRIBUTION.md,
      // "Stopping the server"). Only the runner stage runs the server, so no other stage sets it.
      const [before, runner] = readRepoFile(variant).split(/^FROM .* AS runner$/m);
      const settings = (text: string) =>
        instructions(text ?? "").filter((line) => /^ENV\s+NEXT_MANUAL_SIG_HANDLE\b/.test(line));

      expect(settings(runner)).toEqual(["ENV NEXT_MANUAL_SIG_HANDLE=true"]);
      expect(settings(before)).toEqual([]);
    },
  );

  /**
   * The variants whose runner stage runs on musl: an alpine base. The others run on glibc, which reads
   * GLIBC_TUNABLES at process start (mallopt(3), M_MMAP_THRESHOLD); musl never reads it.
   */
  const runsOnMusl = (variant: string) =>
    /alpine/.test(dockerStages(readRepoFile(variant)).find((stage) => stage.name === "runner")?.base ?? "");
  const tunablesSettings = (text: string) => instructions(text).filter((line) => /^ENV\s+GLIBC_TUNABLES\b/.test(line));

  test("the glibc runner stage fixes glibc's mmap threshold for the server", () => {
    // glibc's own initial threshold, 128 KiB, which switches off its dynamic raise: freed large blocks are returned
    // instead of staying resident, so the server's idle memory is lower and steadier. Only the runner stage runs
    // the server, so no other stage sets it.
    const glibcVariants = VARIANTS.filter((variant) => !runsOnMusl(variant));
    expect(glibcVariants).toEqual(["Dockerfile"]);
    for (const variant of glibcVariants) {
      const [before, runner] = readRepoFile(variant).split(/^FROM .* AS runner$/m);
      expect(tunablesSettings(runner ?? "")).toEqual(["ENV GLIBC_TUNABLES=glibc.malloc.mmap_threshold=131072"]);
      expect(tunablesSettings(before ?? "")).toEqual([]);
    }
  });

  test.each(VARIANTS)(
    "%s caps V8's young generation at 8 MB semi-spaces in its runner stage and leaves the old space to Node.js",
    (variant) => {
      // At boot and after request bursts V8 grows the young generation to 64 MB (Node 26) or 128 MB (Node 24) of
      // semi-space and keeps it resident; with --max-semi-space-size=8 the standalone server is ready at 191 MB
      // instead of 243 MB (#3532). Only the runner stage runs the server, so no other stage sets it. No old-space limit
      // stands beside it: a fixed one is wrong for every container but one size, and Node.js derives its own from the
      // container's memory (docs/MEMORY.md).
      const [before, runner] = readRepoFile(variant).split(/^FROM .* AS runner$/m);
      const settings = (text: string) => instructions(text ?? "").filter((line) => /^ENV\s+NODE_OPTIONS\b/.test(line));

      expect(settings(runner)).toEqual(['ENV NODE_OPTIONS="--max-semi-space-size=8"']);
      expect(settings(before)).toEqual([]);
    },
  );

  test("the musl variants set no GLIBC_TUNABLES", () => {
    // musl never reads the variable, so a line there would be a setting with no effect.
    const muslVariants = VARIANTS.filter(runsOnMusl);
    expect(muslVariants).toEqual(["Dockerfile.alpine", "Dockerfile.alpine-slim"]);
    for (const variant of muslVariants) expect(tunablesSettings(readRepoFile(variant))).toEqual([]);
  });

  test("the server's boot reaches a package this repository builds and Next.js leaves to Node's require", async () => {
    // Without one the check below holds nothing: the provider loader is that package today, reached through
    // src/lib/provider-host/boot.ts (docs/TOOLCHAIN.md, "The provider loader").
    expect(await bootExternals()).toContain("@libredb/provider-loader");
  });

  test.each(VARIANTS)(
    "%s carries into its runner every local package the boot reaches that Next.js leaves to Node's require",
    async (variant) => {
      // An external package is required by name at run time, so a runner without it boots to "Cannot find module":
      // on PR 2530 the -alpine-slim image deleted the traced @libredb scope to drop a duplicate @libredb/libredb, took
      // the provider loader with it, and never answered /api/db/health.
      const dockerfile = readRepoFile(variant);

      expect((await bootExternals()).filter((name) => !runnerCarries(dockerfile, name))).toEqual([]);
    },
  );

  test.each(VARIANTS)(
    "%s names no driver a bundled provider package declares, since the bundled step places each with its package",
    (variant) => {
      // A hand copy of such a driver would ship a second copy no code loads, and a prune of its traced copy would name
      // a path the standalone tree no longer holds, since no core module imports the driver.
      const drivers = bundledPackageDrivers();
      expect(drivers.length).toBeGreaterThan(0);
      const lines = instructions(readRepoFile(variant));

      expect(
        drivers.filter((name) => lines.some((line) => new RegExp(`node_modules/${name}(?:[\\s/"']|$)`).test(line))),
      ).toEqual([]);
    },
  );

  test("the runner check names a package whose traced copy a builder prune deletes", () => {
    const planted = [
      "FROM node AS builder",
      "RUN set -eux; \\",
      "    for root in node_modules .next/standalone/node_modules; do \\",
      '      rm -rf "$root/@duckdb"; \\',
      "    done; \\",
      "    rm -rf .next/standalone/node_modules/better-sqlite3 .next/standalone/node_modules/@libredb",
      "FROM alpine AS runner",
      "COPY --from=builder /usr/src/app/.next/standalone ./",
      "COPY --from=builder /usr/src/app/node_modules/better-sqlite3 ./node_modules/better-sqlite3",
    ].join("\n");

    expect(runnerCarries(planted, "@libredb/provider-loader")).toBe(false);
    expect(runnerCarries(planted, "better-sqlite3")).toBe(true);
    expect(runnerCarries(planted, "@duckdb/node-api")).toBe(false);
    expect(runnerCarries(planted, "pg")).toBe(true);
    expect(
      runnerCarries(planted.replace(" .next/standalone/node_modules/@libredb", ""), "@libredb/provider-loader"),
    ).toBe(true);
  });

  test("the Docker build matrix builds every variant, and only those", () => {
    expect(
      matrixVariants()
        .map((entry) => entry.dockerfile)
        .sort(),
    ).toEqual(VARIANTS);
  });

  test("the Channel E2E runs against exactly the matrix the build job used", () => {
    // Not "the same list" but the same OUTPUT: a single-variant re-dispatch must
    // browser-test the variant it rebuilt, and no other. The browser test is
    // what would have caught the editor defect above, and it only catches it on
    // the image it is pointed at.
    const built = String(dockerWorkflow.jobs["build-and-push"]?.strategy?.matrix ?? "");
    const tested = String(dockerWorkflow.jobs["channel-e2e"]?.strategy?.matrix ?? "");

    expect(built).toContain("needs.prepare.outputs.variants");
    expect(tested).toBe(built);
  });

  test("every variant the bundled list states is an image variant the build matrix publishes", () => {
    // A variant of distribution/bundled-providers.json is one image's packing policy, which its Dockerfile states by
    // the matrix's name for it (`--variant <name>`); a name no image carries would be a policy nothing applies.
    const read = bundledList(ROOT);
    if (!read.ok) throw new Error(read.refusal);
    const listed = [...read.variants.keys()];
    const published = matrixVariants().map((entry) => entry.variant);

    expect(listed.filter((name) => !published.includes(name))).toEqual([]);
  });

  test("each variant publishes under its own tag suffix, cached in its own scope", () => {
    const included = matrixVariants();
    const suffixes = included.map((entry) => entry.suffix ?? "");

    // The default image keeps the bare tag; the others must differ from it and
    // from each other, or one variant overwrites another's `latest`.
    expect(new Set(suffixes).size).toBe(included.length);
    expect(suffixes).toContain("");
    // A shared gha cache scope makes three builds evict each other's layers.
    expect(new Set(included.map((entry) => entry.variant)).size).toBe(included.length);
  });

  test("one variant can be rebuilt on its own, without touching the others' tags", () => {
    // The recovery this exists for: `fail-fast: false` means a failed leg can sit
    // beside two that published, and re-dispatching all three would re-push
    // version tags the Docker Hub mirror has already frozen (its immutability
    // rule is semver-scoped, and `0.16.1-alpine` matches it). buildx exports
    // every tag in one step, so one rejected mirror tag fails the whole job.
    const input = (dockerWorkflow.on as { workflow_dispatch?: { inputs?: Record<string, unknown> } })?.workflow_dispatch
      ?.inputs?.variant;
    const resolve = (dockerWorkflow.jobs["prepare"]?.steps ?? []).find((step) => step.id === "variants");

    expect(input).toBeDefined();
    // An unrecognized variant must stop the run rather than silently build none.
    expect(resolve?.run).toContain("exit 1");
  });

  test("a single-variant rebuild does not re-release the chart", () => {
    // helm-release deploys the image; dispatching it again for a re-pushed
    // -alpine tag would republish a chart whose contents did not change, and
    // #167 then blocks the retry that a real chart change needs.
    const dispatch = dockerWorkflow.jobs["dispatch-helm-release"];

    expect(String(dispatch?.if)).toContain("variant");
  });

  test("the payload deny-list drops every root Dockerfile, not just the default one", () => {
    const prune = readRepoFile("scripts/lib/prune-standalone-payload.sh");

    // Next's output file tracing used to copy the whole checkout into
    // `.next/standalone`, Dockerfiles included, and a root file it copies in
    // ships inside every payload-derived artifact (release tarballs,
    // .deb/.rpm, snap, npx cache) unless the deny-list covers it. A literal
    // `Dockerfile` entry covered one of three.
    expect(prune).toContain('"$PAYLOAD_DIR"/Dockerfile*');
  });
});
