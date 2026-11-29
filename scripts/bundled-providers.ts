#!/usr/bin/env bun
/**
 * The bundled step: writes Studio's bundled providers directory, the `providers/` a server payload ships beside
 * `server.js` and `seed-assets/` (docs/DISTRIBUTION.md, "Bundled providers directory"). The server reads it from
 * `LIBREDB_BUNDLED_PROVIDERS_DIR` (src/lib/provider-host/providers-dir.ts) and admits its packages before the
 * operator's.
 *
 * Which packages a distribution bundles is distribution data outside core: the list `distribution/bundled-providers.json`
 * (`BUNDLED_LIST`), a JSON object whose one key, `packages`, is an array of repository-relative POSIX paths, each a
 * provider package of the repository (`providerPackageDirectories` in scripts/workspace-packages.mjs), none twice.
 * `bundledProviderPackages(root)` reads it once, a read whose ENOENT is the list's absence, and refuses it by one
 * sentence naming the file and the entry.
 *
 * `buildBundledProviders(options)`:
 * 1. reads the list; a refused list writes nothing;
 * 2. holds the output directory to exist, be a directory, be empty and lie outside the repository's real path, each
 *    failure one sentence, and nothing written;
 * 3. packs the listed packages into it with the pack step (`packProviders`, scripts/providers-pack.ts), which places
 *    each as `<name>/<version>/`; an empty list packs nothing and never calls the pack step, which packs every provider
 *    package of the repository when handed none. Any pack refusal answers every sentence and writes no lock;
 * 4. writes the lock with the lock command's own `main(["--dir", out, "--grants", <grants file>])`
 *    (scripts/providers-lock.ts), so the shipped lock is written exactly as an operator's is, with LibreDB's reviewed
 *    grants in the entries of the packages they key; the lock command prints its own refusal, and a non-zero exit is
 *    one more sentence naming it, the grants file and the key command a reviewed row is keyed from.
 *
 * The reviewed grants are distribution data too: `distribution/provider-grants.json` (`PROVIDER_GRANTS`), a JSON list
 * of grant register package rows, LibreDB's review of each bundled package's grants, keyed by the package's name,
 * version and the digest the pack step gives it (`bun run providers:key -- --dir <its packed directory>` prints it).
 * The lock command reads the file with the grant register's own reader and refuses a row for a package the directory
 * does not hold, or for another version or digest of one, so a stale review fails the step by name instead of shipping
 * a package with no grant.
 *
 * The command answers 0 when nothing was refused and 1 when anything was, every refusal printed on standard error; 2
 * for any command line but `--out <absolute directory>`. It runs under Bun, since the pack step runs each package's
 * build with Bun. Callers: scripts/build-standalone-payload.sh, into the payload's `providers/`,
 * scripts/next-with-seed-assets.mjs, into a directory of its own per checkout run, the bundled-providers stage of
 * each image's Dockerfile, which the runner stage copies to `/app/providers`, and the published library's stage step
 * (`stageLibraryProviders` in scripts/library-providers.ts), which copies it into the library's staging directory.
 *
 * Run: bun scripts/bundled-providers.ts --out <absolute directory>
 */
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { decodeJson } from "../src/lib/provider-host/provider-artifact";
import { main as lockMain } from "./providers-lock";
import { packProviders } from "./providers-pack";
import { providerPackageDirectories } from "./workspace-packages.mjs";

/** The distribution list, relative to the repository's root. */
export const BUNDLED_LIST = "distribution/bundled-providers.json";

/** LibreDB's reviewed grants of the bundled packages, relative to the repository's root. */
export const PROVIDER_GRANTS = "distribution/provider-grants.json";

const USAGE = "Usage: bun scripts/bundled-providers.ts --out <absolute directory>";
const PREFIX = "bundled-providers";

/** The list's answer: the listed package directories, repository-relative, in the list's order, or its refusal. */
type ListRead =
  | { readonly ok: true; readonly packages: readonly string[] }
  | { readonly ok: false; readonly refusal: string };

