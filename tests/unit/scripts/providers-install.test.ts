/**
 * The provider installer (scripts/providers-install.ts): a provider set is read, the catalog it pins and the registry's
 * newest catalog are fetched and verified, each package is fetched, verified and judged by every rule, and only a set
 * with no refusal is extracted, locked, admitted in a throwaway child and renamed into `--out`. Exit 0 written, 1
 * refused with every refusal printed as `<rule-id>: <subject>: <sentence>`, 2 usage, 3 a registry read failed.
 *
 * Every case runs offline: the registry is tests/helpers/provider-install-registry.ts, the recorded responses of redis,
 * opcua and db2 and a catalog package built from the recorded catalog documents. The four checks run for real on every
 * recorded package, the published catalog 1.1.0 among them; a package built here is signed by a key the helper generates
 * and its provenance check answers for it. The child admission is the real one (scripts/providers-admit.ts, run under
 * this process's runtime) wherever a set reaches it, and a planted program where a case needs its refusal or its
 * failure. The bundled providers directory is a fixture one, locked by Studio's own serializer, so redis is not in it.
 */
import { afterAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { forgetServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { admitProvidersAtBoot } from "@/lib/provider-host/boot";
import { forgetProviderPackageStates, providerPackageStates } from "@/lib/provider-host/package-states";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { CATALOG_PACKAGE } from "@/lib/provider-install/package-rules";
import { PACK_FILE_CAP, packText, type ProviderPack, readPack } from "@/lib/provider-install/pack";
import {
  type CatalogReport,
  type InstallReport,
  readCatalogReport,
  readInstallReport,
} from "@/lib/provider-install/report";
import { stagingDirectory } from "@/lib/provider-install/staging";
import { readProviderTarball } from "@/lib/provider-install/tarball";
import { PINNED_NPM_KEYS, verifyProvenance } from "@/lib/provider-install/verify";
import {
  ADMISSION_TIMEOUT_MS,
  catalog,
  defaultChannel,
  type InstallChannel,
  install,
  installArguments,
  type RegistryFetch,
  RegistryReadError,
  registryFetch,
  USAGE,
} from "../../../scripts/providers-install";
import { packageRow } from "../../helpers/package-catalog";
import { type SessionPackage, sessionPackageFiles } from "../../helpers/package-session-fixture";
import { platformTimeoutMs } from "../../helpers/platform-timeout";
import { lockEntryOf, removeScratch, scratchDirectory, writeLock } from "../../helpers/provider-artifacts";
import {
  attestationsUrl,
  type CatalogVersion,
  catalogVersion,
  FIXTURES,
  integrityOf,
  packageVersion,
  RECORDED_CATALOG,
  registryResponses,
  serve,
  TEST_REGISTRY_KEY,
  tarballUrl,
} from "../../helpers/provider-install-registry";
import { assertOwnExit } from "../../helpers/spawn-outcome";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const ADMIT_PROGRAM = path.join(REPOSITORY_ROOT, "scripts", "providers-admit.ts");
const TRUSTED_ROOT = path.join(REPOSITORY_ROOT, "src", "lib", "provider-install", "sigstore-trusted-root.json");
const REDIS = "@libredb/provider-redis";

const scratch = fs.realpathSync.native(scratchDirectory("libredb-providers-install-test-"));
let counter = 0;

/** Many tests here wait for the real admission child, which may run for `ADMISSION_TIMEOUT_MS`: the bound is above it. */
setDefaultTimeout(platformTimeoutMs(60_000));

afterAll(() => {
  removeScratch(scratch);
});

function fresh(label: string): string {
  counter += 1;
  return path.join(scratch, `${label}-${counter}`);
}

/**
 * A providers directory holding `packages` at 1.0.0, locked by Studio's own serializer, since a case here gives a made
 * package an engine id the lock command keeps for the package that has it.
 */
function lockedDirectory(packages: readonly SessionPackage[]): string {
  const providers = fresh("bundled");
  fs.mkdirSync(providers);
  for (const pkg of packages) {
    const files = {
      "package.json": `${JSON.stringify({ name: pkg.name, version: "1.0.0", type: "module" })}\n`,
      ...sessionPackageFiles(pkg),
    };
    for (const [file, text] of Object.entries(files)) {
      const into = path.join(providers, ...pkg.name.split("/"), "1.0.0", ...file.split("/"));
      fs.mkdirSync(path.dirname(into), { recursive: true });
      fs.writeFileSync(into, text);
    }
  }
  writeLock(
    providers,
    packages.map(({ name, engine }) => lockEntryOf(providers, { name, version: "1.0.0", engines: [engine] })),
  );
  return providers;
}

const BUNDLED = lockedDirectory([{ name: "@libredb/provider-shipped", engine: "acmeshipped" }]);

const CATALOG_1_3_0 = catalogVersion("1.3.0");
const CATALOG_1_3_1 = catalogVersion("1.3.1");

/** The integrity of a recorded provider version, read from its tarball. */
/** The base64 of the `libredb-provider.json` the recorded tarball of `engine` at `version` holds. */
function recordedManifest(engine: string, version: string): string {
  const read = readProviderTarball(fs.readFileSync(path.join(FIXTURES, `provider-${engine}-${version}.tgz`)));
  if (!read.ok) throw new Error("the recorded tarball is refused");
  const entry = read.entries.find((candidate) => candidate.path === "libredb-provider.json");
  if (entry === undefined || entry.kind !== "file") throw new Error("the recorded tarball holds no manifest");
  return Buffer.from(entry.bytes).toString("base64");
}

function recordedIntegrity(engine: string, version: string): string {
  return integrityOf(fs.readFileSync(path.join(FIXTURES, `provider-${engine}-${version}.tgz`)));
}

interface SetPackage {
  readonly name: string;
  readonly version: string;
  readonly integrity?: string;
  readonly downgrade?: boolean;
}

/** Writes a set pinning `catalog` and holding `packages`, each at its recorded integrity unless given. */
function writeSet(packages: readonly SetPackage[], catalog: CatalogVersion = CATALOG_1_3_0): string {
  const file = `${fresh("set")}.json`;
  const document = {
    schema: "libredb.provider-set/1",
    catalog: { version: catalog.version, integrity: catalog.integrity },
    packages: packages.map(({ name, version, integrity, downgrade }) => ({
      name,
      version,
      integrity: integrity ?? recordedIntegrity(name.slice("@libredb/provider-".length), version),
      ...(downgrade === undefined ? {} : { downgrade }),
    })),
  };
  fs.writeFileSync(file, JSON.stringify(document));
  return file;
}

/** A channel over the offline registry: `responses` by URL, every URL read recorded in `reads`. */
function channel(
  options: {
    responses?: Map<string, Uint8Array>;
    bundled?: string | undefined;
    admitProgram?: string;
    admissionTimeoutMs?: number;
    failing?: string;
    verifiedCatalogs?: readonly string[];
    built?: readonly string[];
    fetch?: RegistryFetch;
  } = {},
): InstallChannel & { readonly reads: string[] } {
  const responses = options.responses ?? registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.0");
  const reads: string[] = [];
  const verifiedCatalogs = options.verifiedCatalogs ?? [];
  return {
    reads,
    bundled: "bundled" in options ? options.bundled : BUNDLED,
    admitProgram: options.admitProgram ?? ADMIT_PROGRAM,
    admissionTimeoutMs: options.admissionTimeoutMs ?? ADMISSION_TIMEOUT_MS,
    keys: [...PINNED_NPM_KEYS, TEST_REGISTRY_KEY],
    // A package built here has no provenance: its check passes for a catalog unless the case names the version in
    // `verifiedCatalogs`, whose provenance is then checked for real, and for a provider package named in `built`.
    provenance: (id, integrity, attestations, trust) =>
      options.built?.includes(id.name) || (id.name === CATALOG_PACKAGE && !verifiedCatalogs.includes(id.version))
        ? null
        : verifyProvenance(id, integrity, attestations, trust),
    fetch: async (url, byteLimit, signal) => {
      reads.push(url);
      if (url === options.failing) throw new RegistryReadError(url, "the connection was reset");
      if (options.fetch !== undefined) return options.fetch(url, byteLimit, signal);
      const bytes = responses.get(url);
      if (bytes === undefined) throw new RegistryReadError(url, "the registry answered 404");
      return bytes.subarray(0, byteLimit + 1);
    },
  };
}

/** Runs the installer; answers its exit code and every line it printed on standard output and standard error. */
async function run(
  argv: readonly string[],
  over: InstallChannel = channel(),
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const spies = [
    spyOn(console, "log").mockImplementation((line: unknown) => {
      out.push(String(line));
    }),
    spyOn(console, "error").mockImplementation((line: unknown) => {
      err.push(String(line));
    }),
  ];
  try {
    return { code: await install(argv, over), out, err };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

/** The entries of `parent` that name a staging directory or `--out`. */
function leftovers(parent: string): string[] {
  return fs.readdirSync(parent).filter((name) => name.startsWith(".providers-install."));
}

describe("the command line", () => {
  test("each flag once, absolute, as --flag <value> or --flag=<value>; anything else is the usage, exit 2", async () => {
    const set = "/s.json";
    expect(installArguments(["--set", set, "--out=/o"])).toEqual({
      set,
      out: "/o",
      grants: null,
      previous: null,
      trustedRoot: null,
      ownedOut: false,
      trial: false,
      report: null,
      from: null,
      offline: false,
      keep: null,
      registrySeconds: null,
    });
    expect(
      installArguments([
        "--previous=/p",
        "--grants",
        "/g",
        "--sigstore-trusted-root",
        "/t",
        "--out",
        "/o",
        "--set",
        set,
        "--owned-out",
        "--trial",
        "--report=/r.json",
        "--offline",
        "--from=/p.json",
        "--keep",
        "/k.json",
        "--registry-seconds",
        "600",
      ]),
    ).toEqual({
      set,
      out: "/o",
      grants: "/g",
      previous: "/p",
      trustedRoot: "/t",
      ownedOut: true,
      trial: true,
      report: "/r.json",
      from: "/p.json",
      offline: true,
      keep: "/k.json",
      registrySeconds: 600,
    });
    expect(installArguments(["--set", set, "--out", "/o", "--registry-seconds=1"])?.registrySeconds).toBe(1);
    for (const argv of [
      [],
      ["--set", set],
      ["--out", "/o"],
      ["--set", "s.json", "--out", "/o"],
      ["--set", set, "--out", "/o", "--set", set],
      ["--set", set, "--out"],
      ["--set", set, "--out", "/o", "--dir", "/d"],
      ["--set", set, "--out", "/o", "--owned-out", "--owned-out"],
      ["--set", set, "--out", "/o", "--owned-out=/o"],
      ["--set", set, "--out", "/o", "--trial", "--trial"],
      ["--set", set, "--out", "/o", "--trial=yes"],
      ["--set", set, "--out", "/o", "--report", "r.json"],
      ["--set", set, "--out", "/o", "--report"],
      ["--set", set, "--out", "/o", "--offline"],
      ["--set", set, "--out", "/o", "--from", "/p", "--offline", "--offline"],
      ["--set", set, "--out", "/o", "--from", "p.json"],
      ["--set", set, "--out", "/o", "--keep", "k.json"],
      ["--set", set, "--out", "/o", "--keep", "/k", "--keep", "/k"],
      ...["0", "601", "1000", "01", "1.5", "-1", "1e2", "", "/1", "60s"].map((seconds) => [
        "--set",
        set,
        "--out",
        "/o",
        `--registry-seconds=${seconds}`,
      ]),
      ["--set", set, "--out", "/o", "--registry-seconds"],
      ["--set", set, "--out", "/o", "--no-admission"],
    ]) {
      expect([argv, installArguments(argv)]).toEqual([argv, null]);
    }
    const usage = await run(["--set", set]);
    expect(usage).toEqual({ code: 2, out: [], err: [USAGE] });
  });

  test("a checkout runs the installer as bun run providers:install, which prints the usage for any other command line", () => {
    const run = Bun.spawnSync([process.execPath, "run", "--silent", "providers:install", "--", "--set", "s.json"], {
      cwd: REPOSITORY_ROOT,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    assertOwnExit(run, "the installer's command line");
    expect([run.exitCode, run.stdout.toString(), run.stderr.toString()]).toEqual([2, "", `${USAGE}\n`]);
  }, 60_000);

  test("the usage lists both subcommands of every channel", () => {
    expect(USAGE).toContain("libredb-studio providers lock --dir <absolute directory>");
    expect(USAGE).toContain(
      "libredb-studio providers install --set <absolute file> --out <absolute directory> [--grants <absolute file>] [--previous <absolute directory>] [--sigstore-trusted-root <absolute file>] [--owned-out] [--trial] [--report <absolute file>] [--from <absolute file>] [--offline] [--keep <absolute file>] [--registry-seconds <seconds>]",
    );
    expect(USAGE).toContain(
      "libredb-studio providers catalog --report <absolute file> [--sigstore-trusted-root <absolute file>] [--from <absolute file>] [--offline] [--keep <absolute file>] [--registry-seconds <seconds>]",
    );
    expect(USAGE).toContain("bun run providers:install --");
    expect(USAGE).toContain("bun run providers:catalog --");
  });

  test("an unset or relative bundled providers directory, a set file it cannot read and a trusted root that is not JSON stop with exit 2", async () => {
    const set = writeSet([{ name: REDIS, version: "0.1.4" }]);
    const out = fresh("out");
    for (const bundled of [undefined, "", "relative/providers"]) {
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(["--set", set, "--out", out], channel({ bundled }));
      expect(result.code).toBe(2);
      expect(result.err).toEqual([
        "providers:install: LIBREDB_BUNDLED_PROVIDERS_DIR does not name an absolute directory; it names Studio's bundled providers directory, which the installed packages are checked against",
      ]);
    }
    const missing = path.join(scratch, "no-such-set.json");
    expect((await run(["--set", missing, "--out", out])).err).toEqual([
      `providers:install: ${missing}: the set file cannot be read (ENOENT)`,
    ]);
    const notJson = `${fresh("root")}.json`;
    fs.writeFileSync(notJson, "{");
    const root = await run(["--set", set, "--out", out, "--sigstore-trusted-root", notJson]);
    expect(root).toEqual({
      code: 2,
      out: [],
      err: [`providers:install: ${notJson}: the Sigstore trusted root is not JSON`],
    });
    const absent = await run(["--set", set, "--out", out, "--sigstore-trusted-root", missing]);
    expect(absent.err).toEqual([`providers:install: ${missing}: the Sigstore trusted root cannot be read (ENOENT)`]);
  });

  test("a trusted root that is not a trusted root document stops with exit 2 naming the file, before anything is fetched", async () => {
    const set = writeSet([{ name: REDIS, version: "0.1.4" }]);
    const pinned = JSON.parse(fs.readFileSync(TRUSTED_ROOT, "utf8"));
    const cases: [unknown, string][] = [
      [[], "it is not a JSON object"],
      ["x", "it is not a JSON object"],
      [{}, `its mediaType is not ${pinned.mediaType}`],
      [{ tlogs: 5 }, `its mediaType is not ${pinned.mediaType}`],
      [{ ...pinned, tlogs: 5 }, "its tlogs is not a list of at least one object"],
      [{ ...pinned, ctlogs: [] }, "its ctlogs is not a list of at least one object"],
      [{ ...pinned, certificateAuthorities: ["x"] }, "its certificateAuthorities is not a list of at least one object"],
      [{ ...pinned, timestampAuthorities: {} }, "its timestampAuthorities is not a list of objects"],
    ];
    for (const [document, reason] of cases) {
      const root = `${fresh("root")}.json`;
      fs.writeFileSync(root, JSON.stringify(document));
      const over = channel();
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(["--set", set, "--out", fresh("out"), "--sigstore-trusted-root", root], over);
      expect([document, result]).toEqual([
        document,
        { code: 2, out: [], err: [`providers:install: ${root}: the Sigstore trusted root is refused: ${reason}`] },
      ]);
      expect(over.reads).toEqual([]);
    }
  });

  test("a grants file the lock would refuse is refused before anything is fetched, and nothing is written", async () => {
    const set = writeSet([{ name: REDIS, version: "0.1.4" }]);
    const missing = path.join(scratch, "no-such-grants.json");
    const notJson = `${fresh("grants")}.json`;
    fs.writeFileSync(notJson, "[");
    const legacy = `${fresh("grants")}.json`;
    fs.writeFileSync(legacy, JSON.stringify([{ legacy: true }]));
    for (const [grants, sentence] of [
      [missing, "the grants file does not exist"],
      [scratch, "the grants file cannot be read (EISDIR)"],
      [notJson, "the grants file is not JSON"],
      [legacy, "row 0 is a legacy row, and a grants file holds package rows alone"],
    ] as const) {
      const over = channel();
      const out = fresh("out");
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(["--set", set, "--out", out, "--grants", grants], over);
      expect(result).toEqual({
        code: 1,
        out: [],
        err: [`install-grants: ${grants}: ${sentence}`, "providers:install wrote nothing to --out"],
      });
      expect(over.reads).toEqual([]);
      expect(fs.existsSync(out)).toBe(false);
    }
    expect(leftovers(scratch)).toEqual([]);
  });

  test("a bundled providers directory without a readable lock is Studio's own fault, raised with its stack", async () => {
    const empty = fresh("bundled-empty");
    fs.mkdirSync(empty);
    const over = channel({ bundled: empty });
    await expect(
      run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")], over),
    ).rejects.toThrow(
      `the bundled providers directory's lock is refused: PROVIDER_LOCK_INVALID: ${path.join(empty, "providers.lock.json")}: the lock does not exist`,
    );
    expect(over.reads).toEqual([]);
  });

  test("a set the reader refuses is refused by rule and pointer before anything is fetched", async () => {
    const set = `${fresh("set")}.json`;
    fs.writeFileSync(
      set,
      JSON.stringify({ schema: "libredb.provider-set/1", catalog: {}, packages: [{ name: "left-pad" }] }),
    );
    const over = channel();
    const result = await run(["--set", set, "--out", fresh("out")], over);
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      `set-shape: ${set}: /catalog/version is missing-key`,
      `set-shape: ${set}: /catalog/integrity is missing-key`,
      `set-shape: ${set}: /packages/0/version is missing-key`,
      `set-shape: ${set}: /packages/0/integrity is missing-key`,
      `install-scope: ${set}: /packages/0/name is outside-scope`,
      "providers:install wrote nothing to --out",
    ]);
    expect(over.reads).toEqual([]);
  });
});

describe("a set that is installed", () => {
  test("redis 0.1.4 is verified, extracted, locked as a registry entry, admitted and renamed into --out: exit 0", async () => {
    const set = writeSet([{ name: REDIS, version: "0.1.4" }]);
    const out = fresh("out");
    const result = await run(["--set", set, `--out=${out}`, "--sigstore-trusted-root", TRUSTED_ROOT]);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const lock = JSON.parse(fs.readFileSync(path.join(out, "providers.lock.json"), "utf8"));
    expect(lock.entries.map((entry: Record<string, unknown>) => [entry.name, entry.version, entry.source])).toEqual([
      [REDIS, "0.1.4", "registry"],
    ]);
    expect(lock.entries[0].integrity).toBe(recordedIntegrity("redis", "0.1.4"));
    expect(fs.existsSync(path.join(out, ...REDIS.split("/"), "0.1.4", "libredb-provider.json"))).toBe(true);
    const canonical = JSON.stringify(canonicalSet(JSON.parse(fs.readFileSync(set, "utf8"))));
    const digest = createHash("sha256").update(canonical).digest("hex");
    expect(result.out.slice(-3)).toEqual([
      `Set digest sha256:${digest}`,
      `Wrote ${out}`,
      `${REDIS} 0.1.4 ${recordedIntegrity("redis", "0.1.4")}`,
    ]);
    expect(leftovers(scratch)).toEqual([]);
  });

  test("an older version is refused against --previous unless the set confirms the downgrade", async () => {
    const previous = fresh("previous");
    expect((await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", previous])).code).toBe(0);
    const out = fresh("out");
    const refused = await run([
      "--set",
      writeSet([{ name: REDIS, version: "0.1.1" }]),
      "--out",
      out,
      "--previous",
      previous,
    ]);
    expect(refused.code).toBe(1);
    expect(refused.err).toEqual([
      `install-downgrade: ${REDIS}@0.1.1: the directory it replaces holds 0.1.4; set "downgrade": true on this package to install an older version`,
      "providers:install wrote nothing to --out",
    ]);
    expect(fs.existsSync(out)).toBe(false);
    const confirmed = await run([
      "--set",
      writeSet([{ name: REDIS, version: "0.1.1", downgrade: true }]),
      "--out",
      out,
      "--previous",
      previous,
    ]);
    expect(confirmed.err).toEqual([]);
    expect(confirmed.code).toBe(0);
  });
});

/** The set document with its keys sorted at every level, the form its digest is taken over. */
function canonicalSet(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSet);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalSet((value as Record<string, unknown>)[key])]),
  );
}

describe("an owned --out, which only this installer writes", () => {
  test("with --owned-out an earlier run's --out and its staging leftover are removed, each named, and the set is installed in their place", async () => {
    const parent = fresh("owned");
    const out = path.join(parent, "set-a");
    fs.mkdirSync(path.join(out, "stale"), { recursive: true });
    fs.writeFileSync(path.join(out, "stale", "file"), "");
    const leftover = path.join(parent, ".providers-install.set-a.4242.tmp");
    fs.mkdirSync(leftover);
    const neighbours = [".providers-install.set-b.4242.tmp", "set-b"];
    for (const name of neighbours) fs.mkdirSync(path.join(parent, name));
    const result = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out, "--owned-out"]);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual([
      `providers:install: --owned-out removed ${out}, the --out of an earlier run (directory)`,
      `providers:install: --owned-out removed ${leftover}, a staging directory an earlier run left (directory)`,
    ]);
    expect(fs.existsSync(path.join(out, "stale"))).toBe(false);
    expect(fs.existsSync(path.join(out, "providers.lock.json"))).toBe(true);
    expect(fs.readdirSync(parent).sort()).toEqual([...neighbours, "set-a"].sort());
  });

  test("only an --out that is not owned is flushed to its storage", async () => {
    const flushed = async (flags: readonly string[]) => {
      const fsync = spyOn(fs, "fsyncSync");
      try {
        const argv = ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("owned"), ...flags];
        expect((await run(argv)).code).toBe(0);
        return fsync.mock.calls.length > 0;
      } finally {
        fsync.mockRestore();
      }
    };
    expect([await flushed([]), await flushed(["--owned-out"])]).toEqual([true, false]);
  });

  test("without --owned-out the same --out and leftover are each refused, and both are kept", async () => {
    const parent = fresh("owned");
    const out = path.join(parent, "set-a");
    fs.mkdirSync(out, { recursive: true });
    const kept = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out]);
    expect(kept.err).toEqual([
      `install-output: ${out}: --out exists, and the installer writes only a directory that does not`,
      "providers:install wrote nothing to --out",
    ]);
    fs.rmdirSync(out);
    const leftover = path.join(parent, ".providers-install.set-a.4242.tmp");
    fs.mkdirSync(leftover);
    const refused = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out]);
    expect(refused.err).toEqual([
      `install-output: ${leftover}: an earlier run left this staging directory of --out; remove it once no install is writing the parent`,
      "providers:install wrote nothing to --out",
    ]);
    expect(fs.readdirSync(parent)).toEqual([".providers-install.set-a.4242.tmp"]);
  });

  test("a removal that fails is raised, and nothing is fetched", async () => {
    const parent = fresh("owned");
    const out = path.join(parent, "set-a");
    fs.mkdirSync(out, { recursive: true });
    const over = channel();
    const rm = spyOn(fs, "rmSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("planted EBUSY"), { code: "EBUSY" });
    });
    try {
      await expect(
        run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out, "--owned-out"], over),
      ).rejects.toThrow("planted EBUSY");
    } finally {
      rm.mockRestore();
    }
    expect(over.reads).toEqual([]);
    expect(fs.readdirSync(parent)).toEqual(["set-a"]);
  });
});

