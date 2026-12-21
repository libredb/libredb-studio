/**
 * The SDK's gRPC entry (`@libredb/provider-sdk/grpc`) and the repository load one copy of grpc-js at one version: the
 * installed SDK's peer pin, the root's pin and the installed copy agree, so a provider package that dials gRPC through
 * the entry and Studio's build, which keeps grpc-js external, read the same transport, and a suite's spies on grpc-js
 * see its calls. The SDK is read as Studio installs it: its package.json through tests/helpers/sdk-files.ts, and its
 * gRPC entry by its specifier, from whose resolved file grpc-js is resolved as the entry resolves it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { sdkPackageManifest } from "../../../helpers/sdk-files";

const ROOT = path.resolve(import.meta.dir, "../../../..");

describe("the SDK's grpc entry and the repository's grpc-js", () => {
  test("the SDK's peer pin, the root's pin and the installed grpc-js are one version, resolved to one copy", () => {
    const root = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      readonly dependencies: Record<string, string>;
    };
    const sdk = sdkPackageManifest(ROOT) as { readonly peerDependencies: Record<string, string> };
    expect(sdk.peerDependencies["@grpc/grpc-js"]).toBe(root.dependencies["@grpc/grpc-js"]);
    const fromRoot = createRequire(path.join(ROOT, "package.json"));
    // realpathSync of an existing file: the same answer on Linux, macOS and Windows.
    const rootCopy = realpathSync(fromRoot.resolve("@grpc/grpc-js/package.json"));
    const entry = fromRoot.resolve("@libredb/provider-sdk/grpc");
    const entryCopy = realpathSync(createRequire(entry).resolve("@grpc/grpc-js/package.json"));
    expect(entryCopy).toBe(rootCopy);
    const installed = JSON.parse(readFileSync(entryCopy, "utf8")) as { readonly version: string };
    expect(installed.version).toBe(root.dependencies["@grpc/grpc-js"]);
  });
});
