/**
 * The gRPC entry, `@libredb/provider-sdk/grpc`: the channel a gRPC provider dials with, its credentials and its TLS
 * reader. It loads grpc-js, an optional peer of the SDK pinned exactly, so the package root does not carry it and no
 * other module of the SDK imports it.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import * as packageRoot from "@libredb/provider-sdk";
import * as grpc from "@libredb/provider-sdk/grpc";
import { engineIds } from "../helpers/engine-ids";

const SDK = path.join(import.meta.dir, "../..");
const SOURCE = path.join(SDK, "src");
const GRPC_SOURCE = path.join(SOURCE, "grpc");

/**
 * The run-time names of the entry. Its types are GrpcCall, GrpcChannelConfig, GrpcChannel, GrpcBidiStream,
 * GrpcServerStream, GrpcServerStreamLimits, GrpcTlsMaterial, GrpcTlsOptions and GrpcConfigWords.
 */
const ENTRY_NAMES = [
  "ClosingCredentials",
  "grpcChannelCredentials",
  "grpcChannelOptions",
  "grpcEndpointHost",
  "grpcTarget",
  "grpcTlsIdentity",
  "openGrpcChannel",
  "readGrpcTlsPanel",
];

interface SdkManifest {
  readonly exports: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly peerDependenciesMeta?: Record<string, { readonly optional?: boolean }>;
}

function sdkManifest(): SdkManifest {
  return JSON.parse(readFileSync(path.join(SDK, "package.json"), "utf8")) as SdkManifest;
}

/** Every TypeScript file under `directory`, recursively. */
function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .map((file) => path.join(directory, file));
}

describe("the grpc entry", () => {
  test("the SDK exports /grpc and declares grpc-js an optional peer pinned exactly", () => {
    expect(Object.keys(grpc).sort()).toEqual(ENTRY_NAMES);
    for (const name of ENTRY_NAMES) expect(Object.keys(packageRoot)).not.toContain(name);
    const engines = engineIds();
    for (const name of ENTRY_NAMES) {
      for (const engine of engines)
        expect({ name, engine, named: name.toLowerCase().includes(engine) }).toEqual({
          name,
          engine,
          named: false,
        });
    }

    const manifest = sdkManifest();
    expect(manifest.exports["./grpc"]).toBe("./src/grpc/index.ts");
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(["ajv"]);
    expect(manifest.peerDependencies).toEqual({ "@grpc/grpc-js": "1.14.7" });
    expect(manifest.peerDependencies?.["@grpc/grpc-js"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.peerDependenciesMeta?.["@grpc/grpc-js"]?.optional).toBe(true);
    const installed = createRequire(path.join(SDK, "package.json")).resolve("@grpc/grpc-js/package.json");
    expect((JSON.parse(readFileSync(installed, "utf8")) as { readonly version: string }).version).toBe("1.14.7");
  });

  test("no module of the SDK outside the grpc entry imports it, so no other entry loads grpc-js", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SOURCE)) {
      if (file.startsWith(`${GRPC_SOURCE}${path.sep}`)) continue;
      for (const { fileName } of ts.preProcessFile(readFileSync(file, "utf8"), true, true).importedFiles) {
        const target = path.resolve(path.dirname(file), fileName);
        const reachesGrpc = fileName.startsWith(".")
          ? target === GRPC_SOURCE || target.startsWith(`${GRPC_SOURCE}${path.sep}`)
          : fileName.startsWith("@grpc/") || fileName === "@libredb/provider-sdk/grpc";
        if (reachesGrpc) offenders.push(`${path.relative(SDK, file)} imports ${fileName}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
