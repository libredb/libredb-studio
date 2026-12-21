/**
 * Studio's half of the gRPC seam guard, on the shape of the etcd guard Studio's legacy etcd provider had.
 *
 * The gRPC transport is the SDK's gRPC entry (`@libredb/provider-sdk/grpc`), the one place a gRPC channel is opened,
 * and a provider package that dials gRPC bundles the entry itself: the transport's own rules (no proto-loader, no
 * provider import, no engine name, the client packages among its tests, no logger, no generated client, no
 * descriptor, and no TLS panel mapping in a gRPC provider's directory) are the plugins repository's seam guard's.
 * This file holds Studio's side: nothing of Studio's loads grpc-js or the entry, and no copy of the transport returns.
 * It reads the repository through git's own lists (tracked, and untracked but not ignored), parses each
 * source file with the TypeScript compiler, resolves module names with the repository's tsconfig, and fails the build
 * when an ordinary edit crosses one of these lines:
 *
 * - G1: no file under src/ loads @grpc/grpc-js, type-only included, or imports the SDK's grpc entry;
 * - G8 and G9: no copy of the transport returns under src/: no import of @grpc/grpc-js and no channel code, read from
 *   the same file list, so an untracked file counts;
 * - G11: the registry itself is sound;
 * - G14: the repository-wide default: no file of Studio's that no row of the registry holds loads @grpc/grpc-js or
 *   @grpc/proto-loader, type-only included, or imports a provider's descriptor or its generator.
 *
 * Each rule is a pure function of a repository root, proven both ways: the real tree passes, and a violation planted
 * in a temporary git repository fails by name. The planted files are never added, so every proof is of an untracked
 * file.
 *
 * The guard is syntactic: a module name built at run time, a require reached under another
 * name, or text run as code is stated, not chased.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as ts from "typescript/ast";
import { GRPC_SEAM_HOLDINGS, type GrpcSeamHolding, heldByARow } from "../../../helpers/grpc-seam-holdings";
import { platformTimeoutMs } from "../../../helpers/platform-timeout";
import { type TypeScriptProject, withTypeScriptProject } from "../../../helpers/typescript-project";
import { withSyntaxParser } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
/** The specifier of the SDK's grpc entry, which no file under src/ imports. */
const SDK_ENTRY = "@libredb/provider-sdk/grpc";
const REGISTRY = "tests/helpers/grpc-seam-holdings.ts";
const SOURCE_FILE = /\.(c|m)?(t|j)sx?$/;

const GRPC_JS = "@grpc/grpc-js";
const PROTO_LOADER = "@grpc/proto-loader";

type Holdings = Readonly<Record<string, GrpcSeamHolding>>;

// -- reading files ------------------------------------------------------------------------------------------------

/** A parsed source file of a repository, by its path relative to the root with `/` on every platform. */
interface RepositoryFile {
  readonly path: string;
  readonly text: string;
  readonly sf: ts.SourceFile;
}

/** What git lists in one repository: every path, and every source file parsed. */
interface Repository {
  readonly paths: readonly string[];
  readonly files: readonly RepositoryFile[];
}

/**
 * How many files are parsed at once: the replies to a parse of every file of the repository at once took 3.5 GB, more
 * than twice what the whole run took before.
 */
const PARSE_BATCH = 200;

/** Every file git lists in the repository at `root`: tracked, or untracked and not ignored. */
async function readRepository(root: string, env?: NodeJS.ProcessEnv): Promise<Repository> {
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    env,
  });
  const paths = [...new Set(listed.split("\0"))].filter((path) => path !== "" && existsSync(join(root, path))).sort();
  const sources = paths
    .filter((path) => SOURCE_FILE.test(path))
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
  const trees = await withSyntaxParser(async (parser) => {
    const parsed: ts.SourceFile[] = [];
    for (let start = 0; start < sources.length; start += PARSE_BATCH) {
      const batch = sources.slice(start, start + PARSE_BATCH);
      // oxlint-disable-next-line no-await-in-loop -- one batch at a time bounds the memory the replies take.
      parsed.push(...(await Promise.all(batch.map(({ path, text }) => parser.parse(path, text)))));
    }
    return parsed;
  });
  const files = sources.map(({ path, text }, index) => ({ path, text, sf: trees[index] }));
  return { paths, files };
}

