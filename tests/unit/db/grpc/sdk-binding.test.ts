/**
 * The SDK's gRPC entry (`@libredb/provider-sdk/grpc`) and the repository load one copy of grpc-js at one version: the
 * SDK's peer pin, the root's pin and the installed copy agree, so a provider package that dials gRPC through the entry
 * and Studio's build, which keeps grpc-js external, read the same transport, and a suite's spies on grpc-js see its
 * calls.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const SDK = path.join(ROOT, "packages/provider-sdk");

describe("the SDK's grpc entry and the repository's grpc-js", () => {
  test("the SDK's peer pin, the root's pin and the installed grpc-js are one version, resolved to one copy", () => {
    const root = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      readonly dependencies: Record<string, string>;
    };
    const sdk = JSON.parse(readFileSync(path.join(SDK, "package.json"), "utf8")) as {
      readonly peerDependencies: Record<string, string>;
    };
    expect(sdk.peerDependencies["@grpc/grpc-js"]).toBe(root.dependencies["@grpc/grpc-js"]);
    // realpathSync of an existing file: the same answer on Linux, macOS and Windows.
    const fromRoot = realpathSync(createRequire(path.join(ROOT, "package.json")).resolve("@grpc/grpc-js/package.json"));
    const fromSdk = realpathSync(createRequire(path.join(SDK, "package.json")).resolve("@grpc/grpc-js/package.json"));
    expect(fromSdk).toBe(fromRoot);
    const installed = JSON.parse(readFileSync(fromSdk, "utf8")) as { readonly version: string };
    expect(installed.version).toBe(root.dependencies["@grpc/grpc-js"]);
  });
});
