/**
 * The provider installer (scripts/providers-install.ts): a provider set is read, the catalog it pins and the registry's
 * newest catalog are fetched and verified, each package is fetched, verified and judged by every rule, and only a set
 * with no refusal is extracted, locked, admitted in a throwaway child and renamed into `--out`. Exit 0 written, 1
 * refused with every refusal printed as `<rule-id>: <subject>: <sentence>`, 2 usage, 3 a registry read failed.
 *
 * Every case runs offline: the registry is tests/helpers/provider-install-registry.ts, the recorded responses of redis,
 * opcua and db2 and a catalog package built from the recorded catalog documents. The four checks run for real on every
 * provider package; the catalog package, which is not published yet, is signed by a key the helper generates and its
 * provenance check answers for it alone. The child admission is the real one (scripts/providers-admit.ts, run under
 * this process's runtime) wherever a set reaches it, and a planted program where a case needs its refusal or its
 * failure. The bundled providers directory is a fixture one, locked by the lock command, so redis is not in it.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { CATALOG_PACKAGE } from "@/lib/provider-install/package-rules";
import { stagingDirectory } from "@/lib/provider-install/staging";
import { PINNED_NPM_KEYS, verifyProvenance } from "@/lib/provider-install/verify";
import { main as lockMain } from "../../../scripts/providers-lock";
import {
  ADMISSION_TIMEOUT_MS,
  defaultChannel,
  type InstallChannel,
  install,
  installArguments,
  RegistryReadError,
  registryFetch,
  USAGE,
} from "../../../scripts/providers-install";
import { type SessionPackage, sessionPackageFiles } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import {
  type CatalogVersion,
  catalogVersion,
  FIXTURES,
  integrityOf,
  registryResponses,
  TEST_REGISTRY_KEY,
  tarballUrl,
} from "../../helpers/provider-install-registry";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const ADMIT_PROGRAM = path.join(REPOSITORY_ROOT, "scripts", "providers-admit.ts");
const TRUSTED_ROOT = path.join(REPOSITORY_ROOT, "src", "lib", "provider-install", "sigstore-trusted-root.json");
const REDIS = "@libredb/provider-redis";

const scratch = fs.realpathSync.native(scratchDirectory("libredb-providers-install-test-"));
let counter = 0;

afterAll(() => {
  removeScratch(scratch);
});

function fresh(label: string): string {
  counter += 1;
  return path.join(scratch, `${label}-${counter}`);
}

/** A providers directory holding `packages` at 1.0.0, locked by the lock command. */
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
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(lockMain(["--dir", providers])).toBe(0);
  } finally {
    log.mockRestore();
  }
  return providers;
}

const BUNDLED = lockedDirectory([{ name: "@libredb/provider-shipped", engine: "acmeshipped" }]);

const CATALOG_1_3_0 = catalogVersion("1.3.0");
const CATALOG_1_3_1 = catalogVersion("1.3.1");