/** Each repository, read once for every rule of a run. */
const repositories = new Map<string, Promise<Repository>>();
function repositoryOf(root: string, env?: NodeJS.ProcessEnv): Promise<Repository> {
  let repository = repositories.get(root);
  if (repository === undefined) {
    repository = readRepository(root, env);
    repositories.set(root, repository);
  }
  return repository;
}

// Reading and parsing every file of the repository is this file's one costly step, and repositoryOf keeps the result:
// pay it once here, under its own budget, so no test spends bun's per-test budget on it.
// Under a 15% CPU quota with coverage it took 63.1s and 71.3s, past the 60s it had.
beforeAll(async () => {
  await repositoryOf(ROOT);
}, platformTimeoutMs(120_000));

/**
 * Runs `work` with how TypeScript resolves a module name in the repository at `root`, with that repository's
 * tsconfig.json.
 */
const withResolver = <T>(root: string, work: (project: TypeScriptProject) => Promise<T>): Promise<T> =>
  withTypeScriptProject(join(root, "tsconfig.json"), work);

/** A file's one name: symlinks followed, with `/` separators. */
function canonical(path: string): string {
  return realpathSync.native(path).split("\\").join("/");
}

/** The file a module name written in `containing` resolves to, by its canonical name, or undefined. */
async function resolvedFile(
  project: TypeScriptProject,
  specifier: string,
  containing: string,
): Promise<string | undefined> {
  const resolved = await project.resolveModuleName(specifier, containing);
  return resolved === undefined ? undefined : canonical(resolved.resolvedFileName);
}

/** Whether a module name loads the package `name`: it names it, or resolves inside its directory. */
async function loadsPackage(
  project: TypeScriptProject,
  name: string,
  specifier: string,
  containing: string,
): Promise<boolean> {
  if (specifier === name || specifier.startsWith(`${name}/`)) return true;
  return (await resolvedFile(project, specifier, containing))?.includes(`/node_modules/${name}/`) === true;
}

// -- module references ----------------------------------------------------------------------------------------------

/** The name a node writes, when it is a plain string: a string literal or a template with no substitution. */
function plainString(node: ts.Node | undefined): string | undefined {
  return node !== undefined && ts.isStringLiteralLikeNode(node) ? node.text : undefined;
}

/** A call of require or of what createRequire answers, the two forms a CommonJS load takes in these files. */
function isRequireCall(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text === "require";
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "require";
  return (
    ts.isCallExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "createRequire"
  );
}

/** A module name a file writes, and the node that writes it. */
interface ModuleName {
  readonly node: ts.Node;
  readonly specifier: string;
}

/**
 * Every module a file loads under a plain name, type-only included: an import, a re-export, an import-equals, an
 * import type, import() and require().
 */
function moduleNames(sf: ts.SourceFile): ModuleName[] {
  const names: ModuleName[] = [];
  const add = (node: ts.Node | undefined) => {
    const specifier = plainString(node);
    if (node !== undefined && specifier !== undefined) names.push({ node, specifier });
  };
  const visit = (node: ts.Node) => {
    // A JavaScript file's tree also holds the types its JSDoc writes, reparsed as nodes (`@param {import("x").T}`); the
    // guard reads the code alone, as it always has.
    if (node.flags & ts.NodeFlags.Reparsed) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node)) {
      add(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || isRequireCall(node))
    ) {
      add(node.arguments[0]);
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return names;
}

const importsPackage =
  (project: TypeScriptProject, name: string, root: string) =>
  async ({ path, sf }: RepositoryFile): Promise<boolean> =>
    (
      await Promise.all(
        moduleNames(sf).map(({ specifier }) => loadsPackage(project, name, specifier, join(root, path))),
      )
    ).some((loads) => loads);

// -- the rules ------------------------------------------------------------------------------------------------------

/** One rule of the guard: its findings over the repository at `root`, each starting with the rule's name. */
type Rule = (root: string, env?: NodeJS.ProcessEnv) => Promise<string[]>;