/** Whether `value` is a JSON object: not null, not an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The provider packages `distribution/bundled-providers.json` under `root` lists; see the module's docblock. */
export function bundledProviderPackages(root: string): ListRead {
  const file = path.join(root, ...BUNDLED_LIST.split("/"));
  const refuse = (why: string): ListRead => ({ ok: false, refusal: `${PREFIX}: ${file}: ${why}` });
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return refuse("the list is missing");
    throw error;
  }
  const decoded = decodeJson(bytes);
  if (decoded === undefined) return refuse("the list is not UTF-8 JSON without a byte order mark");
  const value = decoded.value;
  if (!isObject(value)) return refuse("the list is not a JSON object");
  const extra = Object.keys(value).find((key) => key !== "packages");
  if (extra !== undefined)
    return refuse(`the list has the key ${JSON.stringify(extra)}, and its only key is "packages"`);
  const entries = value.packages;
  if (!Array.isArray(entries)) return refuse('the list\'s "packages" is not an array');
  const providers = new Set<string>(providerPackageDirectories(root));
  const packages: string[] = [];
  for (const [index, entry] of entries.entries()) {
    if (typeof entry !== "string") return refuse(`the entry packages[${index}] is not a string`);
    if (!providers.has(entry)) {
      return refuse(`the entry ${JSON.stringify(entry)} is not a provider package of the repository`);
    }
    if (packages.includes(entry)) return refuse(`the entry ${JSON.stringify(entry)} is listed twice`);
    packages.push(entry);
  }
  return { ok: true, packages };
}

/** What the bundled step needs: the pack step's own options but the package directories, which the list names. */
export interface BundledOptions {
  /** The repository's real path: its list names the packages, and nothing is written inside it. */
  readonly repositoryRoot: string;
  /** An existing empty directory outside the repository: the bundled providers directory to write. */
  readonly out: string;
  /** An existing directory outside the repository, where the pack step makes each package's temporary directory. */
  readonly temporaryRoot: string;
  /** The caller's environment, handed to the pack step. */
  readonly environment: Readonly<Record<string, string | undefined>>;
}

/** Whether `inner` is `outer` or lies inside it; both are real paths. */
function liesInside(inner: string, outer: string): boolean {
  const relative = path.relative(outer, inner);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** The real path of the output directory `out`, which must exist, be an empty directory and lie outside the repository. */
function outputDirectory(out: string, repositoryRoot: string): { real: string } | string {
  const refuse = (why: string): string => `${PREFIX}: ${out}: the output directory ${why}`;
  let real: string;
  try {
    real = fs.realpathSync.native(out);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return refuse("does not exist");
  }
  if (!fs.statSync(real).isDirectory()) return refuse("is not a directory");
  if (fs.readdirSync(real).length > 0) return refuse("is not empty");
  if (liesInside(real, repositoryRoot)) return refuse(`lies inside the repository ${repositoryRoot}`);
  return { real };
}

/** Packs and locks the listed packages into `options.out`; see the module's docblock. */
export function buildBundledProviders(options: BundledOptions): { readonly refusals: readonly string[] } {
  const listed = bundledProviderPackages(options.repositoryRoot);
  if (!listed.ok) return { refusals: [listed.refusal] };
  const out = outputDirectory(options.out, options.repositoryRoot);
  if (typeof out === "string") return { refusals: [out] };
  if (listed.packages.length > 0) {
    const { refusals } = packProviders({
      repositoryRoot: options.repositoryRoot,
      out: out.real,
      packageDirectories: listed.packages.map((directory) =>
        path.join(options.repositoryRoot, ...directory.split("/")),
      ),
      temporaryRoot: options.temporaryRoot,
      environment: options.environment,
    });
    if (refusals.length > 0) return { refusals };
  }
  const grants = path.join(options.repositoryRoot, ...PROVIDER_GRANTS.split("/"));
  const locked = lockMain(["--dir", out.real, "--grants", grants]);
  if (locked !== 0) {
    return {
      refusals: [
        `${PREFIX}: ${out.real}: the lock command exited with ${locked}; the reviewed grants of ${grants} are keyed by each package's pack, as \`bun run providers:key -- --dir <its directory under ${out.real}>\` prints them`,
      ],
    };
  }
  return { refusals: [] };
}

export function main(argv: readonly string[]): number {
  const [flag, out, ...rest] = argv;
  if (flag !== "--out" || out === undefined || rest.length > 0 || !path.isAbsolute(out)) {
    console.error(USAGE);
    return 2;
  }
  const { refusals } = buildBundledProviders({
    repositoryRoot: fs.realpathSync.native(path.resolve(import.meta.dir, "..")),
    out,
    temporaryRoot: fs.realpathSync.native(os.tmpdir()),
    environment: process.env,
  });
  for (const refusal of refusals) console.error(refusal);
  return refusals.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