/** The integrity of a recorded provider version, read from its tarball. */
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
    // The catalog package is not published yet, so no provenance is recorded for it: its check passes unless the case
    // names the version in `verifiedCatalogs`, whose provenance is then checked for real and refused.
    provenance: (id, integrity, attestations, trust) =>
      id.name === CATALOG_PACKAGE && !verifiedCatalogs.includes(id.version)
        ? null
        : verifyProvenance(id, integrity, attestations, trust),
    fetch: async (url, byteLimit) => {
      reads.push(url);
      if (url === options.failing) throw new RegistryReadError(url, "the connection was reset");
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
      ]),
    ).toEqual({ set, out: "/o", grants: "/g", previous: "/p", trustedRoot: "/t", ownedOut: true });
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
      timeout: 60_000,
    });
    expect([run.exitCode, run.stdout.toString(), run.stderr.toString()]).toEqual([2, "", `${USAGE}\n`]);
  });

  test("the usage lists both subcommands of every channel", () => {
    expect(USAGE).toContain("libredb-studio providers lock --dir <absolute directory>");
    expect(USAGE).toContain(
      "libredb-studio providers install --set <absolute file> --out <absolute directory> [--grants <absolute file>] [--previous <absolute directory>] [--sigstore-trusted-root <absolute file>] [--owned-out]",
    );
    expect(USAGE).toContain("bun run providers:install --");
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
        err: [`providers:lock: ${grants}: ${sentence}`, "providers:install wrote nothing"],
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
      "providers:install wrote nothing",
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
      "providers:install wrote nothing",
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

  test("without --owned-out the same --out and leftover are each refused, and both are kept", async () => {
    const parent = fresh("owned");
    const out = path.join(parent, "set-a");
    fs.mkdirSync(out, { recursive: true });
    const kept = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out]);
    expect(kept.err).toEqual([
      `install-output: ${out}: --out exists, and the installer writes only a directory that does not`,
      "providers:install wrote nothing",
    ]);
    fs.rmdirSync(out);
    const leftover = path.join(parent, ".providers-install.set-a.4242.tmp");
    fs.mkdirSync(leftover);
    const refused = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out]);
    expect(refused.err).toEqual([
      `install-output: ${leftover}: an earlier run left this staging directory of --out; remove it once no install is writing the parent`,
      "providers:install wrote nothing",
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
      "providers:install wrote nothing",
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
    expect(tampered.err.slice(1)).toEqual(["providers:install wrote nothing"]);
    const unpublished = await run(["--set", writeSet([{ name: REDIS, version: "0.1.0" }]), "--out", fresh("out")]);
    expect(unpublished.err).toEqual([
      `install-trusted-publisher: ${REDIS}@0.1.0: the registry states no GitHub trusted publisher for this version (_npmUser.trustedPublisher.id is undefined)`,
      "providers:install wrote nothing",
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
      "providers:install wrote nothing",
    ]);
  });

  test("a version the newest catalog withdraws is refused, and a pinned catalog newer than the newest is a rollback", async () => {
    const withdrawn = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.1" }]), "--out", fresh("out")],
      channel({ responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.1") }),
    );
    expect(withdrawn.err).toEqual([
      `install-withdrawn: ${REDIS}@0.1.1: the catalog @libredb/provider-catalog@1.3.1 withdraws this version: superseded by 0.1.4 (advisory none)`,
      "providers:install wrote nothing",
    ]);
    const rollback = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }], CATALOG_1_3_1), "--out", fresh("out")],
      channel({ responses: registryResponses([CATALOG_1_3_0, CATALOG_1_3_1], "1.3.0") }),
    );
    expect(rollback.err).toEqual([
      `install-catalog-rollback: ${CATALOG_PACKAGE}@1.3.1: its sequence 15 is above the sequence 14 of the registry's newest catalog 1.3.0`,
      "providers:install wrote nothing",
    ]);
  });

  test("a catalog that fails its verification, holds no catalog.json or one the reader refuses is refused, and no package is judged against it", async () => {
    const wrongPin = { ...CATALOG_1_3_0, integrity: CATALOG_1_3_1.integrity };
    const pin = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }], wrongPin), "--out", fresh("out")]);
    // The registry signs its own integrity, not the set's, so the signature check refuses the wrong pin too.
    expect(pin.err).toHaveLength(3);
    expect(pin.err[0]).toStartWith(`install-integrity: ${CATALOG_PACKAGE}@1.3.0: the tarball's sha512 is`);
    expect(pin.err[1]).toStartWith(`install-registry-signature: ${CATALOG_PACKAGE}@1.3.0: signature 0 by key`);
    expect(pin.err[2]).toBe("providers:install wrote nothing");
    const empty = catalogVersion("1.3.0", "");
    const noFile = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }], empty), "--out", fresh("out")],
      channel({ responses: registryResponses([empty], "1.3.0") }),
    );
    expect(noFile.err).toEqual([
      `catalog-shape: ${CATALOG_PACKAGE}@1.3.0: the catalog package holds no catalog.json`,
      "providers:install wrote nothing",
    ]);
    const shapeless = catalogVersion("1.3.0", '{"schema":"libredb.provider-catalog/1","sequence":0,"packages":{}}');
    const shape = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }], shapeless), "--out", fresh("out")],
      channel({ responses: registryResponses([shapeless], "1.3.0") }),
    );
    expect(shape.err).toEqual([
      `catalog-shape: ${CATALOG_PACKAGE}@1.3.0: /sequence is out-of-range`,
      "providers:install wrote nothing",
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
        "providers:install wrote nothing",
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
      "providers:install wrote nothing",
    ]);
  });

  test("a name or an engine id the bundled lock holds is refused", async () => {
    const name = lockedDirectory([{ name: REDIS, engine: "acmeredis" }]);
    const byName = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")],
      channel({ bundled: name }),
    );
    expect(byName.err).toEqual([
      `install-bundled-name: ${REDIS}@0.1.4: the bundled providers directory holds a package of this name`,
      "providers:install wrote nothing",
    ]);
    const engine = lockedDirectory([{ name: "@libredb/provider-keyvalue", engine: "redis" }]);
    const byEngine = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", fresh("out")],
      channel({ bundled: engine }),
    );
    expect(byEngine.err).toEqual([
      `install-bundled-engine: ${REDIS}@0.1.4: the bundled package @libredb/provider-keyvalue serves its engine id redis`,
      "providers:install wrote nothing",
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
      "providers:install wrote nothing",
    ]);
    const orphan = path.join(scratch, "no-parent", "out");
    const parent = await run(["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", orphan]);
    expect(parent.err).toEqual([
      `install-output: ${path.dirname(orphan)}: the parent of --out does not exist`,
      "providers:install wrote nothing",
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
      "providers:install wrote nothing",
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
      "providers:install wrote nothing",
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
            "providers:install wrote nothing",
          ],
        },
      ]);
      expect(fs.existsSync(out)).toBe(false);
    }
    expect(leftovers(scratch)).toEqual([]);
  });

  test("a child that does not end within its timeout is killed and refused as install-admission-timeout, and nothing is written", async () => {
    // A top level that never yields: it spins, and ends on its own only after 30 s, so a run without the timeout
    // fails on the test's own timeout instead of leaving a process behind.
    const program = `${fresh("admit")}.mjs`;
    fs.writeFileSync(program, "const end = Date.now() + 30000;\nwhile (Date.now() < end) {}\n");
    const out = fresh("out");
    const started = Date.now();
    const result = await run(
      ["--set", writeSet([{ name: REDIS, version: "0.1.4" }]), "--out", out],
      channel({ admitProgram: program, admissionTimeoutMs: 500 }),
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect({ code: result.code, err: result.err }).toEqual({
      code: 1,
      err: [
        `install-admission-timeout: ${program}: the child admission did not end within 500 ms, so it was killed`,
        "providers:install wrote nothing",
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
      err: [`providers:install: ${url}: the connection was reset`, "providers:install wrote nothing"],
    });
    expect(over.reads.at(-1)).toBe(url);
    expect(fs.existsSync(out)).toBe(false);
  });

  test("registryFetch answers a 200 body up to one byte past its limit, and names any other answer or a refused connection", async () => {
    const server = http.createServer((request, response) => {
      if (request.url === "/ok") response.end("0123456789");
      else {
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

function packumentOf(name: string): string {
  return `https://registry.npmjs.org/${name.replace("/", "%2f")}`;
}
