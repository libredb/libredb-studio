#!/usr/bin/env bun
/**
 * Whether the running Bun is the one the `packageManager` pin of the current directory's package.json names:
 * `bun scripts/check-bun-version.ts`, the first step of the `format`, `format:fix`, `lint` and `typecheck` scripts
 * (docs/TOOLCHAIN.md, "Linting (bun lint)").
 *
 * On a Bun before 1.5 `bun lint --no-script` is not a built-in, so it runs the `lint` script again, without end; this
 * check runs as a plain file on any Bun and stops that chain at its first level. A Bun before 1.5 has a `bun fmt` and
 * a `bun check` of its own (Bun 1.4.5 checks this tree with TypeScript 7.0.2), which must not decide the verdict of
 * `format`, `format:fix` or `typecheck`. On a match it prints nothing and exits 0; on a mismatch, a missing pin or one
 * that is not `bun@<x.y.z>` it prints one sentence on stderr and exits 1.
 * scripts/ci-install.sh holds the same pin in CI.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

/** The sentence that refuses the running Bun `running` against the `packageManager` value `pin`, or null when it matches. */
export function bunVersionMismatch(pin: unknown, running: string): string | null {
  if (pin === undefined) return `package.json has no "packageManager": "bun@<version>" pin to hold bun ${running} to.`;
  const match = typeof pin === "string" ? /^bun@(\d+\.\d+\.\d+)$/.exec(pin) : null;
  if (!match) {
    return `package.json pins ${JSON.stringify(pin)} as its packageManager, not bun@<x.y.z>, so bun ${running} cannot be held to it.`;
  }
  if (match[1] !== running) {
    return `bun ${running} is running but package.json pins bun ${match[1]}; install that Bun and run the command again.`;
  }
  return null;
}

if (import.meta.main) {
  const manifest: { packageManager?: unknown } = JSON.parse(
    readFileSync(path.join(process.cwd(), "package.json"), "utf8"),
  );
  const refusal = bunVersionMismatch(manifest.packageManager, Bun.version);
  if (refusal !== null) {
    process.stderr.write(`${refusal}\n`);
    process.exit(1);
  }
}