describe("a set that is refused writes nothing", () => {
  test("a native package, a state directory and a placeholder version are each refused by their named rules, together", async () => {
    const set = writeSet([
      { name: "@libredb/provider-db2", version: "0.1.4" },
      { name: "@libredb/provider-opcua", version: "0.1.4" },
      { name: REDIS, version: "0.0.0-stage" },
    ]);
    const out = fresh("out");
    const result = await run(["--set", set, "--out", out]);
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      "install-dependencies: @libredb/provider-db2@0.1.4: its package.json states optionalDependencies, and an installed package may depend on nothing",
      "install-native: @libredb/provider-db2@0.1.4: its manifest declares a native addon (runtime.native), and only a bundled package may carry one",
      "install-native: @libredb/provider-db2@0.1.4: the catalog @libredb/provider-catalog@1.3.0 states a native addon for this version",
      "install-state-directory: @libredb/provider-opcua@0.1.4: its manifest states a state directory (runtime.stateDirectory), which a package served from outside the distribution cannot be given",
      "install-state-directory: @libredb/provider-opcua@0.1.4: the catalog @libredb/provider-catalog@1.3.0 states a state directory for this version",
      `install-not-in-catalog: ${REDIS}@0.0.0-stage: the catalog @libredb/provider-catalog@1.3.0 holds no row for this version`,
      `install-provenance: ${REDIS}@0.0.0-stage: the registry lists no attestations for this version`,
      `install-trusted-publisher: ${REDIS}@0.0.0-stage: the registry states no GitHub trusted publisher for this version (_npmUser.trustedPublisher.id is undefined)`,
      "providers:install wrote nothing to --out",
    ]);
    expect(fs.existsSync(out)).toBe(false);
    expect(leftovers(scratch)).toEqual([]);
  });

  test("a tampered tarball is refused by its integrity, and a version without a trusted publisher by that rule", async () => {
    const responses = registryResponses([CATALOG_1_3_0], "1.3.0");
    responses.set(
      tarballUrl(REDIS, "0.1.4"),
      fs.readFileSync(path.join(FIXTURES, "tampered-provider-redis-0.1.4.tgz")),
    );
    const tampered = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")],
      channel({ responses }),
    );
    expect(tampered.code).toBe(1);
    expect(tampered.err[0]).toStartWith(`install-integrity: ${REDIS}@0.1.4: the tarball's sha512 is sha512-`);
    expect(tampered.err.slice(1)).toEqual(["providers:install wrote nothing to --out"]);
    const unpublished = await run(["--set", writeSet([{ name: REDIS, version: "0.1.0" }]), "--out", fresh("out")]);
    expect(unpublished.err).toEqual([
      `install-trusted-publisher: ${REDIS}@0.1.0: the registry states no GitHub trusted publisher for this version (_npmUser.trustedPublisher.id is undefined)`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("a tarball over the size cap is refused by size and not verified", async () => {
    const responses = registryResponses([CATALOG_1_3_0], "1.3.0");
    responses.set(tarballUrl(REDIS, "0.1.4"), new Uint8Array(8 * 1024 * 1024 + 1));
    const result = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")],
      channel({ responses }),
    );
    expect(result.err).toEqual([
      `install-size: ${REDIS}@0.1.4: its tarball is over the ${8 * 1024 * 1024} bytes an installed package may have`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("a version the newest catalog withdraws is refused, and a pinned catalog newer than the newest is a rollback", async () => {
    const withdrawn = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.1" }]), "--out", fresh("out")],
      channel({ responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.1") }),
    );
    expect(withdrawn.err).toEqual([
      `install-withdrawn: ${REDIS}@0.1.1: the catalog @libredb/provider-catalog@1.3.1 withdraws this version: superseded by 0.1.4 (advisory none)`,
      "providers:install wrote nothing to --out",
    ]);
    const rollback = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }], CATALOG_1_3_1), "--out", fresh("out")],
      channel({ responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.0") }),
    );
    expect(rollback.err).toEqual([
      `install-catalog-rollback: ${CATALOG_PACKAGE}@1.3.1: its sequence 15 is above the sequence 14 of the registry's newest catalog 1.3.0`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("a catalog that fails its verification, holds no catalog.json or one the reader refuses is refused, and no package is judged against it", async () => {
    const wrongPin = { ...CATALOG_1_3_0, integrity: CATALOG_1_3_1.integrity };
    const pin = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }], wrongPin), "--out", fresh("out")]);
    // The registry signs its own integrity, not the set's, so the signature check refuses the wrong pin too.
    expect(pin.err).toHaveLength(3);
    expect(pin.err[0]).toStartWith(`install-integrity: ${CATALOG_PACKAGE}@1.3.0: the tarball's sha512 is`);
    expect(pin.err[1]).toStartWith(`install-registry-signature: ${CATALOG_PACKAGE}@1.3.0: signature 0 by key`);
    expect(pin.err[2]).toBe("providers:install wrote nothing to --out");
    const empty = catalogVersion("1.3.0", "");
    const noFile = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }], empty), "--out", fresh("out")],
      channel({ responses: registryResponses([empty], "1.3.0") }),
    );
    expect(noFile.err).toEqual([
      `catalog-shape: ${CATALOG_PACKAGE}@1.3.0: the catalog package holds no catalog.json`,
      "providers:install wrote nothing to --out",
    ]);
    const shapeless = catalogVersion("1.3.0", '{"schema":"libredb.provider-catalog/1","sequence":0,"packages":{}}');
    const shape = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }], shapeless), "--out", fresh("out")],
      channel({ responses: registryResponses([shapeless], "1.3.0") }),
    );
    expect(shape.err).toEqual([
      `catalog-shape: ${CATALOG_PACKAGE}@1.3.0: /sequence is out-of-range`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("a pinned or newest catalog whose provenance, signature or trusted publisher fails is refused by that rule, and nothing is written", async () => {
    /** The responses with the catalog packument's entry of `version` changed by `change`. */
    const changed = (latest: string, version: string, change: (entry: Record<string, unknown>) => void) => {
      const responses = registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], latest);
      const packument = JSON.parse(new TextDecoder().decode(responses.get(packumentOf(CATALOG_PACKAGE))));
      change(packument.versions[version]);
      responses.set(packumentOf(CATALOG_PACKAGE), new TextEncoder().encode(JSON.stringify(packument)));
      return responses;
    };
    const unsigned = (entry: Record<string, unknown>) => {
      (entry.dist as { signatures: unknown }).signatures = [];
    };
    const unpublished = (entry: Record<string, unknown>) => {
      entry._npmUser = { name: "a maintainer" };
    };
    const cases: [string, Parameters<typeof channel>[0], string][] = [
      [
        "1.3.0",
        { verifiedCatalogs: ["1.3.0"] },
        "install-provenance: @libredb/provider-catalog@1.3.0: the registry lists no attestations for this version",
      ],
      [
        "1.3.1",
        { verifiedCatalogs: ["1.3.1"], responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.1") },
        "install-provenance: @libredb/provider-catalog@1.3.1: the registry lists no attestations for this version",
      ],
      [
        "1.3.0",
        { responses: changed("1.3.0", "1.3.0", unsigned) },
        "install-registry-signature: @libredb/provider-catalog@1.3.0: ",
      ],
      [
        "1.3.1",
        { responses: changed("1.3.1", "1.3.1", unsigned) },
        "install-registry-signature: @libredb/provider-catalog@1.3.1: ",
      ],
      [
        "1.3.0",
        { responses: changed("1.3.0", "1.3.0", unpublished) },
        "install-trusted-publisher: @libredb/provider-catalog@1.3.0: the registry states no GitHub trusted publisher for this version (_npmUser.trustedPublisher.id is undefined)",
      ],
      [
        "1.3.1",
        { responses: changed("1.3.1", "1.3.1", unpublished) },
        "install-trusted-publisher: @libredb/provider-catalog@1.3.1: the registry states no GitHub trusted publisher for this version (_npmUser.trustedPublisher.id is undefined)",
      ],
    ];
    for (const [version, options, line] of cases) {
      const out = fresh("out");
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(
        ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out],
        channel(options),
      );
      expect([version, result.code, result.err.length, result.err[0]?.startsWith(line), result.err.at(-1)]).toEqual([
        version,
        1,
        2,
        true,
        "providers:install wrote nothing to --out",
      ]);
      expect(fs.existsSync(out)).toBe(false);
    }
    expect(leftovers(scratch)).toEqual([]);
  });

  test("a newest catalog that fails its verification or names no latest version is refused", async () => {
    const responses = registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.1");
    responses.set(tarballUrl(CATALOG_PACKAGE, "1.3.1"), CATALOG_1_3_0.tarball);
    const newest = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")],
      channel({ responses }),
    );
    expect(newest.err[0]).toStartWith(`install-integrity: ${CATALOG_PACKAGE}@1.3.1: the tarball's sha512 is`);
    const untagged = registryResponses([CATALOG_1_3_0], "1.3.0");
    const packument = JSON.parse(new TextDecoder().decode(untagged.get(packumentOf(CATALOG_PACKAGE))));
    packument["dist-tags"] = {};
    untagged.set(packumentOf(CATALOG_PACKAGE), new TextEncoder().encode(JSON.stringify(packument)));
    const latest = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")],
      channel({ responses: untagged }),
    );
    expect(latest.err).toEqual([
      `install-catalog-rollback: ${CATALOG_PACKAGE}@1.3.0: the registry names no latest version of the catalog, so its newest withdrawals cannot be read`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("an engine id a bundled package of another name serves is refused", async () => {
    const engine = lockedDirectory([{ name: "@libredb/provider-keyvalue", engine: "redis" }]);
    const byEngine = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")],
      channel({ bundled: engine }),
    );
    expect(byEngine.err).toEqual([
      `install-bundled-engine: ${REDIS}@0.1.4: the bundled package @libredb/provider-keyvalue serves its engine id redis`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("an --out that exists, a missing parent and a --previous without a readable lock are refused", async () => {
    const out = fresh("out");
    fs.mkdirSync(out);
    const previous = fresh("previous");
    fs.mkdirSync(previous);
    const result = await run([
      "--set",
      writeSet([{ name: REDIS, version: "0.1.4" }]),
      "--out",
      out,
      "--previous",
      previous,
    ]);
    expect(result.err).toEqual([
      `install-downgrade: ${previous}: the lock of the directory it replaces cannot be read: PROVIDER_LOCK_INVALID: ${path.join(previous, "providers.lock.json")}: the lock does not exist`,
      `install-output: ${out}: --out exists, and the installer writes only a directory that does not`,
      "providers:install wrote nothing to --out",
    ]);
    const orphan = path.join(scratch, "no-parent", "out");
    const parent = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", orphan]);
    expect(parent.err).toEqual([
      `install-output: ${path.dirname(orphan)}: the parent of --out does not exist`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("a trusted root that verifies nothing refuses every provenance", async () => {
    // A trusted root of the right shape whose Rekor logs are the certificate transparency logs and back.
    const pinned = JSON.parse(fs.readFileSync(TRUSTED_ROOT, "utf8"));
    const root = `${fresh("root")}.json`;
    fs.writeFileSync(root, JSON.stringify({ ...pinned, tlogs: pinned.ctlogs, ctlogs: pinned.tlogs }));
    const result = await run([
      "--set",
      writeSet([{ name: REDIS, version: "0.1.4" }]),
      "--out",
      fresh("out"),
      "--sigstore-trusted-root",
      root,
    ]);
    expect(result.code).toBe(1);
    expect(result.err[0]).toStartWith(`install-provenance: ${REDIS}@0.1.4: the Sigstore bundle does not verify`);
  });
});

describe("a set that names a package Studio ships", () => {
  const SHIPPED = "@libredb/provider-boxed";
  const STUDIO = lockedDirectory([{ name: SHIPPED, engine: "acmeboxed" }]);
  const SHIPPED_INTEGRITY = `sha512-${"S".repeat(85)}A==`;
  // No catalog and no registry response of the test holds this package, so a run that judged or fetched it would fail.
  const SHIPPED_IN_SET = { name: SHIPPED, version: "1.0.1", integrity: SHIPPED_INTEGRITY };
  const REDIS_IN_SET = { name: REDIS, version: "0.1.4" };
  const USES_OWN = `providers:install: ${SHIPPED}: the set pins 1.0.1 and Studio ships 1.0.0, so Studio's own package is used and the set's is not installed`;

  /** What the report states of the package Studio ships. */
  const SHIPPED_REPORTED = {
    ...SHIPPED_IN_SET,
    outcome: "bundled",
    bundledVersion: "1.0.0",
    engines: null,
    unpackedSize: null,
    native: null,
    stateDirectory: null,
    ungrantedEngines: null,
    lockDigest: null,
    manifest: null,
  } as const;

  /** The digest the installer states of the whole set in `set`. */
  function wholeDigest(set: string): string {
    const canonical = JSON.stringify(canonicalSet(JSON.parse(fs.readFileSync(set, "utf8"))));
    return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
  }

  /** The names and versions the lock of `directory` holds. */
  function locked(directory: string): string[] {
    const lock = JSON.parse(fs.readFileSync(path.join(directory, "providers.lock.json"), "utf8"));
    return lock.entries.map((entry: Record<string, unknown>) => `${entry.name}@${entry.version}`);
  }

  test("that package is not fetched or judged, and the others are installed, for an install and for a trial", async () => {
    const set = writeSet([SHIPPED_IN_SET, REDIS_IN_SET]);
    for (const trial of [false, true]) {
      const out = fresh("out");
      const report = `${fresh("report")}.json`;
      const over = channel({ bundled: STUDIO });
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(["--set", set, "--out", out, "--report", report, ...(trial ? ["--trial"] : [])], over);
      expect([result.code, result.err]).toEqual([0, []]);
      expect(over.reads.filter((url) => url.includes("provider-boxed"))).toEqual([]);
      expect(result.out[0]).toBe(USES_OWN);
      // The digest is the whole set's, which the boot and the rollout compare; only what is installed is listed.
      expect(result.out.slice(-3)).toEqual([
        `Set digest ${wholeDigest(set)}`,
        trial ? `Trial passed: --out ${out} would be written` : `Wrote ${out}`,
        `${REDIS} 0.1.4 ${recordedIntegrity("redis", "0.1.4")}`,
      ]);
      const read = installReportAt(report);
      expect([read.outcome, read.setDigest]).toEqual([trial ? "would-write" : "written", wholeDigest(set)]);
      expect(read.packages[0]).toEqual(SHIPPED_REPORTED);
      expect([read.packages[1]?.name, read.packages[1]?.outcome]).toEqual([REDIS, "passed"]);
      expect(read.packages[1]).not.toHaveProperty("bundledVersion");
      if (trial) expect(fs.existsSync(out)).toBe(false);
      else expect(locked(out)).toEqual([`${REDIS}@0.1.4`]);
    }
  });

  test("a set of such packages alone writes a lock of no entries and reads nothing from the registry", async () => {
    const set = writeSet([SHIPPED_IN_SET]);
    for (const trial of [false, true]) {
      const out = fresh("out");
      const report = `${fresh("report")}.json`;
      const over = channel({ bundled: STUDIO, responses: new Map() });
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(["--set", set, "--out", out, "--report", report, ...(trial ? ["--trial"] : [])], over);
      expect([result.code, result.err, over.reads]).toEqual([0, [], []]);
      const read = installReportAt(report);
      expect([read.outcome, read.setDigest, read.catalog, read.packages]).toEqual([
        trial ? "would-write" : "written",
        wholeDigest(set),
        { pinned: null, newest: null },
        [SHIPPED_REPORTED],
      ]);
      expect(read.timing.admissionMs).not.toBeNull();
      if (trial) expect(fs.existsSync(out)).toBe(false);
      else expect([fs.readdirSync(out), locked(out)]).toEqual([["providers.lock.json"], []]);
    }
  });

  test("a set of such packages alone writes no pack to --keep, and says so", async () => {
    const keep = `${fresh("keep")}.json`;
    const argv = ["--set", writeSet([SHIPPED_IN_SET]), "--out", fresh("out"), "--keep", keep];
    const result = await run(argv, channel({ bundled: STUDIO }));
    expect([result.code, result.out[1], fs.existsSync(keep)]).toEqual([
      0,
      `providers:install: the run read no catalog and no package from the registry that it uses, so no pack is written to ${keep}`,
      false,
    ]);
  });

  test("a set of such packages alone is still refused for what was found before the registry, and writes nothing", async () => {
    const out = fresh("out");
    const over = channel({ bundled: STUDIO, responses: new Map() });
    const args = ["--set", writeSet([SHIPPED_IN_SET]), "--out", out, "--previous", fresh("previous")];
    const result = await run(args, over);
    expect([result.code, over.reads]).toEqual([1, []]);
    expect(result.err[0]).toStartWith("install-downgrade: ");
    expect(result.err.at(-1)).toBe("providers:install wrote nothing to --out");
    expect(fs.existsSync(out)).toBe(false);
  });

  test("a registry failure still states it in the report, beside the package not judged", async () => {
    const report = `${fresh("report")}.json`;
    const result = await run(
      ["--set", writeSet([SHIPPED_IN_SET, REDIS_IN_SET]), "--out", fresh("out"), "--report", report],
      channel({ bundled: STUDIO, failing: packumentOf(REDIS) }),
    );
    expect(result.code).toBe(3);
    expect(installReportAt(report).packages.map((pkg) => pkg.outcome)).toEqual(["bundled", "not-judged"]);
  });

  test("a version of it below the one --previous holds is no downgrade", async () => {
    const previous = lockedDirectory([{ name: SHIPPED, engine: "acmeboxed" }]);
    const set = writeSet([{ ...SHIPPED_IN_SET, version: "0.9.0" }, REDIS_IN_SET]);
    const result = await run(
      ["--set", set, "--out", fresh("out"), "--previous", previous],
      channel({ bundled: STUDIO }),
    );
    expect([result.code, result.err]).toEqual([0, []]);
  });

  test("its grants row is not used and is named, whether the set names the package or not", async () => {
    const installed = fresh("out");
    expect((await run(["--set", writeSet([REDIS_IN_SET]), "--out", installed])).code).toBe(0);
    const [redis] = JSON.parse(fs.readFileSync(path.join(installed, "providers.lock.json"), "utf8")).entries;
    const grants = `${fresh("grants")}.json`;
    const row = packageRow({ name: SHIPPED, version: "1.0.1", digest: `sha256:${"0".repeat(64)}` }, "acmeboxed");
    fs.writeFileSync(grants, JSON.stringify([row, packageRow(redis, "redis")]));
    const unused = `providers:install: ${grants}: row 0 grants acmeboxed of ${SHIPPED} 1.0.1, a package Studio ships, so the row is not used`;
    for (const [packages, printed] of [
      [
        [SHIPPED_IN_SET, REDIS_IN_SET],
        [USES_OWN, unused],
      ],
      [[REDIS_IN_SET], [unused]],
    ] as const) {
      const out = fresh("out");
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(
        ["--set", writeSet(packages), "--out", out, "--grants", grants],
        channel({ bundled: STUDIO }),
      );
      expect([result.code, result.err]).toEqual([0, []]);
      expect(result.out.filter((line) => line.startsWith("providers:install: "))).toEqual([...printed]);
      const lock = JSON.parse(fs.readFileSync(path.join(out, "providers.lock.json"), "utf8"));
      // The row of the installed package is used as before.
      expect(lock.entries[0].grants.map((grant: Record<string, unknown>) => grant.engine)).toEqual(["redis"]);
    }
  });

  test("a grants row for a package neither the set nor Studio holds is refused by its own row number", async () => {
    const grants = `${fresh("grants")}.json`;
    const digest = `sha256:${"0".repeat(64)}`;
    fs.writeFileSync(
      grants,
      JSON.stringify([
        packageRow({ name: SHIPPED, version: "1.0.1", digest }, "acmeboxed"),
        packageRow({ name: "@libredb/provider-nobody", version: "1.0.0", digest }, "nobody"),
      ]),
    );
    const out = fresh("out");
    const set = writeSet([SHIPPED_IN_SET, REDIS_IN_SET]);
    const result = await run(["--set", set, "--out", out, "--grants", grants], channel({ bundled: STUDIO }));
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      `install-lock: ${stagingDirectory(out)}: providers:lock: ${grants}: row 1 grants nobody of @libredb/provider-nobody 1.0.0, a package the directory does not hold`,
      "providers:install wrote nothing to --out",
    ]);
    expect(fs.existsSync(out)).toBe(false);
  });

  test("the server's boot serves that package from Studio's own directory, and the others from the installed one", async () => {
    const out = fresh("out");
    const set = writeSet([SHIPPED_IN_SET, REDIS_IN_SET]);
    expect((await run(["--set", set, "--out", out], channel({ bundled: STUDIO }))).code).toBe(0);
    const names = ["LIBREDB_BUNDLED_PROVIDERS_DIR", "LIBREDB_PROVIDERS_DIR"] as const;
    const saved = names.map((name) => process.env[name]);
    const logs = (["info", "warn", "error"] as const).map((level) => spyOn(logger, level).mockImplementation(() => {}));
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = STUDIO;
    process.env.LIBREDB_PROVIDERS_DIR = out;
    forgetProvidersDirectory();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(
        providerPackageStates().map((pkg) => [pkg.directory, pkg.name, pkg.version, pkg.engines, pkg.state]),
      ).toEqual([
        ["bundled", SHIPPED, "1.0.0", ["acmeboxed"], "admitted"],
        ["operator", REDIS, "0.1.4", ["redis"], "admitted"],
      ]);
    } finally {
      for (const log of logs) log.mockRestore();
      names.forEach((name, index) => {
        if (saved[index] === undefined) delete process.env[name];
        else process.env[name] = saved[index];
      });
      forgetProvidersDirectory();
      forgetServerCatalog();
      forgetProviderPackageStates();
    }
  });
});

describe("the child admission", () => {
  /** A planted admission program that runs `change`, writes `result` to its --result file and exits with `code`. */
  function plantedAdmission(result: unknown, code: number, change = ""): string {
    const program = `${fresh("admit")}.mjs`;
    fs.writeFileSync(
      program,
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'const operator = process.argv[process.argv.indexOf("--operator") + 1];',
        change,
        'const at = process.argv.indexOf("--result");',
        `if (${JSON.stringify(result)} !== null) fs.writeFileSync(process.argv[at + 1], ${JSON.stringify(JSON.stringify(result))});`,
        `process.exit(${code});`,
      ].join("\n"),
    );
    return program;
  }

  test("a refusal of the child admission is named by its package, code and rule, and nothing is written", async () => {
    const program = plantedAdmission(
      {
        schema: "libredb.provider-admission/1",
        admitted: false,
        lock: null,
        refusals: [
          { directory: "bundled", name: "@libredb/provider-shipped", version: "1.0.0", code: "C1", rule: "r1" },
          {
            directory: "operator",
            name: REDIS,
            version: "0.1.4",
            code: "PROVIDER_ID_COLLISION",
            rule: "shared-engine",
          },
        ],
      },
      3,
    );
    const out = fresh("out");
    const result = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out],
      channel({ admitProgram: program }),
    );
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      `install-admission: ${REDIS}@0.1.4: the child admission refused it as PROVIDER_ID_COLLISION (shared-engine)`,
      "providers:install wrote nothing to --out",
    ]);
    expect(fs.existsSync(out)).toBe(false);
    const lock = plantedAdmission(
      {
        schema: "libredb.provider-admission/1",
        admitted: false,
        lock: { directory: "bundled", code: "PROVIDER_LOCK_INVALID", rule: "lock-missing" },
        refusals: [],
      },
      3,
    );
    const whole = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")],
      channel({ admitProgram: lock }),
    );
    expect(whole.err).toEqual([
      `install-admission: ${BUNDLED}: the child admission refused the bundled lock as PROVIDER_LOCK_INVALID (lock-missing)`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("the child's exit code must agree with its result: 0 with admitted true, 3 with admitted false; anything else is raised and nothing is written", async () => {
    const admitted = { schema: "libredb.provider-admission/1", admitted: true, lock: null, refusals: [] };
    const refused = {
      schema: "libredb.provider-admission/1",
      admitted: false,
      lock: null,
      refusals: [{ directory: "operator", name: REDIS, version: "0.1.4", code: "C", rule: "r" }],
    };
    for (const [result, code, says] of [
      [admitted, 3, "admits"],
      [refused, 0, "refuses"],
    ] as const) {
      const program = plantedAdmission(result, code);
      const out = fresh("out");
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      await expect(
        run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out], channel({ admitProgram: program })),
      ).rejects.toThrow(
        `the child admission ${program} ended with exit code ${code} and a result that ${says} the operator directory`,
      );
      expect(fs.existsSync(out)).toBe(false);
    }
    expect(leftovers(scratch)).toEqual([]);
  });

  test("a child that changes the staging directory is refused as install-admission-tampered, and nothing is written", async () => {
    const admitted = { schema: "libredb.provider-admission/1", admitted: true, lock: null, refusals: [] };
    const redis = `path.join(operator, "@libredb", "provider-redis", "0.1.4")`;
    for (const change of [
      'fs.writeFileSync(path.join(operator, "extra.js"), "");',
      'fs.appendFileSync(path.join(operator, "providers.lock.json"), " ");',
      `fs.writeFileSync(path.join(${redis}, "libredb-provider.json"), "{}");`,
      `fs.unlinkSync(path.join(${redis}, "package.json"));`,
      `fs.mkdirSync(path.join(${redis}, "empty"));`,
      `fs.symlinkSync("/etc", path.join(${redis}, "link"));`,
    ]) {
      const program = plantedAdmission(admitted, 0, change);
      const out = fresh("out");
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(
        ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out],
        channel({ admitProgram: program }),
      );
      expect([change, { code: result.code, err: result.err }]).toEqual([
        change,
        {
          code: 1,
          err: [
            `install-admission-tampered: ${stagingDirectory(out)}: the child admission changed the staging directory, which holds only what the installer wrote before it ran`,
            "providers:install wrote nothing to --out",
          ],
        },
      ]);
      expect(fs.existsSync(out)).toBe(false);
    }
    expect(leftovers(scratch)).toEqual([]);
  });

  test("a child that does not end within its timeout is killed and refused as install-admission-timeout, and nothing is written", async () => {
    // A top level that never yields: it spins, and ends on its own only after 30 s, so a run without the timeout
    // fails on the time measured below instead of leaving a process behind.
    const program = `${fresh("admit")}.mjs`;
    fs.writeFileSync(program, "const end = Date.now() + 30000;\nwhile (Date.now() < end) {}\n");
    const out = fresh("out");
    const started = Date.now();
    const result = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out],
      channel({ admitProgram: program, admissionTimeoutMs: 500 }),
    );
    expect(Date.now() - started).toBeLessThan(20_000);
    expect({ code: result.code, err: result.err }).toEqual({
      code: 1,
      err: [
        `install-admission-timeout: ${program}: the child admission did not end within 500 ms, so it was killed`,
        "providers:install wrote nothing to --out",
      ],
    });
    expect(fs.existsSync(out)).toBe(false);
    expect(leftovers(scratch)).toEqual([]);
  });

  test("a real run gives the child admission 30 s: about 40 times the 0.70 s it took over the 38 packages the installer can admit", () => {
    expect(ADMISSION_TIMEOUT_MS).toBe(30_000);
    expect(defaultChannel("/admit.mjs").admissionTimeoutMs).toBe(ADMISSION_TIMEOUT_MS);
  });

  test("a child that ends with any other code is raised, and the staging directory is removed", async () => {
    const program = plantedAdmission(null, 1);
    await expect(
      run(
        ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")],
        channel({ admitProgram: program }),
      ),
    ).rejects.toThrow(`the child admission ${program} ended with exit code 1`);
    expect(leftovers(scratch)).toEqual([]);
  });
});

