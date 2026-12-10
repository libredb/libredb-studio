/**
 * The gRPC evidence writer's Node child (tests/live/milvus-evidence.ts --child), which the capture run spawns with
 * `node` so the error and TLS rows are measured under Node as well as under Bun. Node resolves a relative import only
 * by its whole file name, so every module the child loads must be one Node can find. Run with a context file that does
 * not exist, the child must stop on that file, which it reads only after every import has resolved.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");
const WRITER = path.join(ROOT, "tests/live/milvus-evidence.ts");

describe("the evidence writer's Node child", () => {
  test("loads every module it imports under Node, and stops on a context file that does not exist", () => {
    const missing = path.join(ROOT, "tests", "no-such-context.json");
    const child = spawnSync(
      "node",
      ["--max-old-space-size=256", WRITER, "--child", "get-version-root", "--context", missing],
      { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
    );
    expect({
      status: child.status,
      unresolved: child.stderr.includes("ERR_MODULE_NOT_FOUND"),
      namesTheContext: child.stderr.includes(missing),
    }).toEqual({ status: 2, unresolved: false, namesTheContext: true });
  });
});
