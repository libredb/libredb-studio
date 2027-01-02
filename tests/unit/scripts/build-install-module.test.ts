/**
 * The installer's module (scripts/build-install-module.mjs): the provider installer (scripts/providers-install.ts)
 * built into one Node.js ES module that imports only `node:` built-ins, bundles only acorn and the four `@sigstore`
 * packages, carries each one's license text in its leading comment (the vendored text for `@sigstore/verify`, which
 * publishes no license file), exports `main`, `catalog` and `USAGE` alone, runs nothing when it is imported, and run as a
 * program runs `install` or `catalog` with the arguments after it.
 *
 * Each case builds into its own temporary directory with the function the build runs, never into the repository's
 * dist/. The Node.js cases spawn the node on PATH, with a bounded heap and a timeout. No case reaches the registry: a run
 * that would fetch is tests/unit/scripts/providers-install.test.ts's, over recorded responses. One case installs from a
 * pack of recorded packages without the network, beside the admission module the build puts next to this one.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { moduleSpecifiers } from "../../../scripts/check-lib-load.mjs";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { packText } from "@/lib/provider-install/pack";
import { buildAdmitModule } from "../../../scripts/build-admit-module.mjs";
import {
  buildInstallModule,
  INSTALL_BUNDLED_PACKAGES,
  VENDORED_LICENSES,
  vendoredLicenseFile,
} from "../../../scripts/build-install-module.mjs";
import { USAGE } from "../../../scripts/providers-install";
import { removeScratch, scratchDirectory, writeLock } from "../../helpers/provider-artifacts";
import { FIXTURES, integrityOf, RECORDED_CATALOG } from "../../helpers/provider-install-registry";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const scratch = fs.realpathSync.native(scratchDirectory("libredb-build-install-module-"));

let built: { outfile: string; inputs: string[]; imports: string[]; packages: string[] };

beforeAll(async () => {
  built = await buildInstallModule({
    root: REPOSITORY_ROOT,
    outfile: path.join(scratch, "module", "providers-install.mjs"),
  });
});

afterAll(() => {
  removeScratch(scratch);
});

/** Runs `source` as an ES module in a Node.js child with `env` over this process's own, less the bundled directory. */
function runNode(
  source: string,
  env: Record<string, string> = {},
): { status: number | null; out: string[]; err: string[] } {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv.LIBREDB_BUNDLED_PROVIDERS_DIR;
  const run = spawnSync("node", ["--max-old-space-size=256", "--input-type=module", "-e", source], {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...childEnv, ...env },
  });
  if (run.error) throw run.error;
  const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
  return { status: run.status, out: lines(run.stdout), err: lines(run.stderr) };
}

/** A root holding only `node_modules/<name>/` with `files`, for a build of a planted entry. */
function plantedRoot(label: string, name: string, files: Record<string, string>): string {
  const root = path.join(scratch, label);
  const into = path.join(root, "node_modules", ...name.split("/"));
  fs.mkdirSync(into, { recursive: true });
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(into, file), text);
  return root;
}