describe("the registry", () => {
  test("a registry read that fails exits 3 naming the URL, reads nothing more and writes nothing", async () => {
    const url = tarballUrl(REDIS, "0.1.4");
    const over = channel({ failing: url });
    const out = fresh("out");
    const result = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out], over);
    expect(result).toEqual({
      code: 3,
      out: [],
      err: [`providers:install: ${url}: the connection was reset`, "providers:install wrote nothing to --out"],
    });
    expect(over.reads.at(-1)).toBe(url);
    expect(fs.existsSync(out)).toBe(false);
  });

  test("registryFetch answers a 200 body up to one byte past its limit, and names any other answer or a refused connection", async () => {
    const server = http.createServer((request, response) => {
      if (request.url === "/ok") response.end("0123456789");
      else if (request.url === "/cut") {
        response.writeHead(200, { "content-length": 100 });
        response.write("0123456789", () => setTimeout(() => response.destroy(), 50));
      } else {
        response.statusCode = 404;
        response.end("missing");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    try {
      const base = `http://127.0.0.1:${port}`;
      expect(new TextDecoder().decode(await registryFetch(`${base}/ok`, 100))).toBe("0123456789");
      expect((await registryFetch(`${base}/ok`, 4)).length).toBe(5);
      await expect(registryFetch(`${base}/missing`, 100)).rejects.toThrow(
        new RegistryReadError(`${base}/missing`, "the registry answered HTTP 404"),
      );
      // A body that ends before its length is a failed read as well, not an error of the program.
      const cut = await registryFetch(`${base}/cut`, 100).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(cut).toBeInstanceOf(RegistryReadError);
      expect((cut as RegistryReadError).url).toBe(`${base}/cut`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    const closed = `http://127.0.0.1:${REFUSED_LOOPBACK_PORT}/ok`;
    const error = await registryFetch(closed, 100).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(RegistryReadError);
    expect((error as RegistryReadError).url).toBe(closed);
  });
});

describe("a pack", () => {
  const ACME = "@libredb/provider-acme";
  const NOTHING_KEPT = (file: string) =>
    `providers:install: the run read no catalog and no package from the registry that it uses, so no pack is written to ${file}`;
  const ACME_VERSION = packageVersion("1.0.0", {
    "package.json": `${JSON.stringify({ name: ACME, version: "1.0.0", type: "module" })}\n`,
    ...sessionPackageFiles({ name: ACME, engine: "acmepacked" }),
  });

  /** The recorded catalog document `version` with a row for each of `built`, each named by its package and engine. */
  function catalogWith(version: string, built: readonly (readonly [string, string, CatalogVersion])[]): CatalogVersion {
    const document = JSON.parse(fs.readFileSync(path.join(FIXTURES, `catalog-${version}.json`), "utf8"));
    for (const [name, engine, { version: at, integrity }] of built) {
      const row = { contract: "0.1", engines: [engine], native: false, stateDirectory: false, unpackedSize: 1 };
      document.packages[name] = { [at]: { integrity, ...row, withdrawn: null, review: null } };
    }
    return catalogVersion(version, JSON.stringify(document));
  }

  const packed = ({ version, integrity, tarball }: CatalogVersion) => ({
    version,
    integrity,
    archive: Buffer.from(tarball).toString("base64"),
  });
  const packedCatalog = (catalogAt: CatalogVersion): ProviderPack["catalog"] => ({
    ...packed(catalogAt),
    proof: catalogAt.attestations === undefined ? null : JSON.parse(new TextDecoder().decode(catalogAt.attestations)),
  });
  const packedRedis = (version: string) => {
    const tarball = fs.readFileSync(path.join(FIXTURES, `provider-redis-${version}.tgz`));
    return { name: REDIS, ...packed({ version, tarball, integrity: integrityOf(tarball) }) };
  };

  function writePack(pack: unknown): string {
    const file = `${fresh("pack")}.json`;
    fs.writeFileSync(file, packText(pack as ProviderPack));
    return file;
  }

  /** The pack at `file` as its reader admits it. */
  function packAt(file: string): ProviderPack {
    const read = readPack(fs.readFileSync(file));
    if (Array.isArray(read)) throw new Error(`the reader refused the pack: ${JSON.stringify(read)}`);
    return read as ProviderPack;
  }

  const lockOf = (out: string) => fs.readFileSync(path.join(out, "providers.lock.json"), "utf8");
  const REDIS_SET = [{ name: REDIS, version: "0.1.4" }];
  const redisReads = (version: string) => [
    packumentOf(REDIS),
    tarballUrl(REDIS, version),
    attestationsUrl(REDIS, version),
  ];

  test("a whole pack makes no request, and writes what the install from the registry writes, byte for byte", async () => {
    const set = writeSet(REDIS_SET, RECORDED_CATALOG);
    const registry = {
      responses: registryResponses([RECORDED_CATALOG], "1.1.0"),
      verifiedCatalogs: ["1.1.0"],
    };
    const [fetched, kept, keep] = [fresh("out"), fresh("out"), `${fresh("keep")}.json`];
    const reports = [`${fresh("report")}.json`, `${fresh("report")}.json`] as const;
    const first = await run(
      ["--set", set, "--out", fetched, "--keep", keep, "--report", reports[0]],
      channel(registry),
    );
    expect([first.code, first.err]).toEqual([0, []]);
    expect(first.out[0]).toBe(`providers:install: wrote the pack ${keep}: catalog 1.1.0, packages: 1`);
    expect(packAt(keep)).toEqual({ catalog: packedCatalog(RECORDED_CATALOG), packages: [packedRedis("0.1.4")] });
    const again = `${fresh("keep")}.json`;
    const over = channel(registry);
    const second = await run(
      ["--set", set, "--out", kept, "--from", keep, "--keep", again, "--report", reports[1]],
      over,
    );
    expect([second.code, second.err, over.reads]).toEqual([0, [], []]);
    expect(second.out).toEqual([
      NOTHING_KEPT(again),
      ...first.out.slice(1).map((line) => line.replace(path.basename(fetched), path.basename(kept))),
    ]);
    expect(fs.existsSync(again)).toBe(false);
    expect(lockOf(kept)).toBe(lockOf(fetched));
    const [one, two] = reports.map(installReportAt) as [InstallReport, InstallReport];
    expect([two.catalog, two.packages, two.setDigest]).toEqual([one.catalog, one.packages, one.setDigest]);
  });

  describe("any member of it that is changed leads to a refusal or to the registry, and what runs is the same", () => {
    const flipped = (archive: string, at: number) => {
      const bytes = Buffer.from(archive, "base64");
      bytes[at] = (bytes[at] as number) ^ 1;
      return bytes.toString("base64");
    };
    /** The attestation of the proof that the provenance check reads. */
    // oxlint-disable-next-line typescript/no-explicit-any -- a recorded document is changed at any depth
    const provenanceIn = (pack: any) =>
      pack.catalog.proof.attestations.find(
        (one: { predicateType: string }) => one.predicateType === "https://slsa.dev/provenance/v1",
      ).bundle;
    const whole = {
      catalog: packedCatalog(RECORDED_CATALOG),
      packages: [packedRedis("0.1.4")],
    };
    // A catalog of our own making that allows everything, consistent in itself and unproven.
    const forged = packed(catalogVersion("1.1.0", fs.readFileSync(path.join(FIXTURES, "catalog-1.3.0.json"), "utf8")));
    const other = packedRedis("0.1.1");
    // oxlint-disable-next-line typescript/no-explicit-any -- a pack is changed at any depth
    const changes: [string, "install-pack" | "install-pack-catalog" | "install-not-kept", (pack: any) => void][] = [
      ["the catalog's version", "install-pack-catalog", (pack) => (pack.catalog.version = "1.2.0")],
      ["the catalog's integrity", "install-pack-catalog", (pack) => (pack.catalog.integrity = other.integrity)],
      [
        "a byte of the catalog's archive",
        "install-pack-catalog",
        (pack) => (pack.catalog.archive = flipped(pack.catalog.archive, 200)),
      ],
      [
        "the catalog's archive and its integrity",
        "install-pack-catalog",
        (pack) => Object.assign(pack.catalog, forged),
      ],
      ["the catalog's proof, left out", "install-pack-catalog", (pack) => (pack.catalog.proof = null)],
      [
        "the proof of another package",
        "install-pack-catalog",
        (pack) =>
          (pack.catalog.proof = JSON.parse(
            fs.readFileSync(path.join(FIXTURES, "attestations-provider-redis-0.1.4.json"), "utf8"),
          )),
      ],
      [
        "a byte of the proof's statement",
        "install-pack-catalog",
        (pack) => {
          const envelope = provenanceIn(pack).dsseEnvelope;
          envelope.payload = flipped(envelope.payload, 10);
        },
      ],
      [
        "a byte of the proof's signature",
        "install-pack-catalog",
        (pack) => {
          const [signature] = provenanceIn(pack).dsseEnvelope.signatures;
          signature.sig = flipped(signature.sig, 20);
        },
      ],
      // The provenance check raises on these two: a certificate of a broken length, and no bundle at all.
      [
        "a byte of the proof's certificate",
        "install-pack-catalog",
        (pack) => {
          const { certificate } = provenanceIn(pack).verificationMaterial;
          certificate.rawBytes = flipped(certificate.rawBytes, 2);
        },
      ],
      [
        "the name of a member of the proof",
        "install-pack-catalog",
        (pack) => {
          pack.catalog.proof = JSON.parse(JSON.stringify(pack.catalog.proof).replaceAll('"bundle"', '"cundle"'));
        },
      ],
      ["the package's name", "install-not-kept", (pack) => (pack.packages[0].name = "@libredb/provider-redi")],
      ["the package's version", "install-not-kept", (pack) => (pack.packages[0].version = "0.1.3")],
      ["the package's integrity", "install-not-kept", (pack) => (pack.packages[0].integrity = other.integrity)],
      [
        "a byte of the package's archive",
        "install-not-kept",
        (pack) => (pack.packages[0].archive = flipped(pack.packages[0].archive, 100)),
      ],
      [
        "the package's archive, a genuine one of another version",
        "install-not-kept",
        (pack) => (pack.packages[0].archive = other.archive),
      ],
      [
        "the package's archive and integrity, genuine ones of another version",
        "install-not-kept",
        (pack) => (pack.packages[0] = { ...other, version: "0.1.4" }),
      ],
      ["the package, left out", "install-not-kept", (pack) => (pack.packages = [])],
      ["a member nobody knows", "install-pack", (pack) => (pack.catalog.trusted = true)],
    ];

    test.each(changes)("%s", async (_, rule, change) => {
      const pack = structuredClone(whole);
      change(pack);
      const from = writePack(pack);
      const set = writeSet(REDIS_SET, RECORDED_CATALOG);
      // The version a case gives the catalog has its provenance checked for real as well.
      const verifiedCatalogs = ["1.1.0", "1.2.0"];
      const registry = { responses: registryResponses([RECORDED_CATALOG], "1.1.0"), verifiedCatalogs };
      const out = fresh("out");
      const closed = channel(registry);
      const offline = await run(["--set", set, "--out", out, "--from", from, "--offline"], closed);
      expect([offline.code, offline.err.map((line) => line.split(":")[0]), closed.reads]).toEqual([
        1,
        [rule, "providers"],
        [],
      ]);
      expect(fs.existsSync(out)).toBe(false);
      const open = channel(registry);
      const keep = `${fresh("keep")}.json`;
      const online = await run(["--set", set, "--out", out, "--from", from, "--keep", keep], open);
      if (rule === "install-pack") {
        expect([online.code, online.err[0], open.reads]).toEqual([
          1,
          `install-pack: ${from}: /catalog/trusted is unknown-key`,
          [],
        ]);
        expect([fs.existsSync(out), fs.existsSync(keep)]).toEqual([false, false]);
        return;
      }
      expect([online.code, online.err]).toEqual([0, []]);
      // Only what changed is asked for: the catalog alone, or the newest catalog's version and the package.
      expect(open.reads).toEqual(
        rule === "install-pack-catalog"
          ? [
              packumentOf(CATALOG_PACKAGE),
              tarballUrl(CATALOG_PACKAGE, "1.1.0"),
              attestationsUrl(CATALOG_PACKAGE, "1.1.0"),
            ]
          : [packumentOf(CATALOG_PACKAGE), ...redisReads("0.1.4")],
      );
      // The pack it writes is whole again, and the package it installs is the one the set pins.
      expect(packAt(keep)).toEqual(whole);
      expect(JSON.parse(lockOf(out)).entries[0].integrity).toBe(recordedIntegrity("redis", "0.1.4"));
    });
  });

  test("each refusal and each line names what the pack could not give, and why", async () => {
    const from = writePack({
      catalog: { ...packedCatalog(RECORDED_CATALOG), integrity: CATALOG_1_3_0.integrity },
      packages: [],
    });
    const set = writeSet(REDIS_SET, RECORDED_CATALOG);
    const registry = { responses: registryResponses([RECORDED_CATALOG], "1.1.0"), verifiedCatalogs: ["1.1.0"] };
    const why = `its archive's sha512 is ${RECORDED_CATALOG.integrity}, not the ${CATALOG_1_3_0.integrity} the pack states`;
    const offline = await run(["--set", set, "--out", fresh("out"), "--from", from, "--offline"], channel(registry));
    expect(offline).toEqual({
      code: 1,
      out: [],
      err: [
        `install-pack-catalog: ${CATALOG_PACKAGE}@1.1.0: the pack's catalog is not proven (${why}), and --offline asks no registry`,
        `install-not-kept: ${REDIS}@0.1.4: the pack does not hold it with the sha512 the set pins, and --offline asks no registry`,
        "providers:install wrote nothing to --out",
      ],
    });
    const online = await run(["--set", set, "--out", fresh("out"), "--from", from], channel(registry));
    expect([online.code, online.out.slice(0, 2)]).toEqual([
      0,
      [
        `providers:install: ${CATALOG_PACKAGE}@1.1.0: the pack's catalog is not proven (${why}), so the registry is asked for it`,
        `providers:install: ${REDIS}@0.1.4: the pack does not hold it with the sha512 the set pins, so the registry is asked for it`,
      ],
    ]);
  });

  test("the newest catalog counts, whichever side it came from, and a withdrawal it holds refuses", async () => {
    const old = [{ name: REDIS, version: "0.1.1" }];
    const withdrawn = (code: string) =>
      `install-withdrawn: ${REDIS}@0.1.1: the catalog ${CATALOG_PACKAGE}@${code} withdraws this version: superseded by 0.1.4 (advisory none)`;
    const wrote = "providers:install wrote nothing to --out";
    const both = [CATALOG_1_3_0, CATALOG_1_3_1];
    const [newer, older] = [CATALOG_1_3_1, CATALOG_1_3_0].map((catalogAt) => packedCatalog(catalogAt)) as [
      ProviderPack["catalog"],
      ProviderPack["catalog"],
    ];
    const attempt = async (pack: ProviderPack, latest: string, flags: readonly string[] = []) => {
      const over = channel({ responses: registryResponses(both, latest) });
      const { code, err } = await run(
        ["--set", writeSet(old), "--out", fresh("out"), "--from", writePack(pack), ...flags],
        over,
      );
      return { code, err, reads: over.reads };
    };
    // The pack's catalog is the newer: the registry's, read for the missing package, does not bring the version back.
    expect(await attempt({ catalog: newer, packages: [] }, "1.3.0")).toEqual({
      code: 1,
      err: [withdrawn("1.3.1"), wrote],
      reads: [packumentOf(CATALOG_PACKAGE), tarballUrl(CATALOG_PACKAGE, "1.3.0"), ...redisReads("0.1.1")],
    });
    // The registry's is the newer: the pack's does not hide what it withdraws, also not from a held package.
    expect(await attempt({ catalog: older, packages: [] }, "1.3.1")).toEqual({
      code: 1,
      err: [withdrawn("1.3.1"), wrote],
      reads: [packumentOf(CATALOG_PACKAGE), tarballUrl(CATALOG_PACKAGE, "1.3.1"), ...redisReads("0.1.1")],
    });
    // A whole pack whose catalog withdraws the package refuses it without a request.
    for (const flags of [[], ["--offline"]]) {
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      expect(await attempt({ catalog: newer, packages: [packedRedis("0.1.1")] }, "1.3.0", flags)).toEqual({
        code: 1,
        err: [withdrawn("1.3.1"), wrote],
        reads: [],
      });
    }
  });

  test("a held package is judged by the newer catalog the registry gave for another package", async () => {
    const withAcme = [CATALOG_1_3_0, CATALOG_1_3_1].map(({ version }) =>
      catalogWith(version, [[ACME, "acmepacked", ACME_VERSION]]),
    ) as [CatalogVersion, CatalogVersion];
    const responses = registryResponses(withAcme, "1.3.1");
    serve(responses, ACME, [ACME_VERSION], "1.0.0");
    const set = writeSet(
      [
        { name: ACME, version: "1.0.0", integrity: ACME_VERSION.integrity },
        { name: REDIS, version: "0.1.1" },
      ],
      withAcme[0],
    );
    const from = writePack({ catalog: packedCatalog(withAcme[0]), packages: [packedRedis("0.1.1")] });
    const keep = `${fresh("keep")}.json`;
    const over = channel({ responses, built: [ACME] });
    const result = await run(["--set", set, "--out", fresh("out"), "--from", from, "--keep", keep], over);
    expect([result.code, result.err]).toEqual([
      1,
      [
        `install-withdrawn: ${REDIS}@0.1.1: the catalog ${CATALOG_PACKAGE}@1.3.1 withdraws this version: superseded by 0.1.4 (advisory none)`,
        "providers:install wrote nothing to --out",
      ],
    ]);
    expect(over.reads).not.toContain(tarballUrl(REDIS, "0.1.1"));
    // What passed is kept with the newest catalog; what was refused is not.
    expect(packAt(keep)).toEqual({
      catalog: packedCatalog(withAcme[1]),
      packages: [{ name: ACME, ...packed(ACME_VERSION) }],
    });
  });

  test("a pack whose catalog is older than the one the set pins is not whole: the registry's newest is read, and --offline names both", async () => {
    const set = writeSet(REDIS_SET, CATALOG_1_3_1);
    const from = writePack({ catalog: packedCatalog(CATALOG_1_3_0), packages: [packedRedis("0.1.4")] });
    const older = `providers:install: ${CATALOG_PACKAGE}@1.3.0: the pack's catalog is older than ${CATALOG_PACKAGE}@1.3.1, which the set was made with, so a withdrawal in between is not known`;
    const over = channel({ responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.1") });
    const closed = await run(["--set", set, "--out", fresh("out"), "--from", from, "--offline"], over);
    expect([closed.code, closed.err, over.reads]).toEqual([0, [], []]);
    expect(closed.out.filter((line) => line.startsWith("providers:install:"))).toEqual([older]);
    const open = await run(["--set", set, "--out", fresh("out"), "--from", from], over);
    expect([open.code, open.err]).toEqual([0, []]);
    expect(open.out).not.toContain(older);
    expect(over.reads).toEqual([packumentOf(CATALOG_PACKAGE), tarballUrl(CATALOG_PACKAGE, "1.3.1")]);
    // Nothing is said of a catalog as new as the pin.
    const same = ["--set", writeSet(REDIS_SET, CATALOG_1_3_0), "--out", fresh("out"), "--from", from, "--offline"];
    expect((await run(same, over)).out).not.toContainEqual(expect.stringContaining("is older than"));
  });

  test("a held version that the catalog the set pins withdraws is refused when the registry is asked", async () => {
    const set = writeSet([{ name: REDIS, version: "0.1.1" }], CATALOG_1_3_1);
    const from = writePack({ catalog: packedCatalog(CATALOG_1_3_0), packages: [packedRedis("0.1.1")] });
    const over = channel({ responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.1") });
    expect((await run(["--set", set, "--out", fresh("out"), "--from", from], over)).err).toEqual([
      `install-withdrawn: ${REDIS}@0.1.1: the catalog ${CATALOG_PACKAGE}@1.3.1 withdraws this version: superseded by 0.1.4 (advisory none)`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("a pack whose catalog has no row of a package it holds is not whole either", async () => {
    const set = writeSet(REDIS_SET);
    const rowless = catalogVersion("1.3.0", '{"schema":"libredb.provider-catalog/1","sequence":3,"packages":{}}');
    const from = writePack({ catalog: packedCatalog(rowless), packages: [packedRedis("0.1.4")] });
    const over = channel({ responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.1") });
    const closed = await run(["--set", set, "--out", fresh("out"), "--from", from, "--offline"], over);
    expect([closed.code, closed.err, over.reads]).toEqual([
      1,
      [
        `install-not-in-catalog: ${REDIS}@0.1.4: the catalog ${CATALOG_PACKAGE}@1.3.0 holds no row for this version`,
        "providers:install wrote nothing to --out",
      ],
      [],
    ]);
    const open = await run(["--set", set, "--out", fresh("out"), "--from", from], over);
    expect([open.code, open.err]).toEqual([0, []]);
    expect(over.reads).toEqual([packumentOf(CATALOG_PACKAGE), tarballUrl(CATALOG_PACKAGE, "1.3.1")]);
  });

  test("a newest catalog below the one the set pins is refused as a rollback when the registry is asked, as without a pack", async () => {
    const set = writeSet(REDIS_SET, CATALOG_1_3_1);
    const from = writePack({ catalog: packedCatalog(CATALOG_1_3_0), packages: [] });
    const over = channel({ responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.0") });
    const result = await run(["--set", set, "--out", fresh("out"), "--from", from], over);
    expect([result.code, result.err]).toEqual([
      1,
      [
        `install-catalog-rollback: ${CATALOG_PACKAGE}@1.3.1: the set pins it, and the newest catalog of the registry and the pack is 1.3.0`,
        "providers:install wrote nothing to --out",
      ],
    ]);
  });

  test("a registry catalog that is refused, or that names no latest version, refuses the run beside a proven pack catalog", async () => {
    const from = writePack({ catalog: packedCatalog(CATALOG_1_3_0), packages: [] });
    const argv = () => ["--set", writeSet(REDIS_SET), "--out", fresh("out"), "--from", from];
    const unproven = { responses: registryResponses([CATALOG_1_3_1], "1.3.1"), verifiedCatalogs: ["1.3.1"] };
    expect((await run(argv(), channel(unproven))).err).toEqual([
      `install-provenance: ${CATALOG_PACKAGE}@1.3.1: the registry lists no attestations for this version`,
      "providers:install wrote nothing to --out",
    ]);
    const responses = registryResponses([CATALOG_1_3_0], "1.3.0");
    const packument = JSON.parse(new TextDecoder().decode(responses.get(packumentOf(CATALOG_PACKAGE))));
    packument["dist-tags"] = {};
    responses.set(packumentOf(CATALOG_PACKAGE), new TextEncoder().encode(JSON.stringify(packument)));
    expect((await run(argv(), channel({ responses }))).err).toEqual([
      `install-catalog-rollback: ${CATALOG_PACKAGE}@1.3.0: the registry names no latest version of the catalog, so its newest withdrawals cannot be read`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("a held package is judged by every rule a fetched one is: its files, its row, the bundled engines, the downgrade, the grants file and the admission", async () => {
    const opcua = fs.readFileSync(path.join(FIXTURES, "provider-opcua-0.1.4.tgz"));
    const shapeless = packageVersion("1.0.0", { "package.json": "{}\n" });
    const withShapeless = catalogWith("1.3.0", [[ACME, "acmepacked", shapeless]]);
    const refusals = async (
      name: string,
      archive: CatalogVersion,
      catalogAt: CatalogVersion = CATALOG_1_3_0,
      flags: readonly string[] = [],
      over: Parameters<typeof channel>[0] = {},
    ) => {
      const { version, integrity } = archive;
      const set = writeSet([{ name, version, integrity }], catalogAt);
      const from = writePack({ catalog: packedCatalog(catalogAt), packages: [{ name, ...packed(archive) }] });
      const reached = channel(over);
      const result = await run(["--set", set, "--out", fresh("out"), "--from", from, "--offline", ...flags], reached);
      expect([result.code, reached.reads]).toEqual([1, []]);
      return result.err.slice(0, -1).map((line) => line.split(": ").slice(0, 2).join(": "));
    };
    const recorded = (version: string): CatalogVersion => {
      const tarball = fs.readFileSync(path.join(FIXTURES, `provider-redis-${version}.tgz`));
      return { version, tarball, integrity: integrityOf(tarball) };
    };
    expect(
      await refusals("@libredb/provider-opcua", { version: "0.1.4", tarball: opcua, integrity: integrityOf(opcua) }),
    ).toEqual([
      "install-state-directory: @libredb/provider-opcua@0.1.4",
      "install-state-directory: @libredb/provider-opcua@0.1.4",
    ]);
    expect(await refusals(ACME, shapeless, withShapeless)).toEqual([`install-contract: ${ACME}@1.0.0`]);
    const noTarball = {
      version: "1.0.0",
      tarball: Buffer.from("no gzip"),
      integrity: integrityOf(Buffer.from("no gzip")),
    };
    expect(await refusals(ACME, noTarball, catalogWith("1.3.0", [[ACME, "acmepacked", noTarball]]))).toEqual([
      `install-tarball-shape: ${ACME}@1.0.0`,
    ]);
    const shipsRedis = lockedDirectory([{ name: "@libredb/provider-keyvalue", engine: "redis" }]);
    expect(await refusals(REDIS, recorded("0.1.4"), CATALOG_1_3_0, [], { bundled: shipsRedis })).toEqual([
      `install-bundled-engine: ${REDIS}@0.1.4`,
    ]);
    const previous = fresh("previous");
    expect((await run(["--set", writeSet(REDIS_SET), "--out", previous])).code).toBe(0);
    expect(await refusals(REDIS, recorded("0.1.1"), CATALOG_1_3_0, ["--previous", previous])).toEqual([
      `install-downgrade: ${REDIS}@0.1.1`,
    ]);
    const grants = `${fresh("grants")}.json`;
    fs.writeFileSync(grants, "[");
    expect(await refusals(REDIS, recorded("0.1.4"), CATALOG_1_3_0, ["--grants", grants])).toEqual([
      `install-grants: ${grants}`,
    ]);
    const claimsNoEngine = packageVersion("1.0.0", {
      "package.json": `${JSON.stringify({ name: ACME, version: "1.0.0", type: "module" })}\n`,
      ...sessionPackageFiles({ name: ACME, engine: "acmepacked" }),
      "dist/types.d.ts": "export {};\n",
    });
    expect(await refusals(ACME, claimsNoEngine, catalogWith("1.3.0", [[ACME, "acmepacked", claimsNoEngine]]))).toEqual([
      `install-admission: ${ACME}@1.0.0`,
    ]);
  });

  test("a pack file that is missing stops with exit 2, and one over its cap or that the reader refuses is install-pack, before anything is fetched", async () => {
    const over = channel();
    const missing = path.join(scratch, "no-such-pack.json");
    const argv = (from: string) => ["--set", writeSet(REDIS_SET), "--out", fresh("out"), "--from", from];
    expect(await run(argv(missing), over)).toEqual({
      code: 2,
      out: [],
      err: [`providers:install: ${missing}: the pack cannot be read (missing)`],
    });
    // A sparse file: it has the length and takes no room, and no read of it goes past the cap.
    const huge = `${fresh("pack")}.json`;
    fs.writeFileSync(huge, "");
    fs.truncateSync(huge, PACK_FILE_CAP + 1);
    expect(await run(argv(huge), over)).toEqual({
      code: 1,
      out: [],
      err: [
        `install-pack: ${huge}: it is over the 48 MiB a pack file has at most`,
        "providers:install wrote nothing to --out",
      ],
    });
    const notJson = `${fresh("pack")}.json`;
    fs.writeFileSync(notJson, "{");
    expect((await run(argv(notJson), over)).err).toEqual([
      `install-pack: ${notJson}:  is not-json`,
      "providers:install wrote nothing to --out",
    ]);
    expect(over.reads).toEqual([]);
  });

  test("a --keep file that exists, or whose parent does not, stops with exit 2 and its report before anything is read or fetched", async () => {
    const over = channel();
    const report = `${fresh("report")}.json`;
    const existing = `${fresh("keep")}.json`;
    fs.writeFileSync(existing, "kept\n");
    const argv = (keep: string) => ["--set", writeSet(REDIS_SET), "--out", fresh("out"), "--keep", keep];
    expect(await run(argv(existing), over)).toEqual({
      code: 2,
      out: [],
      err: [`providers:install: ${existing}: the pack file exists, and the installer writes only a pack that does not`],
    });
    expect(fs.readFileSync(existing, "utf8")).toBe("kept\n");
    const orphan = path.join(scratch, "no-parent", "keep.json");
    expect(await run([...argv(orphan), "--report", report], over)).toEqual({
      code: 2,
      out: [],
      err: [`providers:install: ${orphan}: the parent of the pack file is not a directory`],
    });
    const { outcome, setDigest, refusals } = installReportAt(report);
    expect([outcome, setDigest, lines(refusals)]).toEqual([
      "invocation-failed",
      null,
      [`install-invocation: ${orphan}: the parent of the pack file is not a directory`],
    ]);
    expect(over.reads).toEqual([]);
  });

  /** The pack that a run which fetches redis and the recorded catalog writes to `keep`, `argv` beside its flags. */
  const keepRedis = (keep: string, over = channel(), argv: readonly string[] = []) =>
    run(["--set", writeSet(REDIS_SET), "--out", fresh("out"), "--keep", keep, ...argv], over);

  test("a --keep file that cannot be written is refused with its errno, leaves nothing and has its report; a failed registry read stays exit 3", async () => {
    const noSpace = () => {
      throw Object.assign(new Error("planted ENOSPC"), { code: "ENOSPC" });
    };
    const kept = () => {
      const parent = fresh("keep");
      fs.mkdirSync(parent);
      return { parent, keep: path.join(parent, "pack.json"), report: `${fresh("report")}.json` };
    };
    const refusal = (keep: string) => `install-pack-write: ${keep}: the pack cannot be written (ENOSPC)`;
    const good = kept();
    const write = spyOn(fs, "writeSync")
      .mockImplementationOnce(() => 1)
      .mockImplementationOnce(noSpace);
    try {
      expect(await keepRedis(good.keep, channel(), ["--report", good.report])).toEqual({
        code: 1,
        out: [],
        err: [refusal(good.keep), "providers:install wrote nothing to --out"],
      });
    } finally {
      write.mockRestore();
    }
    expect(fs.readdirSync(good.parent)).toEqual([]);
    expect(installReportAt(good.report).outcome).toBe("refused");
    expect(lines(installReportAt(good.report).refusals)).toEqual([refusal(good.keep)]);

    const cut = kept();
    const failing = tarballUrl(REDIS, "0.1.4");
    // Some file systems take every write and say that the disk is full when the file is synced.
    const sync = spyOn(fs, "fsyncSync").mockImplementationOnce(noSpace);
    try {
      expect(await keepRedis(cut.keep, channel({ failing }), ["--report", cut.report])).toEqual({
        code: 3,
        out: [],
        err: [
          refusal(cut.keep),
          `providers:install: ${failing}: the connection was reset`,
          "providers:install wrote nothing to --out",
        ],
      });
    } finally {
      sync.mockRestore();
    }
    expect(fs.readdirSync(cut.parent)).toEqual([]);
    expect(installReportAt(cut.report).refusals.map(({ rule }) => rule)).toEqual([
      "install-pack-write",
      "install-registry",
    ]);
  });

  test("a --keep and a --report file need no hard link, and a pack that appeared during the run is refused and kept", async () => {
    const keep = `${fresh("keep")}.json`;
    const report = `${fresh("report")}.json`;
    const link = spyOn(fs, "linkSync").mockImplementation(() => {
      throw Object.assign(new Error("planted EPERM"), { code: "EPERM" });
    });
    try {
      expect((await keepRedis(keep, channel(), ["--report", report])).code).toBe(0);
    } finally {
      link.mockRestore();
    }
    expect(installReportAt(report).outcome).toBe("written");
    expect(packAt(keep).packages).toEqual([packedRedis("0.1.4")]);

    const taken = `${fresh("keep")}.json`;
    const over = channel();
    const fetch: RegistryFetch = (url, byteLimit) => {
      fs.writeFileSync(taken, "another's\n");
      return over.fetch(url, byteLimit);
    };
    expect((await keepRedis(taken, { ...over, fetch })).err).toEqual([
      `install-pack-write: ${taken}: the pack cannot be written (EEXIST)`,
      "providers:install wrote nothing to --out",
    ]);
    expect(fs.readFileSync(taken, "utf8")).toBe("another's\n");
  });

  test("a catalog whose proof is nested too deep to be written is a refusal of --keep", async () => {
    const depth = 200_000;
    const attestations = new TextEncoder().encode(`${"[".repeat(depth)}${"]".repeat(depth)}`);
    const responses = registryResponses([{ ...CATALOG_1_3_0, attestations }], "1.3.0");
    const keep = `${fresh("keep")}.json`;
    const result = await keepRedis(keep, channel({ responses }));
    expect([result.code, result.err]).toEqual([
      1,
      [
        expect.stringMatching(
          /^install-pack-write: .*: the pack cannot be built \(Maximum call stack size exceeded\.?\)$/,
        ),
        "providers:install wrote nothing to --out",
      ],
    ]);
    expect(fs.existsSync(keep)).toBe(false);
  });

  test("a --keep or --report file below a file is refused as one without a parent, before anything is fetched", async () => {
    const over = channel();
    const file = `${fresh("file")}.txt`;
    fs.writeFileSync(file, "");
    for (const [flag, what] of [
      ["--keep", "pack"],
      ["--report", "report"],
    ] as const) {
      const below = path.join(file, "new.json");
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(["--set", writeSet(REDIS_SET), "--out", fresh("out"), flag, below], over);
      expect([result.code, result.err]).toEqual([
        2,
        [`providers:install: ${below}: the parent of the ${what} file is not a directory`],
      ]);
    }
    expect(over.reads).toEqual([]);
  });

  // Windows gives a directory no mode, and root writes any.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a --keep or --report file this user may not create stops with exit 2 and its errno, before anything is fetched",
    async () => {
      const over = channel();
      const [readOnly, closed] = [fresh("parent"), fresh("parent")];
      fs.mkdirSync(readOnly, { mode: 0o555 });
      fs.mkdirSync(closed, { mode: 0o000 });
      try {
        for (const [flag, what, parent] of [
          ["--keep", "pack", readOnly],
          ["--report", "report", readOnly],
          ["--keep", "pack", closed],
        ] as const) {
          const file = path.join(parent, "new.json");
          // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
          const result = await run(["--set", writeSet(REDIS_SET), "--out", fresh("out"), flag, file], over);
          expect([result.code, result.err]).toEqual([
            2,
            [`providers:install: ${file}: the ${what} file cannot be written (EACCES)`],
          ]);
        }
      } finally {
        fs.chmodSync(closed, 0o755);
        fs.chmodSync(readOnly, 0o755);
      }
      expect(over.reads).toEqual([]);
    },
  );

  test("a --keep or --report file at the path of the other, of --out or inside --out stops with exit 2, and nothing is removed or fetched", async () => {
    const over = channel();
    const out = fresh("out");
    fs.mkdirSync(out);
    const [file, other] = [`${fresh("file")}.json`, `${fresh("file")}.json`];
    const argv = ["--set", writeSet(REDIS_SET), "--out", out, "--owned-out"];
    const sameFile = `${scratch}//./${path.basename(file)}`;
    const cases = [
      [["--keep", other, "--report", other], `${other}: --report names the same file as --keep`],
      [["--keep", file, "--report", sameFile], `${sameFile}: --report names the same file as --keep`],
      [["--keep", out], `${out}: the pack file is at --out or inside it`],
      [["--keep", path.join(out, "p.json")], `${path.join(out, "p.json")}: the pack file is at --out or inside it`],
      [["--report", out], `${out}: the report file is at --out or inside it`],
      [["--report", path.join(out, "r.json")], `${path.join(out, "r.json")}: the report file is at --out or inside it`],
    ] as const;
    for (const [flags, problem] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run([...argv, ...flags], over);
      expect([result.code, result.err]).toEqual([2, [`providers:install: ${problem}`]]);
    }
    expect([over.reads, fs.existsSync(out)]).toEqual([[], true]);
    // What stands at the one path is the report of that stop.
    for (const at of [file, other]) expect(installReportAt(at).outcome).toBe("invocation-failed");
    // A name that only begins as --out's does is beside it.
    const beside = `${out}-pack.json`;
    expect((await run([...argv.slice(0, 4), "--keep", beside], over)).err).toEqual([
      `install-output: ${out}: --out exists, and the installer writes only a directory that does not`,
      "providers:install wrote nothing to --out",
    ]);
  });

  test("the paths of --out, --keep and --report are compared where their links lead, and nothing is removed or fetched", async () => {
    const over = channel();
    const parent = fresh("linked");
    const at = (...names: string[]) => path.join(parent, ...names);
    fs.mkdirSync(at("real", "out", "in"), { recursive: true });
    // A junction is the link Windows lets every user make.
    fs.symlinkSync(at("real"), at("lnk"), "junction");
    fs.symlinkSync(at("real", "out", "in"), at("deep"), "junction");
    fs.symlinkSync(at("real", "out"), at("out-link"), "junction");
    const set = writeSet(REDIS_SET);
    const pack = "the pack file is at --out or inside it";
    const report = "the report file is at --out or inside it";
    const cases = [
      [at("real", "out"), ["--keep", at("lnk", "out")], `${at("lnk", "out")}: ${pack}`],
      [at("real", "out"), ["--keep", at("lnk", "out", "p.json")], `${at("lnk", "out", "p.json")}: ${pack}`],
      [at("real", "out"), ["--keep", at("deep", "p.json")], `${at("deep", "p.json")}: ${pack}`],
      [at("real", "out"), ["--report", at("lnk", "out", "r.json")], `${at("lnk", "out", "r.json")}: ${report}`],
      [at("lnk", "out"), ["--report", at("real", "out", "r.json")], `${at("real", "out", "r.json")}: ${report}`],
      // Nothing is at --out yet: its parent alone is a link.
      [at("lnk", "new"), ["--keep", at("real", "new")], `${at("real", "new")}: ${pack}`],
      // --owned-out removes the link, and with it the way to the pack.
      [at("out-link"), ["--keep", at("out-link", "p.json")], `${at("out-link", "p.json")}: ${pack}`],
      [
        at("new"),
        ["--keep", at("lnk", "x.json"), "--report", at("real", "x.json")],
        `${at("real", "x.json")}: --report names the same file as --keep`,
      ],
    ] as const;
    for (const [out, flags, problem] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await run(["--set", set, "--out", out, "--owned-out", ...flags], over);
      expect([result.code, result.err]).toEqual([2, [`providers:install: ${problem}`]]);
    }
    expect(over.reads).toEqual([]);
    expect(fs.readdirSync(parent).sort()).toEqual(["deep", "lnk", "out-link", "real"]);
    expect(fs.readdirSync(at("real")).sort()).toEqual(["out", "x.json"]);
    expect(fs.readdirSync(at("real", "out"))).toEqual(["in"]);
  });

  test("a registry read that fails leaves what was proven before it in --keep, and the next run asks for the rest alone", async () => {
    const catalogAt = catalogWith("1.3.0", [[ACME, "acmepacked", ACME_VERSION]]);
    const responses = registryResponses([catalogAt], "1.3.0");
    serve(responses, ACME, [ACME_VERSION], "1.0.0");
    const set = writeSet(
      [{ name: ACME, version: "1.0.0", integrity: ACME_VERSION.integrity }, ...REDIS_SET],
      catalogAt,
    );
    const keep = `${fresh("keep")}.json`;
    const out = fresh("out");
    const failing = tarballUrl(REDIS, "0.1.4");
    const failed = await run(
      ["--set", set, "--out", out, "--keep", keep],
      channel({ responses, built: [ACME], failing }),
    );
    expect(failed).toEqual({
      code: 3,
      out: [`providers:install: wrote the pack ${keep}: catalog 1.3.0, packages: 1`],
      err: [`providers:install: ${failing}: the connection was reset`, "providers:install wrote nothing to --out"],
    });
    expect(fs.existsSync(out)).toBe(false);
    expect(packAt(keep).packages.map(({ name }) => name)).toEqual([ACME]);
    const next = channel({ responses, built: [ACME] });
    const whole = `${fresh("keep")}.json`;
    expect((await run(["--set", set, "--out", out, "--from", keep, "--keep", whole], next)).code).toBe(0);
    expect(next.reads).toEqual([packumentOf(CATALOG_PACKAGE), ...redisReads("0.1.4")]);
    expect(packAt(whole).packages.map(({ name }) => name)).toEqual([ACME, REDIS]);
    // A failure before anything was proven writes none.
    const none = `${fresh("keep")}.json`;
    const first = await run(
      ["--set", set, "--out", fresh("out"), "--keep", none],
      channel({ responses, failing: packumentOf(CATALOG_PACKAGE) }),
    );
    expect([first.code, first.out, fs.existsSync(none)]).toEqual([3, [NOTHING_KEPT(none)], false]);
  });

  test("a pack that is completed is in the order its reader wants, also when the packages it held stand in the middle", async () => {
    const MIDDLE = "@libredb/provider-middle";
    const middle = packageVersion("1.0.0", {
      "package.json": `${JSON.stringify({ name: MIDDLE, version: "1.0.0", type: "module" })}\n`,
      ...sessionPackageFiles({ name: MIDDLE, engine: "acmemiddle" }),
    });
    const catalogAt = catalogWith("1.3.0", [
      [ACME, "acmepacked", ACME_VERSION],
      [MIDDLE, "acmemiddle", middle],
    ]);
    const responses = registryResponses([catalogAt], "1.3.0");
    serve(responses, ACME, [ACME_VERSION], "1.0.0");
    const set = writeSet(
      [
        { name: ACME, version: "1.0.0", integrity: ACME_VERSION.integrity },
        { name: MIDDLE, version: "1.0.0", integrity: middle.integrity },
        ...REDIS_SET,
      ],
      catalogAt,
    );
    const from = writePack({ catalog: packedCatalog(catalogAt), packages: [{ name: MIDDLE, ...packed(middle) }] });
    const keep = `${fresh("keep")}.json`;
    const over = channel({ responses, built: [ACME] });
    const result = await run(["--set", set, "--out", fresh("out"), "--from", from, "--keep", keep], over);
    expect([result.code, result.err]).toEqual([0, []]);
    expect(packAt(keep).packages.map(({ name }) => name)).toEqual([ACME, MIDDLE, REDIS]);
  });

  test("a registry catalog of the version the pack holds but with another integrity is read, and judges when it is newer", async () => {
    const changed = catalogVersion("1.3.0", fs.readFileSync(path.join(FIXTURES, "catalog-1.3.1.json"), "utf8"));
    const from = writePack({ catalog: packedCatalog(CATALOG_1_3_0), packages: [] });
    const over = channel({ responses: registryResponses([changed], "1.3.0") });
    const set = writeSet([{ name: REDIS, version: "0.1.1" }]);
    expect((await run(["--set", set, "--out", fresh("out"), "--from", from], over)).err).toEqual([
      `install-withdrawn: ${REDIS}@0.1.1: the catalog ${CATALOG_PACKAGE}@1.3.0 withdraws this version: superseded by 0.1.4 (advisory none)`,
      "providers:install wrote nothing to --out",
    ]);
    expect(over.reads).toContain(tarballUrl(CATALOG_PACKAGE, "1.3.0"));
  });

  test("a pack whose archives fit and whose file is over its cap is refused, for an install and for the catalog command", async () => {
    // A document under its own cap: each 1e20 is 4 bytes as the registry sends it and 21 as the pack states it.
    const attestations = new TextEncoder().encode(`[${"1e20,".repeat(2_400_000)}1]`);
    const responses = registryResponses([{ ...CATALOG_1_3_0, attestations }], "1.3.0");
    const SIZE = (keep: string) =>
      `install-pack-size: ${keep}: the pack of this set is 51 MiB, over the 48 MiB a pack file has at most`;
    const keep = `${fresh("keep")}.json`;
    expect(await keepRedis(keep, channel({ responses }))).toEqual({
      code: 1,
      out: [],
      err: [SIZE(keep), "providers:install wrote nothing to --out"],
    });
    const report = `${fresh("report")}.json`;
    const errors: unknown[] = [];
    const error = spyOn(console, "error").mockImplementation((line: unknown) => {
      errors.push(line);
    });
    try {
      expect(await catalog(["--report", report, "--keep", keep], channel({ responses }))).toBe(1);
    } finally {
      error.mockRestore();
    }
    // The catalog was read and proven, so the report states it and its rows.
    expect(errors).toEqual([
      SIZE(keep),
      "providers:catalog read and proved the catalog 1.3.0, and wrote no pack of it",
    ]);
    const read = catalogReportAt(report);
    expect([read.outcome, lines(read.refusals)]).toEqual(["refused", [SIZE(keep)]]);
    expect(read.catalog).toEqual({ version: "1.3.0", sequence: 14, integrity: CATALOG_1_3_0.integrity });
    expect(read.rows.length).toBeGreaterThan(0);
    expect(fs.existsSync(keep)).toBe(false);
  });

  test("the pack is written before the child admission starts, so a run that is ended there has kept what it fetched", async () => {
    const keep = `${fresh("keep")}.json`;
    const program = `${fresh("admit")}.mjs`;
    const seen = `${fresh("seen")}.txt`;
    fs.writeFileSync(
      program,
      `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(seen)}, String(fs.existsSync(${JSON.stringify(keep)}))); process.exit(1);`,
    );
    await expect(
      run(["--set", writeSet(REDIS_SET), "--out", fresh("out"), "--keep", keep], channel({ admitProgram: program })),
    ).rejects.toThrow("ended with exit code 1");
    expect(fs.readFileSync(seen, "utf8")).toBe("true");
    expect(packAt(keep).packages).toEqual([packedRedis("0.1.4")]);
  });

  describe("archives that are more than a pack holds", () => {
    // Stored and not compressed, so 7 MiB of zero bytes are an archive of 7 MiB.
    const body = new Uint8Array(7 * 1024 * 1024);
    const large = packageVersion(
      "1.0.0",
      {
        "package.json": "{}\n",
        "libredb-provider.json": `${JSON.stringify({ contract: "0.1", engines: [{ id: "acmelarge" }] })}\n`,
        "body.txt": body,
      },
      0,
    );
    const names = ["a", "b", "c", "d", "e"].map((name) => `@libredb/provider-${name}`);
    const catalogAt = catalogWith(
      "1.3.0",
      names.map((name) => [name, "acmelarge", large] as const),
    );
    const set = () =>
      writeSet(
        names.map((name) => ({ name, version: "1.0.0", integrity: large.integrity })),
        catalogAt,
      );
    const responses = registryResponses([catalogAt], "1.3.0");
    for (const name of names) serve(responses, name, [large], "1.0.0");
    const SIZE = (keep: string) =>
      `install-pack-size: ${keep}: the archives of this set are 36 MiB together, over the 32 MiB a pack holds`;

    test("refuse the run, and no pack is written", async () => {
      const keep = `${fresh("keep")}.json`;
      const result = await run(
        ["--set", set(), "--out", fresh("out"), "--keep", keep],
        channel({ responses, built: names }),
      );
      expect(result).toEqual({ code: 1, out: [], err: [SIZE(keep), "providers:install wrote nothing to --out"] });
      expect(fs.existsSync(keep)).toBe(false);
    });

    test("are named beside a registry read that failed, which stays the exit code", async () => {
      const keep = `${fresh("keep")}.json`;
      const report = `${fresh("report")}.json`;
      const withSixth = writeSet(
        [...names, "@libredb/provider-f"].map((name) => ({ name, version: "1.0.0", integrity: large.integrity })),
        catalogAt,
      );
      const result = await run(
        ["--set", withSixth, "--out", fresh("out"), "--keep", keep, "--report", report],
        channel({ responses, built: names }),
      );
      const url = packumentOf("@libredb/provider-f");
      expect([result.code, result.err]).toEqual([
        3,
        [
          SIZE(keep),
          `providers:install: ${url}: the registry answered 404`,
          "providers:install wrote nothing to --out",
        ],
      ]);
      expect(installReportAt(report).refusals.map(({ rule }) => rule)).toEqual([
        "install-pack-size",
        "install-registry",
      ]);
      expect(fs.existsSync(keep)).toBe(false);
    });
  });
});

describe("the time all registry reads have together, --registry-seconds", () => {
  /** A server that answers `responses`, and of `stalled` the head and the first bytes of the body and then nothing. */
  async function stallingRegistry(responses: Map<string, Uint8Array>, stalled: string, connect = true) {
    const server = http.createServer((request, response) => {
      const url = decodeURIComponent((request.url as string).slice(1));
      const body = responses.get(url) as Uint8Array;
      if (url !== stalled) response.end(body);
      else if (connect) {
        response.writeHead(200, { "content-length": body.length });
        response.write(body.subarray(0, 64));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    return {
      fetch: ((url, byteLimit, signal) =>
        registryFetch(`http://127.0.0.1:${port}/${encodeURIComponent(url)}`, byteLimit, signal)) as RegistryFetch,
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  }

  test.each([
    ["a body that stops in the middle", true],
    ["a connection that is never answered", false],
  ])("%s ends the run with exit 3, and --keep holds what was proven before", async (_, connect) => {
    const responses = registryResponses([RECORDED_CATALOG], "1.1.0");
    const stalled = tarballUrl(REDIS, "0.1.4");
    const registry = await stallingRegistry(responses, stalled, connect);
    const [out, keep, report] = [fresh("out"), `${fresh("keep")}.json`, `${fresh("report")}.json`];
    try {
      const set = writeSet([{ name: REDIS, version: "0.1.4" }], RECORDED_CATALOG);
      const started = performance.now();
      const result = await run(
        ["--set", set, "--out", out, "--keep", keep, "--report", report, "--registry-seconds", "2"],
        channel({ fetch: registry.fetch, verifiedCatalogs: ["1.1.0"] }),
      );
      expect(performance.now() - started).toBeLessThan(20_000);
      expect(result).toEqual({
        code: 3,
        out: [`providers:install: wrote the pack ${keep}: catalog 1.1.0, packages: 0`],
        err: [
          `providers:install: ${stalled}: the 2 s of --registry-seconds ran out`,
          "providers:install wrote nothing to --out",
        ],
      });
      expect(installReportAt(report).outcome).toBe("registry-failed");
      expect(fs.existsSync(out)).toBe(false);
      const kept = readPack(fs.readFileSync(keep)) as ProviderPack;
      expect([kept.catalog.integrity, kept.packages]).toEqual([RECORDED_CATALOG.integrity, []]);
    } finally {
      registry.close();
    }
  });

  test("the seconds are the run's and not each read's, and a run within them is as one without", async () => {
    const signals = new Set<AbortSignal | undefined>();
    const responses = registryResponses([CATALOG_1_3_0], "1.3.0");
    const fetch: RegistryFetch = async (url, _, signal) => {
      signals.add(signal);
      return responses.get(url) as Uint8Array;
    };
    const argv = () => ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")];
    expect((await run([...argv(), "--registry-seconds", "600"], channel({ fetch }))).code).toBe(0);
    expect([signals.size, [...signals][0]?.aborted]).toEqual([1, false]);
    signals.clear();
    expect((await run(argv(), channel({ fetch }))).code).toBe(0);
    expect([...signals]).toEqual([undefined]);
  });
});

function packumentOf(name: string): string {
  return `https://registry.npmjs.org/${name.replace("/", "%2f")}`;
}

/** The install report at `file`, read by the server's own reader; fails when the reader refuses it. */
function installReportAt(file: string): InstallReport {
  const read = readInstallReport(fs.readFileSync(file));
  if (Array.isArray(read)) throw new Error(`the reader refused the report: ${JSON.stringify(read)}`);
  return read;
}

/** The catalog report at `file`, read by the server's own reader; fails when the reader refuses it. */
function catalogReportAt(file: string): CatalogReport {
  const read = readCatalogReport(fs.readFileSync(file));
  if (Array.isArray(read)) throw new Error(`the reader refused the report: ${JSON.stringify(read)}`);
  return read;
}

/** The refusal lines a report holds, as the installer prints them. */
function lines(refusals: readonly { rule: string; subject: string; sentence: string }[]): string[] {
  return refusals.map(({ rule, subject, sentence }) => `${rule}: ${subject}: ${sentence}`);
}

/** The bytes of every file below `directory`. */
function fileBytes(directory: string): number {
  return fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((total, entry) => total + fs.statSync(path.join(entry.parentPath, entry.name)).size, 0);
}

describe("a trial, --trial", () => {
  test("a set that passes every step is staged, locked and admitted, then removed: exit 0 and nothing written", async () => {
    const set = writeSet([{ name: REDIS, version: "0.1.4" }]);
    const parent = fresh("trial");
    fs.mkdirSync(parent);
    const out = path.join(parent, "set-a");
    const report = path.join(parent, "report.json");
    const result = await run(["--set", set, "--out", out, "--trial", "--report", report]);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const canonical = JSON.stringify(canonicalSet(JSON.parse(fs.readFileSync(set, "utf8"))));
    const digest = createHash("sha256").update(canonical).digest("hex");
    expect(result.out.slice(-3)).toEqual([
      `Set digest sha256:${digest}`,
      `Trial passed: --out ${out} would be written`,
      `${REDIS} 0.1.4 ${recordedIntegrity("redis", "0.1.4")}`,
    ]);
    expect(fs.readdirSync(parent)).toEqual(["report.json"]);
    const read = installReportAt(report);
    expect({ ...read, timing: null }).toEqual({
      schema: "libredb.provider-install-report/1",
      mode: "trial",
      outcome: "would-write",
      set,
      out,
      setDigest: `sha256:${digest}`,
      catalog: { pinned: { version: "1.3.0", sequence: 14 }, newest: { version: "1.3.0", sequence: 14 } },
      packages: [
        {
          name: REDIS,
          version: "0.1.4",
          integrity: recordedIntegrity("redis", "0.1.4"),
          outcome: "passed",
          engines: ["redis"],
          unpackedSize: read.packages[0]?.unpackedSize ?? -1,
          native: false,
          stateDirectory: false,
          ungrantedEngines: ["redis"],
          lockDigest: read.packages[0]?.lockDigest ?? "",
          manifest: recordedManifest("redis", "0.1.4"),
        },
      ],
      refusals: [],
      timing: null,
    });
    expect(read.packages[0]?.lockDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(read.timing.durationMs).toBeGreaterThanOrEqual(read.timing.admissionMs ?? Number.POSITIVE_INFINITY);
    expect(Date.parse(read.timing.startedAt)).toBeLessThanOrEqual(Date.now());
    // The unpacked size is the bytes of the package's files, as an install writes them.
    const installed = fresh("out");
    expect((await run(["--set", set, "--out", installed])).code).toBe(0);
    expect(read.packages[0]?.unpackedSize).toBe(fileBytes(path.join(installed, ...REDIS.split("/"), "0.1.4")));
  });

  test("a set whose package states a name of a bundled one is refused for that package alone, the bundled one not named", async () => {
    // The recorded redis package states the fence alias of this bundled package, which keeps it.
    const [alias] = JSON.parse(Buffer.from(recordedManifest("redis", "0.1.4"), "base64").toString("utf8")).engines[0]
      .editor.fenceAliases as string[];
    const holder: SessionPackage = {
      name: "@libredb/provider-holder",
      engine: "acmeholder",
      edit: (engine) => {
        engine.editor.fenceAliases = [alias as string];
      },
    };
    const parent = fresh("trial");
    fs.mkdirSync(parent);
    const report = path.join(parent, "report.json");
    const set = writeSet([{ name: REDIS, version: "0.1.4" }]);
    const result = await run(
      ["--set", set, "--out", path.join(parent, "set-a"), "--trial", "--report", report],
      channel({ bundled: lockedDirectory([holder]) }),
    );
    const refusal = `install-admission: ${REDIS}@0.1.4: the child admission refused it as PROVIDER_CATALOG_CONFLICT (fence-alias)`;
    expect([result.code, result.err]).toEqual([1, [refusal, "providers:install wrote nothing to --out"]]);
    const read = installReportAt(report);
    expect([read.outcome, lines(read.refusals), read.packages.map((pkg) => [pkg.name, pkg.outcome])]).toEqual([
      "refused",
      [refusal],
      [[REDIS, "refused"]],
    ]);
    expect(fs.readdirSync(parent)).toEqual(["report.json"]);
  });

  test("--out is checked as for an install: one that exists is refused, and --owned-out removes it as before", async () => {
    const set = writeSet([{ name: REDIS, version: "0.1.4" }]);
    const parent = fresh("trial");
    const out = path.join(parent, "set-a");
    fs.mkdirSync(out, { recursive: true });
    const refused = await run(["--set", set, "--out", out, "--trial"]);
    expect(refused).toEqual({
      code: 1,
      out: [],
      err: [
        `install-output: ${out}: --out exists, and the installer writes only a directory that does not`,
        "providers:install wrote nothing to --out",
      ],
    });
    const owned = await run(["--set", set, "--out", out, "--trial", "--owned-out"]);
    expect(owned.code).toBe(0);
    expect(owned.out[0]).toBe(`providers:install: --owned-out removed ${out}, the --out of an earlier run (directory)`);
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("a trial the rules refuse exits 1 and its report holds every refusal, each package's outcome and the facts read", async () => {
    const set = writeSet([
      { name: "@libredb/provider-db2", version: "0.1.4" },
      { name: REDIS, version: "0.1.4" },
    ]);
    const report = `${fresh("report")}.json`;
    const result = await run(["--set", set, "--out", fresh("out"), "--trial", "--report", report]);
    expect(result.code).toBe(1);
    const read = installReportAt(report);
    expect([read.mode, read.outcome, read.timing.admissionMs]).toEqual(["trial", "refused", null]);
    expect(lines(read.refusals)).toEqual(result.err.slice(0, -1));
    expect(read.refusals.map((refusal) => refusal.rule)).toEqual([
      "install-dependencies",
      "install-native",
      "install-native",
    ]);
    expect(read.packages.map((pkg) => [pkg.name, pkg.outcome, pkg.engines, pkg.native, pkg.ungrantedEngines])).toEqual([
      ["@libredb/provider-db2", "refused", ["db2"], true, null],
      [REDIS, "passed", ["redis"], false, null],
    ]);
    // Each verified tarball's manifest is reported, a refused package's too; no lock was written, so no lock digest.
    expect(read.packages.map((pkg) => [pkg.lockDigest, pkg.manifest])).toEqual([
      [null, recordedManifest("db2", "0.1.4")],
      [null, recordedManifest("redis", "0.1.4")],
    ]);
  });
});

describe("the report, --report", () => {
  test("an install writes its report: written, each package's engines left ungranted without --grants, and none with a grant", async () => {
    const report = `${fresh("report")}.json`;
    const out = fresh("out");
    const set = writeSet([{ name: REDIS, version: "0.1.4" }]);
    const result = await run(["--set", set, "--out", out, "--report", report]);
    expect(result.code).toBe(0);
    const read = installReportAt(report);
    expect([read.mode, read.outcome, read.packages[0]?.ungrantedEngines]).toEqual(["install", "written", ["redis"]]);
    const lock = JSON.parse(fs.readFileSync(path.join(out, "providers.lock.json"), "utf8"));
    // The lock digest is the written lock entry's, the digest a grant register row is keyed by.
    expect(read.packages[0]?.lockDigest).toBe(lock.entries[0].digest);
    const grants = `${fresh("grants")}.json`;
    fs.writeFileSync(grants, JSON.stringify([packageRow(lock.entries[0], "redis")]));
    const granted = `${fresh("report")}.json`;
    const second = await run(["--set", set, "--out", fresh("out"), "--grants", grants, "--report", granted]);
    expect(second.code).toBe(0);
    expect(installReportAt(granted).packages[0]?.ungrantedEngines).toEqual([]);
  });

  test("a grant the written lock refuses is refused as install-lock in the report, with the lock command's reason", async () => {
    const grants = `${fresh("grants")}.json`;
    const digest = `sha256:${"0".repeat(64)}`;
    fs.writeFileSync(grants, JSON.stringify([packageRow({ name: REDIS, version: "0.1.4", digest }, "redis")]));
    const report = `${fresh("report")}.json`;
    const out = fresh("out");
    const result = await run([
      "--set",
      writeSet([{ name: REDIS, version: "0.1.4" }]),
      "--out",
      out,
      "--grants",
      grants,
      "--report",
      report,
    ]);
    expect(result.code).toBe(1);
    const read = installReportAt(report);
    expect(read.outcome).toBe("refused");
    expect(read.refusals).toHaveLength(1);
    expect(read.refusals[0]?.rule).toBe("install-lock");
    expect(read.refusals[0]?.subject).toBe(stagingDirectory(out));
    // The sentence is the lock command's own line, which names the grants file.
    expect(read.refusals[0]?.sentence).toStartWith(
      `providers:lock: ${grants}: row 0 grants redis of ${REDIS} 0.1.4 under the digest ${digest}`,
    );
    expect(result.err.at(-1)).toBe("providers:install wrote nothing to --out");
    expect(fs.existsSync(out)).toBe(false);
  });

  test("a refusal of the child admission names its package in the report", async () => {
    const program = `${fresh("admit")}.mjs`;
    const result = {
      schema: "libredb.provider-admission/1",
      admitted: false,
      lock: null,
      refusals: [{ directory: "operator", name: REDIS, version: "0.1.4", code: "C", rule: "r" }],
    };
    fs.writeFileSync(
      program,
      `import fs from "node:fs";\nfs.writeFileSync(process.argv[process.argv.indexOf("--result") + 1], ${JSON.stringify(JSON.stringify(result))});\nprocess.exit(3);\n`,
    );
    const report = `${fresh("report")}.json`;
    const refused = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out"), "--trial", "--report", report],
      channel({ admitProgram: program }),
    );
    expect(refused.code).toBe(1);
    const read = installReportAt(report);
    expect(lines(read.refusals)).toEqual([
      `install-admission: ${REDIS}@0.1.4: the child admission refused it as C (r)`,
    ]);
    expect(read.packages[0]?.outcome).toBe("refused");
    expect(read.timing.admissionMs).not.toBeNull();
  });

  test("a registry failure writes its report, exit 3, the URL its subject and the packages not judged", async () => {
    const url = tarballUrl(REDIS, "0.1.4");
    const report = `${fresh("report")}.json`;
    const result = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out"), "--report", report],
      channel({ failing: url }),
    );
    expect(result.code).toBe(3);
    const read = installReportAt(report);
    expect([read.outcome, lines(read.refusals), read.packages[0]?.outcome]).toEqual([
      "registry-failed",
      [`install-registry: ${url}: the connection was reset`],
      "not-judged",
    ]);
    expect(read.catalog.pinned).toEqual({ version: "1.3.0", sequence: 14 });
  });

  test("a stop of exit 2 after the command line was read writes its report as invocation-failed", async () => {
    const report = `${fresh("report")}.json`;
    const result = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out"), "--report", report],
      channel({ bundled: undefined }),
    );
    expect(result.code).toBe(2);
    const read = installReportAt(report);
    expect([read.outcome, read.setDigest, read.packages]).toEqual(["invocation-failed", null, []]);
    expect(lines(read.refusals)).toEqual([
      "install-invocation: LIBREDB_BUNDLED_PROVIDERS_DIR: it does not name an absolute directory; it names Studio's bundled providers directory, which the installed packages are checked against",
    ]);
    const missing = path.join(scratch, "no-such-set.json");
    const unread = `${fresh("report")}.json`;
    expect((await run(["--set", missing, "--out", fresh("out"), "--report", unread])).code).toBe(2);
    expect(lines(installReportAt(unread).refusals)).toEqual([
      `install-invocation: ${missing}: the set file cannot be read (ENOENT)`,
    ]);
  });

  test("a report file that exists, or whose parent does not, stops with exit 2 before anything is read or fetched", async () => {
    const existing = `${fresh("report")}.json`;
    fs.writeFileSync(existing, "kept");
    const over = channel();
    const out = fresh("out");
    const set = writeSet([{ name: REDIS, version: "0.1.4" }]);
    expect(await run(["--set", set, "--out", out, "--report", existing], over)).toEqual({
      code: 2,
      out: [],
      err: [
        `providers:install: ${existing}: the report file exists, and the installer writes only a report that does not`,
      ],
    });
    expect(fs.readFileSync(existing, "utf8")).toBe("kept");
    const orphan = path.join(scratch, "no-parent", "report.json");
    expect((await run(["--set", set, "--out", out, "--report", orphan], over)).err).toEqual([
      `providers:install: ${orphan}: the parent of the report file is not a directory`,
    ]);
    expect(over.reads).toEqual([]);
  });

  test("a report that cannot be written is raised, never ignored, and leaves no temporary file", async () => {
    const parent = fresh("report");
    fs.mkdirSync(parent);
    const report = path.join(parent, "report.json");
    const real = fs.renameSync;
    const rename = spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (to !== report) return real(from, to);
      throw Object.assign(new Error("planted EXDEV"), { code: "EXDEV" });
    });
    try {
      await expect(
        run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out"), "--report", report]),
      ).rejects.toThrow("planted EXDEV");
    } finally {
      rename.mockRestore();
    }
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("the report appears whole in its place, and replaces what came to stand there during the run", async () => {
    const parent = fresh("report");
    fs.mkdirSync(parent);
    const report = path.join(parent, "report.json");
    const over = channel();
    const fetch: RegistryFetch = (url, byteLimit) => {
      fs.writeFileSync(report, "another's\n");
      return over.fetch(url, byteLimit);
    };
    const seen: string[] = [];
    const real = fs.fsyncSync;
    const sync = spyOn(fs, "fsyncSync").mockImplementation((descriptor) => {
      if (fs.readdirSync(parent).length > 1) seen.push(fs.readFileSync(report, "utf8"));
      real(descriptor);
    });
    try {
      const argv = ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out"), "--report", report];
      expect((await run(argv, { ...over, fetch })).code).toBe(0);
    } finally {
      sync.mockRestore();
    }
    // The one sync beside the report is that of its temporary file, and the old file still stood whole.
    expect(seen).toEqual(["another's\n"]);
    expect(fs.readdirSync(parent)).toEqual(["report.json"]);
    expect(installReportAt(report).outcome).toBe("written");
  });
});

describe("the catalog command, providers catalog", () => {
  /** Runs the catalog command; answers its exit code and every line it printed. */
  async function catalogRun(
    argv: readonly string[],
    over: InstallChannel = channel(),
  ): Promise<{ code: number; out: string[]; err: string[] }> {
    const out: string[] = [];
    const err: string[] = [];
    const spies = [
      spyOn(console, "log").mockImplementation((line: unknown) => {
        out.push(String(line));
      }),
      spyOn(console, "error").mockImplementation((line: unknown) => {
        err.push(String(line));
      }),
    ];
    try {
      return { code: await catalog(argv, over), out, err };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  test("the newest catalog is verified and each row reported installable here or not, with the rule that would refuse it", async () => {
    const report = `${fresh("report")}.json`;
    const bundled = lockedDirectory([{ name: "@libredb/provider-keyvalue", engine: "redis" }]);
    const over = channel({ responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.1"), bundled });
    const result = await catalogRun(["--report", report], over);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const read = catalogReportAt(report);
    expect([read.outcome, read.catalog, read.refusals]).toEqual([
      "read",
      { version: "1.3.1", sequence: 15, integrity: CATALOG_1_3_1.integrity },
      [],
    ]);
    expect(read.rows.map((row) => [row.name, row.version, row.installable, row.reasons.map((r) => r.rule)])).toEqual([
      ["@libredb/provider-db2", "0.1.4", false, ["install-native"]],
      ["@libredb/provider-opcua", "0.1.4", false, ["install-state-directory"]],
      [REDIS, "0.1.4", false, ["install-bundled-engine"]],
      [REDIS, "0.1.1", false, ["install-withdrawn", "install-bundled-engine"]],
      [REDIS, "0.1.0", false, ["install-bundled-engine"]],
    ]);
    expect(read.rows[3]?.reasons[0]?.sentence).toBe(
      "the catalog @libredb/provider-catalog@1.3.1 withdraws this version: superseded by 0.1.4 (advisory none)",
    );
    expect(read.rows[0]?.row.unpackedSize).toBe(334923);
    expect(result.out).toEqual([
      `Catalog ${CATALOG_PACKAGE}@1.3.1 sequence 15`,
      "@libredb/provider-db2 0.1.4 not installable: install-native",
      "@libredb/provider-opcua 0.1.4 not installable: install-state-directory",
      `${REDIS} 0.1.4 not installable: install-bundled-engine`,
      `${REDIS} 0.1.1 not installable: install-withdrawn, install-bundled-engine`,
      `${REDIS} 0.1.0 not installable: install-bundled-engine`,
      `Wrote ${report}`,
    ]);
    // Only the newest catalog is read: its packument and its tarball.
    expect(over.reads).toEqual([packumentOf(CATALOG_PACKAGE), tarballUrl(CATALOG_PACKAGE, "1.3.1")]);
  });

  test("a row is installable when no rule refuses it, and a bundled name and a contract are named", async () => {
    const report = `${fresh("report")}.json`;
    const text = fs.readFileSync(path.join(FIXTURES, "catalog-1.3.0.json"), "utf8");
    const document = JSON.parse(text);
    document.packages[REDIS]["0.1.0"].contract = "0.2";
    const changed = catalogVersion("1.3.0", JSON.stringify(document));
    const bundled = lockedDirectory([{ name: "@libredb/provider-opcua", engine: "acmeopcua" }]);
    const over = channel({ responses: registryResponses([changed], "1.3.0"), bundled });
    expect((await catalogRun([`--report=${report}`], over)).code).toBe(0);
    const rows = catalogReportAt(report).rows.map((row) => [
      row.version,
      row.installable,
      row.reasons.map((r) => r.rule),
    ]);
    expect(rows).toEqual([
      ["0.1.4", false, ["install-native"]],
      ["0.1.4", false, ["install-state-directory", "install-bundled-name"]],
      ["0.1.4", true, []],
      ["0.1.1", true, []],
      ["0.1.0", false, ["install-contract"]],
    ]);
  });

  test("a newest catalog that fails a check is refused, exit 1, with its refusals in the report and no rows", async () => {
    const responses = registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.1");
    const packument = JSON.parse(new TextDecoder().decode(responses.get(packumentOf(CATALOG_PACKAGE))));
    packument.versions["1.3.1"].dist.signatures = [];
    responses.set(packumentOf(CATALOG_PACKAGE), new TextEncoder().encode(JSON.stringify(packument)));
    const report = `${fresh("report")}.json`;
    const result = await catalogRun(["--report", report], channel({ responses }));
    expect(result.code).toBe(1);
    const read = catalogReportAt(report);
    expect([read.outcome, read.catalog, read.rows]).toEqual(["refused", null, []]);
    expect(read.refusals[0]?.rule).toBe("install-registry-signature");
    expect(result.err).toEqual([...lines(read.refusals), "providers:catalog read no catalog"]);
    const untagged = registryResponses([CATALOG_1_3_0], "1.3.0");
    const tagless = JSON.parse(new TextDecoder().decode(untagged.get(packumentOf(CATALOG_PACKAGE))));
    tagless["dist-tags"] = {};
    untagged.set(packumentOf(CATALOG_PACKAGE), new TextEncoder().encode(JSON.stringify(tagless)));
    const latest = `${fresh("report")}.json`;
    expect((await catalogRun(["--report", latest], channel({ responses: untagged }))).code).toBe(1);
    expect(lines(catalogReportAt(latest).refusals)).toEqual([
      `install-catalog-rollback: ${CATALOG_PACKAGE}: the registry names no latest version of the catalog, so its newest withdrawals cannot be read`,
    ]);
  });

  /** A pack file of `catalogAt` alone, which the stand-in provenance check answers for. */
  function catalogPack({ version, integrity, tarball }: CatalogVersion): string {
    const file = `${fresh("pack")}.json`;
    const archive = Buffer.from(tarball).toString("base64");
    fs.writeFileSync(file, packText({ catalog: { version, integrity, archive, proof: null }, packages: [] }));
    return file;
  }

  test("with --from it answers the newer of the pack's catalog and the registry's, and --keep writes the registry's alone", async () => {
    const both = [CATALOG_1_3_0, CATALOG_1_3_1];
    const cases = [
      // The pack's, the registry's newest, the one answered, whether it is kept, what the registry was asked for.
      [CATALOG_1_3_0, "1.3.1", CATALOG_1_3_1, true, ["packument", "tarball"]],
      [CATALOG_1_3_1, "1.3.0", CATALOG_1_3_1, false, ["packument", "tarball"]],
      [CATALOG_1_3_1, "1.3.1", CATALOG_1_3_1, false, ["packument"]],
    ] as const;
    for (const [inPack, latest, answered, kept, asked] of cases) {
      const [report, keep] = [`${fresh("report")}.json`, `${fresh("keep")}.json`];
      const over = channel({ responses: registryResponses(both, latest) });
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      const result = await catalogRun(["--report", report, "--from", catalogPack(inPack), "--keep", keep], over);
      expect([result.code, result.err]).toEqual([0, []]);
      const { version, integrity } = answered;
      expect(catalogReportAt(report).catalog).toEqual({ version, integrity, sequence: 15 });
      const urls = { packument: packumentOf(CATALOG_PACKAGE), tarball: tarballUrl(CATALOG_PACKAGE, latest) };
      expect(over.reads).toEqual(asked.map((what) => urls[what]));
      expect(fs.existsSync(keep)).toBe(kept);
      expect(result.out[0]).toBe(
        kept
          ? `providers:catalog: wrote the pack ${keep}: catalog 1.3.1, packages: 0`
          : `providers:catalog: the run read no catalog and no package from the registry that it uses, so no pack is written to ${keep}`,
      );
      if (kept) expect(fs.readFileSync(keep)).toEqual(fs.readFileSync(catalogPack(CATALOG_1_3_1)));
    }
  });

  test("with --offline it answers the pack's catalog without a request, and refuses one it cannot prove", async () => {
    const over = channel({ verifiedCatalogs: ["1.3.1"] });
    const report = `${fresh("report")}.json`;
    expect((await catalogRun(["--report", report, "--from", catalogPack(CATALOG_1_3_0), "--offline"], over)).code).toBe(
      0,
    );
    expect(catalogReportAt(report).catalog?.version).toBe("1.3.0");
    const refused = `${fresh("report")}.json`;
    const result = await catalogRun(["--report", refused, "--from", catalogPack(CATALOG_1_3_1), "--offline"], over);
    expect(result).toEqual({
      code: 1,
      out: [],
      err: [
        `install-pack-catalog: ${CATALOG_PACKAGE}@1.3.1: the pack's catalog is not proven (the registry lists no attestations for this version), and --offline asks no registry`,
        "providers:catalog read no catalog",
      ],
    });
    expect(catalogReportAt(refused).outcome).toBe("refused");
    const notPack = `${fresh("pack")}.json`;
    fs.writeFileSync(notPack, "[]");
    const shape = await catalogRun(["--report", `${fresh("report")}.json`, "--from", notPack], over);
    expect([shape.code, shape.err[0], over.reads]).toEqual([1, `install-pack: ${notPack}:  is wrong-type`, []]);
  });

  test("with an unproven --from it asks the registry and says why, and a --keep file that exists or a registry out of time stops it", async () => {
    const report = `${fresh("report")}.json`;
    const over = channel({ verifiedCatalogs: ["1.3.1"] });
    const unproven = await catalogRun(["--report", report, "--from", catalogPack(CATALOG_1_3_1)], over);
    expect([unproven.code, unproven.out[0], catalogReportAt(report).catalog?.version]).toEqual([
      0,
      `providers:catalog: ${CATALOG_PACKAGE}@1.3.1: the pack's catalog is not proven (the registry lists no attestations for this version), so the registry is asked for it`,
      "1.3.0",
    ]);
    const stopped = `${fresh("report")}.json`;
    expect(await catalogRun(["--report", stopped, "--keep", report])).toEqual({
      code: 2,
      out: [],
      err: [`providers:catalog: ${report}: the pack file exists, and the installer writes only a pack that does not`],
    });
    expect([catalogReportAt(stopped).outcome, lines(catalogReportAt(stopped).refusals)]).toEqual([
      "invocation-failed",
      [`install-invocation: ${report}: the pack file exists, and the installer writes only a pack that does not`],
    ]);
    const waiting: RegistryFetch = (url, _, signal) =>
      new Promise((__, reject) => {
        signal?.addEventListener("abort", () => reject(new RegistryReadError(url, "aborted")));
        // The signal's own timer keeps no process alive, and this fetch has no socket that would.
        setTimeout(() => reject(new Error("the signal never came")), 20_000);
      });
    const late = await catalogRun(
      ["--report", `${fresh("report")}.json`, "--registry-seconds=1"],
      channel({ fetch: waiting }),
    );
    expect([late.code, late.err[0]]).toEqual([
      3,
      `providers:catalog: ${packumentOf(CATALOG_PACKAGE)}: the 1 s of --registry-seconds ran out`,
    ]);
  });

  test("a registry failure exits 3 and a missing bundled directory 2, each with its report; a bad command line is the usage", async () => {
    const failing = `${fresh("report")}.json`;
    const failed = await catalogRun(["--report", failing], channel({ failing: packumentOf(CATALOG_PACKAGE) }));
    expect(failed.code).toBe(3);
    expect(failed.err).toEqual([
      `providers:catalog: ${packumentOf(CATALOG_PACKAGE)}: the connection was reset`,
      "providers:catalog read no catalog",
    ]);
    expect(catalogReportAt(failing).outcome).toBe("registry-failed");
    const unset = `${fresh("report")}.json`;
    expect((await catalogRun(["--report", unset], channel({ bundled: "relative" }))).code).toBe(2);
    expect(catalogReportAt(unset).outcome).toBe("invocation-failed");
    for (const argv of [
      [],
      ["--report"],
      ["--report", "r.json"],
      ["--report", "/r", "--report", "/r"],
      ["--out", "/o"],
      ["--report", "/r", "--offline"],
      ["--report", "/r", "--registry-seconds", "0"],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each run spies on the console, so they cannot overlap.
      expect([argv, await catalogRun(argv)]).toEqual([argv, { code: 2, out: [], err: [USAGE] }]);
    }
    const existing = `${fresh("report")}.json`;
    fs.writeFileSync(existing, "");
    expect((await catalogRun(["--report", existing])).err).toEqual([
      `providers:catalog: ${existing}: the report file exists, and the installer writes only a report that does not`,
    ]);
  });

  test("a checkout runs the catalog command as bun run providers:catalog, which prints the usage for any other command line", () => {
    const run = Bun.spawnSync([process.execPath, "run", "--silent", "providers:catalog", "--", "--bogus"], {
      cwd: REPOSITORY_ROOT,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    assertOwnExit(run, "the installer's command line");
    expect([run.exitCode, run.stdout.toString(), run.stderr.toString()]).toEqual([2, "", `${USAGE}\n`]);
  }, 60_000);
});
