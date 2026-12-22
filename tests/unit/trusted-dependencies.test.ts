/**
 * ssh2 runs no install script under bun.
 *
 * ssh2's install script compiles its optional native crypto binding with node-gyp, passing the OpenSSL major version of
 * the `node` that runs it. Under bun that `node` is bun itself, which reports OpenSSL 1.1.0, so the binding is built
 * for OpenSSL 1 while every Node.js that loads it runs OpenSSL 3. Since ssh2 2.0.0 the binding also compiles against
 * Node 26, so the images' bun deps stage builds it, the standalone payload carries it, and Node 26.15.1 loads it.
 *
 * Measured 2026-12-22 with that binding under Node 26: a tunnel to a bastion that offers only
 * chacha20-poly1305@openssh.com fails its first encrypted packet with OpenSSL's "invalid operation", and the
 * standalone server exits on the uncaught error. Without the binding ssh2 uses Node's own crypto for every cipher it
 * offers, which is what the images ran with ssh2 1.17.0, whose binding did not compile there.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");

function rootManifest(): { trustedDependencies?: string[] } {
  return JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
}

/** The `trustedDependencies` list of bun.lock, which bun writes from the manifest's. */
function lockTrustedDependencies(): string[] {
  const lock = readFileSync(path.join(ROOT, "bun.lock"), "utf8");
  const block = /\n {2}"trustedDependencies": \[\n([^\]]*)\n {2}\],\n/.exec(lock);
  if (!block) throw new Error('bun.lock has no top-level "trustedDependencies" list');
  return block[1].split("\n").map((line) => JSON.parse(line.trim().replace(/,$/, "")) as string);
}

describe("install scripts", () => {
  test("ssh2 is not trusted to run its install script, so bun builds no binding for the wrong OpenSSL", () => {
    expect(rootManifest().trustedDependencies ?? []).not.toContain("ssh2");
  });

  test("bun.lock lists the manifest's trusted dependencies", () => {
    expect(lockTrustedDependencies()).toEqual(rootManifest().trustedDependencies ?? []);
  });
});