/** The source files of Studio's own in the repository at `root`: every listed one. */
async function studioFiles(root: string, env?: NodeJS.ProcessEnv): Promise<readonly RepositoryFile[]> {
  return (await repositoryOf(root, env)).files;
}

/** G1: no file under src/ loads @grpc/grpc-js, type-only included, or imports the SDK's grpc entry by its name. */
const g1NoGrpcUnderSrc: Rule = async (root, env) => {
  const files = (await repositoryOf(root, env)).files.filter(({ path }) => path.startsWith("src/"));
  return withResolver(root, async (project) =>
    (
      await Promise.all(
        files.map(async (file) => {
          const findings = (await importsPackage(project, GRPC_JS, root)(file))
            ? [`grpc under src: ${file.path} imports ${GRPC_JS}, and no file under src/ may`]
            : [];
          if (
            moduleNames(file.sf).some(
              ({ specifier }) => specifier === SDK_ENTRY || specifier.startsWith(`${SDK_ENTRY}/`),
            )
          ) {
            findings.push(`grpc under src: ${file.path} imports ${SDK_ENTRY}, and no file under src/ may`);
          }
          return findings;
        }),
      )
    ).flat(),
  );
};

/** The lines of every listed file among `paths` that match `pattern`, as findings of `rule`. */
function textFindings(rule: string, root: string, paths: readonly string[], pattern: RegExp): string[] {
  return paths.flatMap((path) =>
    readFileSync(join(root, path), "utf8")
      .split("\n")
      .flatMap((line, index) => {
        const match = pattern.exec(line);
        return match === null ? [] : [`${rule}: ${path}:${index + 1} holds ${match[0]}`];
      }),
  );
}

/** Every listed file under src/. */
const underSrc = async (root: string, env?: NodeJS.ProcessEnv) =>
  (await repositoryOf(root, env)).paths.filter((path) => path.startsWith("src/"));