describe("the installer's module", () => {
  test("the built module imports only node: built-ins, bundles only its allowlist's packages and holds the installer", async () => {
    const text = fs.readFileSync(built.outfile, "utf8");
    const { specifiers, computed } = await moduleSpecifiers(text, "providers-install.mjs");
    // The installer spawns its child admission and imports nothing computed, so lib:load holds it to no exception.
    expect(computed).toEqual([]);
    expect(specifiers.every((specifier) => specifier.startsWith("node:"))).toBe(true);
    expect(built.imports.every((specifier) => specifier.startsWith("node:"))).toBe(true);
    expect(built.packages).toEqual([...INSTALL_BUNDLED_PACKAGES].sort());
    expect(built.inputs).toContain("scripts/providers-install.ts");
    expect(built.inputs).toContain("src/lib/provider-install/verify.ts");
    expect(text.startsWith("#!")).toBe(false);
  });

  test("the built module begins with each bundled package's license text, and @sigstore/verify's is the vendored text", () => {
    const text = fs.readFileSync(built.outfile, "utf8");
    const comment = text.slice(0, text.indexOf("*/") + 2);
    for (const name of built.packages) {
      const directory = path.join(REPOSITORY_ROOT, "node_modules", ...name.split("/"));
      const { version } = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
      const license = fs.readdirSync(directory).find((file) => /^licen[cs]e(\.(md|txt))?$/i.test(file));
      const notice =
        license === undefined
          ? fs.readFileSync(vendoredLicenseFile(REPOSITORY_ROOT, name, version), "utf8")
          : fs.readFileSync(path.join(directory, license), "utf8");
      expect([name, comment.includes(`${name} ${version}:\n\n${notice.trimEnd()}\n`)]).toEqual([name, true]);
    }
    expect(fs.readdirSync(path.join(REPOSITORY_ROOT, "node_modules", "@sigstore", "verify"))).not.toContain("LICENSE");
  });

  test("the vendored license of @sigstore/verify names its source and is its repository's Apache-2.0 text, byte for byte", () => {
    const verify = path.join(REPOSITORY_ROOT, "node_modules", "@sigstore", "verify");
    const { version, license, repository } = JSON.parse(fs.readFileSync(path.join(verify, "package.json"), "utf8"));
    expect([license, repository.url]).toEqual(["Apache-2.0", "git+https://github.com/sigstore/sigstore-js.git"]);
    const vendored = fs.readFileSync(vendoredLicenseFile(REPOSITORY_ROOT, "@sigstore/verify", version), "utf8");
    const [source, ...rest] = vendored.split("\n");
    expect(source).toBe("Source: https://github.com/sigstore/sigstore-js");
    // @sigstore/core is published from the same repository and ships its LICENSE; the vendored text is that file.
    const core = path.join(REPOSITORY_ROOT, "node_modules", "@sigstore", "core");
    const coreRepository = JSON.parse(fs.readFileSync(path.join(core, "package.json"), "utf8")).repository.url;
    expect(coreRepository).toBe(repository.url);
    expect(rest.join("\n").endsWith(fs.readFileSync(path.join(core, "LICENSE"), "utf8"))).toBe(true);
    expect(VENDORED_LICENSES).toBe("scripts/third-party-licenses");
  });

  test("the build refuses a package outside its allowlist and an import that is not a node: built-in by name, and writes nothing", async () => {
    const outfile = path.join(scratch, "refused", "yaml.mjs");
    await expect(
      buildInstallModule({
        root: REPOSITORY_ROOT,
        outfile,
        entry: 'import { parse } from "yaml";\nexport { parse };\n',
      }),
    ).rejects.toThrow("it bundles the package yaml, which the installer's allowlist does not name");
    await expect(
      buildInstallModule({
        root: REPOSITORY_ROOT,
        outfile,
        entry: 'import missing from "node:no-such-builtin";\nexport { missing };\n',
      }),
    ).rejects.toThrow("it imports node:no-such-builtin, and the installer's module may import node: built-ins alone");
    // A bare built-in name, as the @sigstore packages' CommonJS requires one, is bundled as its node: form.
    const bare = await buildInstallModule({
      root: REPOSITORY_ROOT,
      outfile: path.join(scratch, "bare", "fs.mjs"),
      entry: 'import fs from "fs";\nexport { fs };\n',
    });
    expect(bare.imports).toEqual(["node:fs"]);
    expect(fs.existsSync(outfile)).toBe(false);
  });

  test("the build refuses by name a bundled package with neither a license file nor a vendored text, or a text that ends a comment", async () => {
    const entry = 'import { parse } from "acorn";\nexport { parse };\n';
    const source = "export function parse() { return null; }\n";
    const manifest = JSON.stringify({ name: "acorn", version: "0.0.1", type: "module", main: "index.js" });
    const bare = plantedRoot("no-license", "acorn", { "package.json": manifest, "index.js": source });
    const outfile = path.join(scratch, "licenses", "out.mjs");
    await expect(buildInstallModule({ root: bare, outfile, entry })).rejects.toThrow(
      `${path.join(bare, "node_modules", "acorn")} holds no license file, and ${vendoredLicenseFile(bare, "acorn", "0.0.1")} does not exist`,
    );
    const vendored = vendoredLicenseFile(bare, "acorn", "0.0.1");
    fs.mkdirSync(path.dirname(vendored), { recursive: true });
    fs.writeFileSync(vendored, "Source: https://example.invalid\n\nends a comment */ here\n");
    await expect(buildInstallModule({ root: bare, outfile, entry })).rejects.toThrow(
      `${vendored} holds "*/", so it cannot be written inside a comment.`,
    );
    expect(fs.existsSync(outfile)).toBe(false);
  });

  test("imported under Node.js, the module exports main, catalog and USAGE alone, prints the usage with exit 2 and stops without a bundled directory", () => {
    const url = pathToFileURL(built.outfile).href;
    const imported = runNode(
      `const m = await import(${JSON.stringify(url)}); console.log(JSON.stringify(Object.keys(m).sort()));`,
    );
    expect(imported).toEqual({ status: 0, out: ['["USAGE","catalog","main"]'], err: [] });
    const catalogUsage = runNode(
      `const { catalog } = await import(${JSON.stringify(url)}); process.exitCode = await catalog(["--bogus"]);`,
    );
    expect(catalogUsage).toEqual({ status: 2, out: [], err: USAGE.split("\n") });
    const report = path.join(scratch, "catalog-report.json");
    const catalogUnset = runNode(
      `const { catalog } = await import(${JSON.stringify(url)}); process.exitCode = await catalog(["--report", ${JSON.stringify(report)}]);`,
    );
    expect(catalogUnset).toEqual({
      status: 2,
      out: [],
      err: [
        "providers:catalog: LIBREDB_BUNDLED_PROVIDERS_DIR does not name an absolute directory; it names Studio's bundled providers directory, which the installed packages are checked against",
      ],
    });
    expect(JSON.parse(fs.readFileSync(report, "utf8")).outcome).toBe("invocation-failed");
    const usage = runNode(
      `const { main } = await import(${JSON.stringify(url)}); process.exitCode = await main(["--bogus"]);`,
    );
    expect(usage).toEqual({ status: 2, out: [], err: USAGE.split("\n") });
    const set = path.join(scratch, "set.json");
    const out = path.join(scratch, "out");
    const unset = runNode(
      `const { main } = await import(${JSON.stringify(url)}); process.exitCode = await main(["--set", ${JSON.stringify(set)}, "--out", ${JSON.stringify(out)}]);`,
    );
    expect(unset).toEqual({
      status: 2,
      out: [],
      err: [
        "providers:install: LIBREDB_BUNDLED_PROVIDERS_DIR does not name an absolute directory; it names Studio's bundled providers directory, which the installed packages are checked against",
      ],
    });
    const missing = runNode(
      `const { main } = await import(${JSON.stringify(url)}); process.exitCode = await main(["--set", ${JSON.stringify(set)}, "--out", ${JSON.stringify(out)}]);`,
      { LIBREDB_BUNDLED_PROVIDERS_DIR: scratch },
    );
    expect(missing).toEqual({
      status: 2,
      out: [],
      err: [`providers:install: ${set}: the set file cannot be read (ENOENT)`],
    });
  }, 60_000);

  test("run as a program, the module runs install or catalog with the arguments after it, and any other command prints the usage with exit 2", () => {
    const program = (args: string[]) => {
      const childEnv: NodeJS.ProcessEnv = { ...process.env };
      delete childEnv.LIBREDB_BUNDLED_PROVIDERS_DIR;
      const run = spawnSync("node", ["--max-old-space-size=256", built.outfile, ...args], {
        encoding: "utf8",
        timeout: 30_000,
        env: childEnv,
      });
      if (run.error) throw run.error;
      const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
      return { status: run.status, out: lines(run.stdout), err: lines(run.stderr) };
    };
    expect(program(["install", "--bogus"])).toEqual({ status: 2, out: [], err: USAGE.split("\n") });
    expect(program(["catalog", "--bogus"])).toEqual({ status: 2, out: [], err: USAGE.split("\n") });
    expect(program(["lock"])).toEqual({ status: 2, out: [], err: USAGE.split("\n") });
    expect(program([])).toEqual({ status: 2, out: [], err: USAGE.split("\n") });
    const set = path.join(scratch, "program-set.json");
    const out = path.join(scratch, "program-out");
    expect(program(["install", "--set", set, "--out", out])).toEqual({
      status: 2,
      out: [],
      err: [
        "providers:install: LIBREDB_BUNDLED_PROVIDERS_DIR does not name an absolute directory; it names Studio's bundled providers directory, which the installed packages are checked against",
      ],
    });
  }, 60_000);

  test("run as a program with --from and --offline, the module proves the pack and installs its package", async () => {
    await buildAdmitModule({
      root: REPOSITORY_ROOT,
      outfile: path.join(path.dirname(built.outfile), "providers-admit.mjs"),
    });
    const redis = fs.readFileSync(path.join(FIXTURES, "provider-redis-0.1.4.tgz"));
    const name = "@libredb/provider-redis";
    const { version, integrity, tarball, attestations } = RECORDED_CATALOG;
    const archive = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
    const pack = path.join(scratch, "pack.json");
    const proof = JSON.parse(new TextDecoder().decode(attestations));
    const packages = [{ name, version: "0.1.4", integrity: integrityOf(redis), archive: archive(redis) }];
    fs.writeFileSync(pack, packText({ catalog: { version, integrity, archive: archive(tarball), proof }, packages }));
    const set = path.join(scratch, "pack-set.json");
    fs.writeFileSync(
      set,
      JSON.stringify({
        schema: "libredb.provider-set/1",
        catalog: { version, integrity },
        packages: [{ name, version: "0.1.4", integrity: integrityOf(redis) }],
      }),
    );
    const bundled = path.join(scratch, "bundled");
    fs.mkdirSync(bundled);
    writeLock(bundled, []);
    const out = path.join(scratch, "from-pack");
    const argv = ["install", "--set", set, "--out", out, "--from", pack, "--offline"];
    const run = spawnSync("node", ["--max-old-space-size=256", built.outfile, ...argv], {
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        LIBREDB_BUNDLED_PROVIDERS_DIR: bundled,
        NODE_USE_ENV_PROXY: "1",
        HTTPS_PROXY: `http://127.0.0.1:${REFUSED_LOOPBACK_PORT}`,
      },
    });
    if (run.error) throw run.error;
    // The child admission logs on the same standard error, so the run's own lines are read from standard output.
    expect([run.status, run.stdout]).toEqual([
      0,
      expect.stringContaining(`\nWrote ${out}\n${name} 0.1.4 ${integrityOf(redis)}\n`),
    ]);
    expect(fs.readdirSync(out).sort()).toEqual(["@libredb", "providers.lock.json"]);
  }, 90_000);

  test("under Node.js too, a registry body that stops in the middle is a failed read once its signal is aborted", async () => {
    const source = JSON.stringify(path.join(REPOSITORY_ROOT, "scripts", "providers-install.ts"));
    const { outfile } = await buildInstallModule({
      root: REPOSITORY_ROOT,
      outfile: path.join(scratch, "fetch", "registry-fetch.mjs"),
      entry: `export { registryFetch } from ${source};\n`,
    });
    const run = runNode(`
      import http from "node:http";
      const { registryFetch } = await import(${JSON.stringify(pathToFileURL(outfile).href)});
      const server = http.createServer((request, response) => {
        response.writeHead(200, { "content-length": "100" });
        response.write("half");
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const url = "http://127.0.0.1:" + server.address().port + "/";
      const error = await registryFetch(url, 100, AbortSignal.timeout(300)).catch((thrown) => thrown);
      console.log(error.constructor.name, error.message.replace(url, "<url>"));
      server.closeAllConnections();
      server.close();
    `);
    expect(run).toEqual({
      status: 0,
      out: ["RegistryReadError <url>: The operation was aborted due to timeout"],
      err: [],
    });
  }, 60_000);
});
