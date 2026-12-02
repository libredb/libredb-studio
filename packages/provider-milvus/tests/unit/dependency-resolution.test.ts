/**
 * The Milvus descriptor's generator and the runtime loader read one protobufjs, at the version the package's
 * package.json pins (vector-family spec 5.1, E21): the package's gRPC pins equal the SDK's optional peer pin, so the
 * install keeps one copy of each, and the generator works only on the protobufjs copy proto-loader resolves (the
 * generator's docblock states the dedupe rule).
 *
 * All three are `devDependencies`: the build bundles grpc-js and proto-loader into the driver chunk (build-steps.mjs),
 * so the artifact carries them and nothing installs them at run time. A run-time member (`dependencies`,
 * `optionalDependencies` or `peerDependencies`) would make them drivers this package declares to the build output check
 * (scripts/check-build-output.ts, `DRIVER_FIELDS`), and core's own gRPC importers would then fail the core import rule
 * of tests/unit/package-imports.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const PACKAGE_MANIFEST = path.join(PACKAGE, "package.json");
const GENERATOR = path.join(PACKAGE, "scripts", "generate-milvus-descriptor.mjs");
/** The SDK's package.json, found from the schema file it exports. */
const SDK_MANIFEST = path.resolve(
  path.dirname(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir)),
  "../../package.json",
);

interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

const readManifest = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Manifest;
const resolveFrom = (fromFile: string, specifier: string) => createRequire(fromFile).resolve(specifier);
const MANIFEST = readManifest(PACKAGE_MANIFEST);

describe("the Milvus client's dependency pins", () => {
  test("the two gRPC packages are the exact pins etcd measured and protobufjs's, all dev pins the bundle carries", () => {
    expect(MANIFEST.devDependencies?.["@grpc/grpc-js"]).toBe("1.14.7");
    expect(MANIFEST.devDependencies?.["@grpc/proto-loader"]).toBe("0.8.1");
    expect(MANIFEST.devDependencies?.protobufjs).toBe("7.6.6");
    expect(MANIFEST.dependencies).toBeUndefined();
    // The SDK's optional peer pin and its own proto-loader pin are the same versions, so one copy of each serves both.
    const sdk = readManifest(SDK_MANIFEST);
    expect(sdk.name).toBe("@libredb/provider-sdk");
    expect(sdk.peerDependencies?.["@grpc/grpc-js"]).toBe(MANIFEST.devDependencies?.["@grpc/grpc-js"]);
    expect(sdk.devDependencies?.["@grpc/proto-loader"]).toBe(MANIFEST.devDependencies?.["@grpc/proto-loader"]);
    // And the installed copies, as the package resolves them, are those versions.
    expect(readManifest(resolveFrom(PACKAGE_MANIFEST, "@grpc/grpc-js/package.json")).version).toBe("1.14.7");
    expect(readManifest(resolveFrom(PACKAGE_MANIFEST, "@grpc/proto-loader/package.json")).version).toBe("0.8.1");
    expect(resolveFrom(PACKAGE_MANIFEST, "@grpc/grpc-js/package.json")).toBe(
      resolveFrom(SDK_MANIFEST, "@grpc/grpc-js/package.json"),
    );
  });

  test("the generator and @grpc/proto-loader resolve one protobufjs inside this repository, at the pin", () => {
    const protoLoader = resolveFrom(PACKAGE_MANIFEST, "@grpc/proto-loader/package.json");
    const fromProtoLoader = resolveFrom(protoLoader, "protobufjs/package.json");
    expect(resolveFrom(GENERATOR, "protobufjs/package.json")).toBe(fromProtoLoader);
    // proto-loader's copy is the top one of the install that holds proto-loader, not one nested under it.
    const nodeModules = path.dirname(path.dirname(path.dirname(protoLoader)));
    expect(path.basename(nodeModules)).toBe("node_modules");
    expect(fromProtoLoader).toBe(path.join(nodeModules, "protobufjs", "package.json"));
    expect(readManifest(fromProtoLoader).version).toBe("7.6.6");
  });
});
