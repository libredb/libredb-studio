/**
 * The open's egress on the runtimes production runs: a Bun child and one Node child per listed binary
 * (tests/helpers/runtimes.ts), each opening the package's own implementation through a stand-in egress service in
 * place of Studio's (tests/helpers/dial-child.ts says what it answers). `egress.test.ts` holds the same behaviour under
 * Bun in process; this file holds it on Node too, where a socket treats an error from its lookup differently.
 *
 * The listener counts the connections it accepts, so a refusal is seen to have sent nothing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { DialCase } from "../helpers/dial-child";
import { type HranaServer, int, result, startHranaServer } from "../helpers/hrana-server";
import { binaries, bundleChild, type RuntimeRun, runChild } from "../helpers/runtimes";

let server: HranaServer;
let dir: string;
const runs: (RuntimeRun & { readonly reached: number })[] = [];

function cases(port: number): DialCase[] {
  return [
    { name: "literal refused by the service", host: "169.254.169.254", port, egress: "pinned" },
    {
      name: "literal refused by the service over tls",
      host: "169.254.169.254",
      port,
      egress: "pinned",
      tls: "require",
    },
    { name: "name refused through the lookup", host: "metadata.test", port, egress: "pinned" },
    { name: "name refused through the lookup over tls", host: "metadata.test", port, egress: "pinned", tls: "require" },
    { name: "name answered by the lookup", host: "pinned.test", port, egress: "pinned" },
    { name: "name the resolver does not know", host: "no-such-server.invalid", port, egress: "pinned" },
  ];
}

beforeAll(async () => {
  server = await startHranaServer(() => result([["1", null]], [[int(1)]]));
  const child = await bundleChild();
  dir = child.dir;
  for (const binary of binaries()) {
    const before = server.received.length;
    // oxlint-disable-next-line no-await-in-loop -- one child at a time, so each run's requests are its own.
    const run = await runChild(binary, child.entry, cases(server.port));
    runs.push({ ...run, reached: server.received.length - before });
  }
}, 120_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the open's egress on Bun and every listed Node", () => {
  test("a Bun child and at least one Node child ran", () => {
    expect(runs[0]?.runtime.startsWith("bun ")).toBe(true);
    expect(runs.length).toBeGreaterThan(1);
    for (const run of runs.slice(1)) expect(["24", "26"]).toContain(run.runtime.slice(1).split(".")[0]);
  });

  test("a refusal the egress service throws for a literal reaches the open unchanged, over HTTP and HTTPS", () => {
    const refused = () => ({ ok: false, errorName: "StandInRefusal", message: "refused the literal 169.254.169.254" });
    for (const { runtime, outcomes } of runs) {
      expect({ runtime, outcomes }).toMatchObject({
        runtime,
        outcomes: {
          "literal refused by the service": refused(),
          "literal refused by the service over tls": refused(),
        },
      });
    }
  });

  test("a refusal the egress service's lookup hands the socket reaches the open unchanged, over HTTP and HTTPS", () => {
    const refused = () => ({ ok: false, errorName: "StandInRefusal", message: "refused the answer for metadata.test" });
    for (const { runtime, outcomes } of runs) {
      expect({ runtime, outcomes }).toMatchObject({
        runtime,
        outcomes: {
          "name refused through the lookup": refused(),
          "name refused through the lookup over tls": refused(),
        },
      });
    }
  });

  test("a name the egress service's lookup answers is dialled at that answer, and only it reaches the server", () => {
    for (const { runtime, outcomes, reached } of runs) {
      expect({ runtime, outcome: outcomes["name answered by the lookup"] }).toEqual({ runtime, outcome: { ok: true } });
      expect({ runtime, reached }).toEqual({ runtime, reached: 1 });
    }
  });

  test("a name the resolver does not know is a server that could not be reached", () => {
    for (const { runtime, outcomes } of runs) {
      expect({ runtime, outcome: outcomes["name the resolver does not know"] }).toEqual({
        runtime,
        outcome: {
          ok: false,
          kind: "connection",
          errorName: "Error",
          message:
            "Failed to connect to libSQL: libSQL request failed: host no-such-server.invalid not found (ENOTFOUND)",
        },
      });
    }
  });
});