/** G8, check 1 of the pull request: no file of src/ spells the package as a module name. */
const GRPC_JS_NAME = /['"]@grpc\/grpc-js['"]/;
const g8NoGrpcJsName: Rule = async (root, env) =>
  textFindings("no third copy, check 1", root, await underSrc(root, env), GRPC_JS_NAME);

/**
 * G9, check 2: no file of src/ holds the channel's own code, any channel option key included,
 * quoted or a computed template key. A backticked option name in a comment is prose, not a key, and passes.
 */
const CHANNEL_CODE =
  /class ClosingCredentials|function (closingConnector|pickNotice|cancelOnAbort|channelCredentials|verifyOptions|unaryCall|openStream)\b|['"]grpc(-node)?\.[a-z_]+['"]|\[`grpc(-node)?\.[a-z_]+`\]|make(Unary|ServerStream|BidiStream)Request|createFromMetadataGenerator|createSsl\(|createInsecure\(/;
const g9NoChannelCode: Rule = async (root, env) =>
  textFindings("no third copy, check 2", root, await underSrc(root, env), CHANNEL_CODE);

/** G11: the registry is sound, over the files of the repository at `root`. */
async function g11Registry(
  root: string,
  env?: NodeJS.ProcessEnv,
  holdings: Holdings = GRPC_SEAM_HOLDINGS,
): Promise<string[]> {
  const { paths } = await repositoryOf(root, env);
  const findings: string[] = [];
  for (const [row, holding] of Object.entries(holdings)) {
    for (const pattern of holding.held) {
      if (!pattern.source.startsWith("^")) {
        findings.push(`the registry: ${row} holds ${pattern}, which is not anchored with ^`);
      }
      if (!paths.some((path) => pattern.test(path))) {
        findings.push(`the registry: ${row} holds ${pattern}, which matches no file`);
      }
    }
  }
  for (const path of paths) {
    const rows = Object.entries(holdings)
      .filter(([, holding]) => holding.held.some((pattern) => pattern.test(path)))
      .map(([row]) => row);
    if (rows.length > 1) findings.push(`the registry: ${path} is held by ${rows.join(" and ")}`);
  }
  return findings;
}

/** A provider's descriptor module and its generator, by the module name as written and as it resolves. */
const DESCRIPTOR_MODULE = /(?:^|\/)proto\/descriptor(?:\.ts)?$/;
const GENERATOR_MODULE = /(?:^|\/)generate-[\w-]*descriptor\.mjs$/;

/**
 * G14, the repository-wide default: a gRPC client package, its loader and a provider's definition are loaded only by
 * the files a row of the registry holds (`heldByARow`), so a file of Studio's anywhere else that starts to load one,
 * under src/, scripts/ or tests/, is a new seam its row must name first. A
 * descriptor and a generator are read by the module name as written and as it resolves.
 */
const g14HeldByARow: Rule = async (root, env) => {
  const files = (await studioFiles(root, env)).filter(({ path }) => !heldByARow(path));
  return withResolver(root, async (project) =>
    (
      await Promise.all(
        files.map(async (file) => {
          const { path, sf } = file;
          const rule = "nothing outside a holding row loads gRPC";
          const imported = await Promise.all(
            [GRPC_JS, PROTO_LOADER].map((name) => importsPackage(project, name, root)(file)),
          );
          const packages = [GRPC_JS, PROTO_LOADER]
            .filter((_name, index) => imported[index])
            .map((name) => `${rule}: ${path} imports ${name}`);
          const names = moduleNames(sf);
          const resolved = await Promise.all(
            names.map(({ specifier }) =>
              DESCRIPTOR_MODULE.test(specifier) ? undefined : resolvedFile(project, specifier, join(root, path)),
            ),
          );
          const descriptors = names
            .filter(
              ({ specifier }, index) =>
                DESCRIPTOR_MODULE.test(specifier) || DESCRIPTOR_MODULE.test(resolved[index] ?? ""),
            )
            .map(({ specifier }) => `${rule}: ${path} imports a descriptor, ${specifier}`);
          const generators = names
            .filter(({ specifier }) => GENERATOR_MODULE.test(specifier))
            .map(({ specifier }) => `${rule}: ${path} imports a descriptor generator, ${specifier}`);
          return packages.concat(descriptors, generators);
        }),
      )
    ).flat(),
  );
};

const RULES: readonly (readonly [string, Rule])[] = [
  ["G1 no grpc under src", g1NoGrpcUnderSrc],
  ["G8 no third copy, check 1", g8NoGrpcJsName],
  ["G9 no third copy, check 2", g9NoChannelCode],
  ["G14 nothing outside a holding row loads gRPC", g14HeldByARow],
];

// -- the real tree --------------------------------------------------------------------------------------------------

describe("the real tree holds every rule", () => {
  // G14 parses every file in the tree: 7.8 s under CI's coverage run, past bun's 5 s default.
  test.each(RULES)(
    "%s",
    async (_name, rule) => {
      expect(await rule(ROOT)).toEqual([]);
    },
    platformTimeoutMs(30_000),
  );

  test("G11 the registry is sound", async () => {
    expect(await g11Registry(ROOT)).toEqual([]);
  });

  test("the rules read files, so none passes over nothing", async () => {
    const files = (await studioFiles(ROOT)).map(({ path }) => path);
    for (const path of [REGISTRY, "src/lib/db/http/node-transport.ts", "tests/unit/db/grpc/sdk-binding.test.ts"]) {
      expect([path, files.includes(path)]).toEqual([path, true]);
    }
  });
});

// -- planted violations: each rule fails by name ---------------------------------------------------------------------

/**
 * git's environment for a temporary repository: every GIT_ variable dropped, and an empty global configuration, so
 * the caller's own git settings (an ignore file, a hook's variables) cannot change what git lists.
 */
function isolatedGitEnvironment(home: string): NodeJS.ProcessEnv {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "gitconfig"), "");
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith("GIT_")) delete env[name];
  env.GIT_CONFIG_GLOBAL = join(home, "gitconfig");
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.XDG_CONFIG_HOME = home;
  return env;
}

const TSCONFIG = JSON.stringify({
  compilerOptions: { module: "esnext", moduleResolution: "bundler", allowJs: true, paths: { "@/*": ["./src/*"] } },
});

