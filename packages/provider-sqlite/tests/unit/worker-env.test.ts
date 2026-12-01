/**
 * The child's environment: exactly the names the manifest declares for it, read through the declared environment, and
 * never the host's secrets. Ported by title from Studio's tests/unit/lib/db/sqlite-worker-env.test.ts at the parent of
 * the move: the child no longer needs `LIBREDB_SQLITE_DRIVER`, since it runs node:sqlite alone, and the reader stands in
 * for the process environment the legacy module read.
 *
 * ELECTRON_RUN_AS_NODE is one of the names: the VS Code extension's backend runs on VS Code's own binary with it set,
 * and a child spawned from that binary without it starts as the app instead of Node and dies.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { envReader } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { WORKER_ENV_NAMES, workerEnvironment } from "../../src/worker";

/** A declared environment over `values`, as the host builds one over its own process environment. */
function environmentOf(values: Readonly<Record<string, string>>) {
  return envReader(manifest.runtime.env, (name) => values[name]);
}

describe("sqlite worker environment", () => {
  test("passes ELECTRON_RUN_AS_NODE through when the parent runs Electron as Node", () => {
    expect(workerEnvironment(environmentOf({ ELECTRON_RUN_AS_NODE: "1" })).ELECTRON_RUN_AS_NODE).toBe("1");
  });

  test("leaves ELECTRON_RUN_AS_NODE unset when the parent has none, as the web app's Node does", () => {
    expect("ELECTRON_RUN_AS_NODE" in workerEnvironment(environmentOf({}))).toBe(false);
  });

  test("hands the child exactly the declared platform names, SystemRoot under Windows' own spelling, and carries no secret of the parent", () => {
    const secret = randomUUID();
    const parent: Record<string, string> = { JWT_SECRET: secret, LIBREDB_SQLITE_WORKER_TIMEOUT_MS: "1000" };
    for (const [declared] of WORKER_ENV_NAMES) parent[declared] = `value-of-${declared}`;
    const env = workerEnvironment(environmentOf(parent));
    expect(Object.keys(env).sort()).toEqual(WORKER_ENV_NAMES.map(([, handed]) => handed).sort());
    expect(env.SystemRoot).toBe("value-of-SYSTEMROOT");
    expect(Object.values(env)).not.toContain(secret);
    expect("LIBREDB_SQLITE_DRIVER" in env).toBe(false);
  });
});
