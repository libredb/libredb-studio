/**
 * The bundled step over the registry (scripts/bundled-providers.ts): the real frozen install of the committed lockfile
 * `distribution/bundled/bun.lock`, from an empty package cache, so every tarball is downloaded and its integrity checked
 * against the lockfile, then the step's own output. Every listed package is placed at its listed version and verified
 * by the bundled lock's read, and each package without native code is placed byte for byte as installed: its lock
 * digest equals the digest the lock command's own sequence computes over the installed package's directory.
 *
 * It needs the network, as the root install does. The step runs in a child process under a timeout and a data size
 * limit of its own (`prlimit --data`, the kernel's RLIMIT_DATA, which Bun's allocator honours and its install and
 * admission children inherit), so a regression that grows or hangs fails this case within its bounds; only Linux has
 * that limit, so the case runs on Linux, where the images and the Linux payloads install the same lockfile.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { readBundledProvidersLock } from "@/lib/provider-host/providers-lock";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { bundledList, BUNDLED_LIST, BUNDLED_LOCKFILE } from "../../scripts/bundled-set.mjs";
import { artifactEntry } from "../../scripts/providers-lock";

const ROOT = fs.realpathSync.native(path.resolve(import.meta.dir, "..", ".."));
/** The child's data size limit: the step measured 0.9 GB at its peak (2026-12-12), its install 39 MB. */
const DATA_LIMIT_BYTES = 4 * 1024 ** 3;
/** The child's time limit: a cold install measured 10.9 s, the whole step about 20 s. */
const TIMEOUT_MS = 300_000;

const scratch = fs.realpathSync.native(scratchDirectory("libredb-bundled-install-test-"));

afterAll(() => {
  removeScratch(scratch);
});

/** A new empty directory under the scratch root. */
function fresh(label: string): string {
  return fs.mkdtempSync(path.join(scratch, `${label}-`));
}

/** Runs `command` under the data size limit and the timeout, with `environment` added; fails naming its exit. */
function bounded(command: readonly string[], cwd: string, environment: Record<string, string>): string {
  const run = spawnSync("prlimit", [`--data=${DATA_LIMIT_BYTES}`, ...command], {
    cwd,
    env: { ...process.env, ...environment },
    timeout: TIMEOUT_MS,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error !== undefined) throw run.error;
  if (run.status !== 0) {
    throw new Error(`${command.join(" ")} exited with ${run.status ?? run.signal}:\n${run.stdout}\n${run.stderr}`);
  }
  return run.stdout;
}

describe.skipIf(process.platform !== "linux")("the bundled install from the registry", () => {
  test(
    "the frozen install of the committed lockfile from an empty cache places every listed package, each without native code byte for byte",
    () => {
      const listed = bundledList(ROOT);
      if (!listed.ok) throw new Error(listed.refusal);
      const out = fresh("out");
      bounded([process.execPath, path.join(ROOT, "scripts", "bundled-providers.ts"), "--out", out], ROOT, {
        BUN_INSTALL_CACHE_DIR: fresh("cache"),
      });

      const read = readBundledProvidersLock(out);
      if (!read.read) throw new Error(read.refusal.sentence);
      expect(read.packages.map((pkg) => [pkg.name, pkg.version, pkg.verified])).toEqual(
        listed.packages
          .map(({ name, version }) => [name, version, true])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      );

      // The same lockfile installed again, from a cache of its own, gives the installed directories to compare.
      const install = fresh("install");
      fs.copyFileSync(path.join(ROOT, ...BUNDLED_LIST.split("/")), path.join(install, "package.json"));
      fs.copyFileSync(path.join(ROOT, ...BUNDLED_LOCKFILE.split("/")), path.join(install, "bun.lock"));
      bounded([process.execPath, "install", "--frozen-lockfile", "--ignore-scripts", "--linker=hoisted"], install, {
        BUN_INSTALL_CACHE_DIR: fresh("cache"),
      });
      const compared: string[] = [];
      for (const pkg of read.packages) {
        if (!pkg.verified) throw new Error(pkg.refusal.sentence);
        const manifest = JSON.parse(fs.readFileSync(path.join(pkg.directory, "libredb-provider.json"), "utf8")) as {
          runtime: { native?: unknown };
        };
        if (manifest.runtime.native !== undefined) continue;
        const installed = artifactEntry(
          path.join(install, "node_modules", ...pkg.name.split("/")),
          { name: pkg.name, version: pkg.version },
          "bundled-install-test",
        );
        if (Array.isArray(installed)) throw new Error(installed.join("\n"));
        expect([pkg.name, installed.digest]).toEqual([pkg.name, pkg.digest]);
        compared.push(pkg.name);
      }
      expect(compared.length).toBeGreaterThan(0);
    },
    TIMEOUT_MS * 2,
  );
});
