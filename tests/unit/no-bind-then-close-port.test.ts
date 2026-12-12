/**
 * No test reads a listener's port and dials it after the listener closed, and none binds the refused loopback port.
 *
 * A port the operating system handed a bind on port 0 is free again the moment its listener closes, and under the
 * parallel test runner another process's bind on port 0 can be handed it before the dial, which then reaches a live
 * listener instead of a refusal. A test that needs a refused dial dials `REFUSED_LOOPBACK_PORT` from
 * `@libredb/provider-sdk/testing`, a port no bind on port 0 is ever handed. The matcher, the forms it reads and the
 * forms it does not are described in tests/helpers/bind-then-close.ts.
 *
 * An allowance names a site that matches the form without dialing a closed port, by path and owner, with the reason.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type BindThenCloseFinding,
  bindThenCloseFindings,
  bindThenCloseScope,
  inBindThenCloseScope,
} from "../helpers/bind-then-close";
import { plantedRoot, removePlantedRoot } from "../helpers/planted-package";
import { trackedFiles } from "../helpers/repo-text-scope";

const ROOT = resolve(import.meta.dir, "../..");

interface Allowance {
  readonly path: string;
  readonly owner: string;
  readonly reason: string;
}

const ALLOWED: readonly Allowance[] = [
  {
    path: "tests/live/host-core-live.ts",
    owner: "freePort",
    reason:
      "a free port for the server the script starts next; a collision fails that start with EADDRINUSE by name, never as a wrong answer",
  },
  {
    path: "tests/live/shutdown-signal-live.ts",
    owner: "freePort",
    reason:
      "a free port for the server the script starts next; a collision fails that start with EADDRINUSE by name, never as a wrong answer",
  },
];

const allowed = (finding: BindThenCloseFinding): boolean =>
  ALLOWED.some((allowance) => allowance.path === finding.path && allowance.owner === finding.owner);

/** The findings of the files of `files` the guard's scope holds, by default every tracked file of the repository. */
function findings(
  files: readonly { readonly path: string; readonly text?: string }[] = trackedFiles(ROOT).map((path) => ({ path })),
): BindThenCloseFinding[] {
  return files
    .filter(({ path }) => inBindThenCloseScope(path))
    .flatMap(({ path, text }) =>
      bindThenCloseFindings({ path, text: text ?? readFileSync(resolve(ROOT, path), "utf8") }),
    );
}

describe("no bind-then-close port", () => {
  test("no test file reads a listener's port after closing it", () => {
    const found = findings()
      .filter((finding) => !allowed(finding))
      .map((finding) => `${finding.path}:${finding.line} ${finding.form} of ${finding.receiver} in ${finding.owner}`);
    expect(found, "dial REFUSED_LOOPBACK_PORT from @libredb/provider-sdk/testing instead").toEqual([]);
  }, 120_000);

  test("a planted bind-then-close under another workspace package's tests is out of scope, under the grant register's it is found", () => {
    const text = `
      async function closedPort(): Promise<number> {
        const probe = createServer();
        await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
        const free = (probe.address() as AddressInfo).port;
        await new Promise<void>((resolve) => probe.close(() => resolve()));
        return free;
      }`;
    const elsewhere = { path: "packages/acme/tests/unit/a.test.ts", text };
    expect(bindThenCloseFindings(elsewhere).map(({ owner }) => owner)).toEqual(["closedPort"]);
    expect(findings([elsewhere])).toEqual([]);
    const register = { path: "packages/grant-register/tests/unit/a.test.ts", text };
    expect(findings([register]).map(({ path, owner }) => `${path} ${owner}`)).toEqual([
      "packages/grant-register/tests/unit/a.test.ts closedPort",
    ]);
  });

  test("Studio's packages are derived from the workspace: every package not named @libredb/provider-*", () => {
    const root = plantedRoot({
      copy: [],
      workspaces: true,
      linkNodeModules: false,
      files: {
        "packages/acme/package.json": JSON.stringify({ name: "@libredb/acme" }),
        "packages/plugins-x/package.json": JSON.stringify({ name: "@libredb/provider-x" }),
      },
    });
    try {
      const inScope = bindThenCloseScope(root);
      expect(inScope("packages/acme/tests/unit/a.test.ts")).toBe(true);
      expect(inScope("packages/acme/src/a.ts")).toBe(false);
      expect(inScope("packages/plugins-x/tests/unit/a.test.ts")).toBe(false);
      expect(inScope("packages/grant-register/tests/unit/a.test.ts")).toBe(false);
      expect(inScope("tests/unit/a.test.ts")).toBe(true);
    } finally {
      removePlantedRoot(root);
    }
  });

  test("every allowance names a site the scan still finds", () => {
    const all = findings();
    const stale = ALLOWED.filter(
      (allowance) => !all.some((finding) => finding.path === allowance.path && finding.owner === allowance.owner),
    ).map((allowance) => `${allowance.path} ${allowance.owner}`);
    expect(stale, "remove the allowance of a site that no longer matches").toEqual([]);
  }, 120_000);
});
