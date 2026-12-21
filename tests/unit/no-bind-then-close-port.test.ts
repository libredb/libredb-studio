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
import { type BindThenCloseFinding, bindThenCloseFindingsIn, inBindThenCloseScope } from "../helpers/bind-then-close";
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
): Promise<BindThenCloseFinding[]> {
  return bindThenCloseFindingsIn(
    files
      .filter(({ path }) => inBindThenCloseScope(path))
      .map(({ path, text }) => ({ path, text: text ?? readFileSync(resolve(ROOT, path), "utf8") })),
  );
}

describe("no bind-then-close port", () => {
  test("no test file reads a listener's port after closing it", async () => {
    const found = (await findings())
      .filter((finding) => !allowed(finding))
      .map((finding) => `${finding.path}:${finding.line} ${finding.form} of ${finding.receiver} in ${finding.owner}`);
    expect(found, "dial REFUSED_LOOPBACK_PORT from @libredb/provider-sdk/testing instead").toEqual([]);
  }, 120_000);

  test("every allowance names a site the scan still finds", async () => {
    const all = await findings();
    const stale = ALLOWED.filter(
      (allowance) => !all.some((finding) => finding.path === allowance.path && finding.owner === allowance.owner),
    ).map((allowance) => `${allowance.path} ${allowance.owner}`);
    expect(stale, "remove the allowance of a site that no longer matches").toEqual([]);
  }, 120_000);
});