/** Runs `check` over a temporary git repository holding `files` and a tsconfig.json, then removes it. */
async function inPlantedRepository<T>(
  files: Readonly<Record<string, string>>,
  check: (root: string, env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), "grpc-seam-guard-"));
  try {
    const root = join(home, "repository");
    mkdirSync(root);
    const env = isolatedGitEnvironment(join(home, "git-home"));
    execFileSync("git", ["init", "-q", "--initial-branch=main"], { cwd: root, encoding: "utf8", env });
    for (const [path, text] of Object.entries({ "tsconfig.json": TSCONFIG, ...files })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return await check(root, env);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** A repository that holds every rule, as each planted one starts: the registry and a seam test. */
const HOLDING: Readonly<Record<string, string>> = {
  [REGISTRY]: "export const GRPC_SEAM_HOLDINGS = {};\n",
  "tests/unit/db/grpc/planted.test.ts": `import { Server } from "${GRPC_JS}";\n`,
};

const planted = (files: Readonly<Record<string, string>>, rule: Rule) =>
  inPlantedRepository({ ...HOLDING, ...files }, (root, env) => rule(root, env));

// Every test here builds one planted repository or more, each a git init, a write of the holding files and a
// parse of them: 4s to 14s per test under a 15% CPU quota with coverage, past bun's 5s default, so each carries
// its own bound.
describe("planted violations: each rule fails by name", () => {
  test.each(RULES)(
    "%s: the holding repository passes",
    async (_name, rule) => {
      expect(await planted({}, rule)).toEqual([]);
    },
    platformTimeoutMs(40_000),
  );

  test(
    "G1: a src file loading @grpc/grpc-js, by value, by require and by type, and one importing the SDK's grpc entry",
    async () => {
      const adapter = "src/lib/db/planted/connection-options.ts";
      expect(await planted({ [adapter]: `import { Client } from "${GRPC_JS}";\n` }, g1NoGrpcUnderSrc)).toEqual([
        `grpc under src: ${adapter} imports ${GRPC_JS}, and no file under src/ may`,
      ]);
      const route = "src/app/api/stray/route.ts";
      expect(
        await planted({ [route]: `const grpc = require("${GRPC_JS}/build/src/index.js");\n` }, g1NoGrpcUnderSrc),
      ).toEqual([`grpc under src: ${route} imports ${GRPC_JS}, and no file under src/ may`]);
      expect(
        await planted({ [adapter]: `import type { VerifyOptions } from "${GRPC_JS}";\n` }, g1NoGrpcUnderSrc),
      ).toEqual([`grpc under src: ${adapter} imports ${GRPC_JS}, and no file under src/ may`]);
      expect(await planted({ [adapter]: `import { open } from "${SDK_ENTRY}";\n` }, g1NoGrpcUnderSrc)).toEqual([
        `grpc under src: ${adapter} imports ${SDK_ENTRY}, and no file under src/ may`,
      ]);
      expect(await planted({ "scripts/stray.ts": `import { open } from "${SDK_ENTRY}";\n` }, g1NoGrpcUnderSrc)).toEqual(
        [],
      );
    },
    platformTimeoutMs(40_000),
  );

  const COPY = "src/lib/db/providers/keyvalue/third/grpc-client.ts";
  test(
    "G8: an untracked copy naming the package, in a comment too",
    async () => {
      expect(
        await planted({ [COPY]: `export {};\n// import { Client } from '${GRPC_JS}';\n` }, g8NoGrpcJsName),
      ).toEqual([`no third copy, check 1: ${COPY}:2 holds '@grpc/grpc-js'`]);
    },
    platformTimeoutMs(40_000),
  );

  test(
    "G9: the adapter's old credentials function, and a channel option literal",
    async () => {
      const credentialsCopy = [
        "function channelCredentials(tls) {",
        "  if (tls === undefined) return credentials.createInsecure();",
        "  return credentials.createSsl(tls.ca);",
        "}",
        "",
      ].join("\n");
      expect(await planted({ [COPY]: credentialsCopy }, g9NoChannelCode)).toEqual([
        `no third copy, check 2: ${COPY}:1 holds function channelCredentials`,
        `no third copy, check 2: ${COPY}:2 holds createInsecure(`,
        `no third copy, check 2: ${COPY}:3 holds createSsl(`,
      ]);
      expect(
        await planted({ [COPY]: 'export const options = { "grpc.enable_retries": 0 };\n' }, g9NoChannelCode),
      ).toEqual([`no third copy, check 2: ${COPY}:1 holds "grpc.enable_retries"`]);
      const keys = [
        "export const options = {",
        "  'grpc.keepalive_permit_without_calls': 1,",
        '  [`grpc.default_authority`]: "x",',
        '  "grpc-node.max_session_memory": 10,',
        "};",
        "/** Set as `grpc.ssl_target_name_override` in prose. */",
        "",
      ].join("\n");
      expect(await planted({ [COPY]: keys }, g9NoChannelCode)).toEqual([
        `no third copy, check 2: ${COPY}:2 holds 'grpc.keepalive_permit_without_calls'`,
        `no third copy, check 2: ${COPY}:3 holds [\`grpc.default_authority\`]`,
        `no third copy, check 2: ${COPY}:4 holds "grpc-node.max_session_memory"`,
      ]);
      expect(await planted({ [COPY]: "export const call = client.makeUnaryRequest;\n" }, g9NoChannelCode)).toEqual([
        `no third copy, check 2: ${COPY}:1 holds makeUnaryRequest`,
      ]);
    },
    platformTimeoutMs(40_000),
  );

  test(
    "G11: an unanchored pattern, a pattern over nothing, a file held twice",
    async () => {
      const sound: Holdings = { guards: { held: [/^tests\/unit\/db\/grpc\//] } };
      const check = (holdings: Holdings) =>
        inPlantedRepository(HOLDING, (root, env) => g11Registry(root, env, holdings));
      expect(await check(sound)).toEqual([]);
      expect(await check({ guards: { held: [/tests\/unit\/db\/grpc\//] } })).toEqual([
        "the registry: guards holds /tests\\/unit\\/db\\/grpc\\//, which is not anchored with ^",
      ]);
      expect(await check({ ...sound, second: { held: [/^tests\/live\/second-/] } })).toEqual([
        "the registry: second holds /^tests\\/live\\/second-/, which matches no file",
      ]);
      expect(await check({ ...sound, second: { held: [/^tests\/unit\/db\/grpc\/planted\.test\.ts$/] } })).toEqual([
        "the registry: tests/unit/db/grpc/planted.test.ts is held by guards and second",
      ]);
    },
    platformTimeoutMs(40_000),
  );

  test(
    "G14: nothing outside a holding row imports @grpc/grpc-js or @grpc/proto-loader, a provider's descriptor or its generator",
    async () => {
      const rule = "nothing outside a holding row loads gRPC";
      const stray = "tests/helpers/stray.ts";
      expect(await planted({ [stray]: `import { fromJSON } from "${PROTO_LOADER}";\n` }, g14HeldByARow)).toEqual([
        `${rule}: ${stray} imports ${PROTO_LOADER}`,
      ]);
      const script = "scripts/stray.mjs";
      expect(await planted({ [script]: `const grpc = require("${GRPC_JS}");\n` }, g14HeldByARow)).toEqual([
        `${rule}: ${script} imports ${GRPC_JS}`,
      ]);
      const typed = "src/lib/stray.ts";
      expect(await planted({ [typed]: `import type { Client } from "${GRPC_JS}";\n` }, g14HeldByARow)).toEqual([
        `${rule}: ${typed} imports ${GRPC_JS}`,
      ]);
      const descriptor = "./proto/descriptor";
      expect(await planted({ [typed]: `import { D } from "${descriptor}";\n` }, g14HeldByARow)).toEqual([
        `${rule}: ${typed} imports a descriptor, ${descriptor}`,
      ]);
      const generator = "../scripts/generate-third-descriptor.mjs";
      expect(await planted({ [stray]: `import { load } from "${generator}";\n` }, g14HeldByARow)).toEqual([
        `${rule}: ${stray} imports a descriptor generator, ${generator}`,
      ]);
      // A file a row holds is that row's guard's to read: the same import there passes G14.
      const heldFile = "tests/helpers/grpc-stray.ts";
      expect(await planted({ [heldFile]: `import { Client } from "${GRPC_JS}";\n` }, g14HeldByARow)).toEqual([]);
    },
    platformTimeoutMs(40_000),
  );
});
