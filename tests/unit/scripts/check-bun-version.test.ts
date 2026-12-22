/**
 * scripts/check-bun-version.ts holds the running Bun to package.json's `packageManager` pin. It is the first step of
 * the `format`, `format:fix`, `lint` and `typecheck` scripts. For `lint`, because on a Bun before 1.5
 * `bun lint --no-script` is not a built-in and runs the `lint` script again, without end; the check stops that chain
 * at its first level with one sentence. For the others, because a Bun before 1.5 has a `bun fmt` and a `bun check` of
 * its own (Bun 1.4.5 checks this tree with TypeScript 7.0.2), which must not decide the verdict.
 */
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { bunVersionMismatch } from "../../../scripts/check-bun-version";
import { REPOSITORY_ROOT, plantedRoot, removePlantedRoot, runBun } from "../../helpers/planted-package";

const CHECK = path.join(REPOSITORY_ROOT, "scripts", "check-bun-version.ts");

const roots: string[] = [];

afterEach(() => {
  for (const made of roots.splice(0)) removePlantedRoot(made);
});

/** A planted root whose package.json holds the given `packageManager` value. */
function rootPinning(packageManager: string): string {
  const made = plantedRoot({
    copy: [],
    files: { "package.json": `${JSON.stringify({ name: "planted-root", private: true, packageManager })}\n` },
    linkNodeModules: false,
  });
  roots.push(made);
  return made;
}

describe("bunVersionMismatch", () => {
  test("a running Bun equal to the pin passes", () => {
    expect(bunVersionMismatch("bun@1.5.0", "1.5.0")).toBeNull();
  });

  test("a running Bun other than the pin is refused naming both versions", () => {
    expect(bunVersionMismatch("bun@1.5.0", "1.4.5")).toBe(
      "bun 1.4.5 is running but package.json pins bun 1.5.0; install that Bun and run the command again.",
    );
  });

  test("a package.json with no packageManager is refused naming the running Bun", () => {
    expect(bunVersionMismatch(undefined, "1.5.0")).toBe(
      'package.json has no "packageManager": "bun@<version>" pin to hold bun 1.5.0 to.',
    );
  });

  test("a packageManager that is not a Bun version pin is refused naming it and the running Bun", () => {
    expect(bunVersionMismatch("npm@11.0.0", "1.5.0")).toBe(
      'package.json pins "npm@11.0.0" as its packageManager, not bun@<x.y.z>, so bun 1.5.0 cannot be held to it.',
    );
    expect(bunVersionMismatch("bun@latest", "1.5.0")).toBe(
      'package.json pins "bun@latest" as its packageManager, not bun@<x.y.z>, so bun 1.5.0 cannot be held to it.',
    );
    expect(bunVersionMismatch(150, "1.5.0")).toBe(
      "package.json pins 150 as its packageManager, not bun@<x.y.z>, so bun 1.5.0 cannot be held to it.",
    );
  });
});

describe("scripts/check-bun-version.ts", () => {
  test("in a package that pins the running Bun it prints nothing and exits 0", () => {
    const run = runBun(rootPinning(`bun@${Bun.version}`), [CHECK], { timeoutMs: 20_000 });

    expect({ exitCode: run.exitCode, output: run.output }).toEqual({ exitCode: 0, output: "" });
  }, 30_000);

  test("in a package that pins another Bun it prints the sentence on stderr and exits 1", () => {
    const run = runBun(rootPinning("bun@0.0.1"), [CHECK], { timeoutMs: 20_000 });

    expect({ exitCode: run.exitCode, stdout: run.stdout, output: run.output }).toEqual({
      exitCode: 1,
      stdout: "",
      output: `bun ${Bun.version} is running but package.json pins bun 0.0.1; install that Bun and run the command again.\n`,
    });
  }, 30_000);
});
