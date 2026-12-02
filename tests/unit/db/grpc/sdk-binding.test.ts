/**
 * Core's gRPC modules are the SDK's gRPC entry (`@libredb/provider-sdk/grpc`), re-exported for the legacy gRPC
 * engines: each name they export is the entry's own binding, so a legacy engine and a provider package dial under one
 * implementation, and the SDK and the repository load one copy of grpc-js at one version, so the engine suites' spies
 * on grpc-js see the transport's calls.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import * as sdkGrpc from "@libredb/provider-sdk/grpc";
import * as channel from "@/lib/db/grpc/channel";
import * as credentials from "@/lib/db/grpc/credentials";
import * as tls from "@/lib/db/grpc/tls";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const SDK = path.join(ROOT, "packages/provider-sdk");

/** What each of core's three gRPC modules exports, types included. */
const CORE_EXPORTS: Readonly<Record<string, readonly string[]>> = {
  "channel.ts": [
    "GrpcBidiStream",
    "GrpcCall",
    "GrpcChannel",
    "GrpcChannelConfig",
    "GrpcServerStream",
    "GrpcServerStreamLimits",
    "grpcChannelOptions",
    "openGrpcChannel",
  ],
  "credentials.ts": ["ClosingCredentials", "grpcChannelCredentials"],
  "tls.ts": [
    "GrpcConfigWords",
    "GrpcTlsMaterial",
    "GrpcTlsOptions",
    "grpcEndpointHost",
    "grpcTarget",
    "grpcTlsIdentity",
    "readGrpcTlsPanel",
  ],
};

/** Every name `file` exports, types included, read with the TypeScript compiler, with the specifier it comes from. */
function exportedNames(file: string): { readonly names: string[]; readonly from: string[] } {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const from: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      from.push(`import ${statement.moduleSpecifier.text}`);
    }
    if (!ts.isExportDeclaration(statement) || statement.exportClause === undefined) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    if (statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier)) {
      from.push(statement.moduleSpecifier.text);
    }
    for (const element of statement.exportClause.elements) names.push(element.name.text);
  }
  return { names: names.sort(), from: [...new Set(from)] };
}

/** True when `A` and `B` are each assignable to the other: a type core re-exports is the SDK's. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

describe("core's gRPC modules and the SDK's grpc entry", () => {
  test("each name core's gRPC modules export is the SDK's grpc entry's binding of that name", () => {
    for (const [file, expected] of Object.entries(CORE_EXPORTS)) {
      const read = exportedNames(path.join(ROOT, "src/lib/db/grpc", file));
      expect({ file, names: read.names, from: read.from }).toEqual({
        file,
        names: [...expected].sort(),
        from: ["@libredb/provider-sdk/grpc"],
      });
    }
    expect(channel.grpcChannelOptions).toBe(sdkGrpc.grpcChannelOptions);
    expect(channel.openGrpcChannel).toBe(sdkGrpc.openGrpcChannel);
    expect(credentials.ClosingCredentials).toBe(sdkGrpc.ClosingCredentials);
    expect(credentials.grpcChannelCredentials).toBe(sdkGrpc.grpcChannelCredentials);
    expect(tls.grpcEndpointHost).toBe(sdkGrpc.grpcEndpointHost);
    expect(tls.grpcTarget).toBe(sdkGrpc.grpcTarget);
    expect(tls.grpcTlsIdentity).toBe(sdkGrpc.grpcTlsIdentity);
    expect(tls.readGrpcTlsPanel).toBe(sdkGrpc.readGrpcTlsPanel);
    expect(Object.keys({ ...channel, ...credentials, ...tls }).sort()).toEqual(Object.keys(sdkGrpc).sort());
    // The types, held by the typecheck: each is the SDK's own.
    const sameTypes: Readonly<Record<string, true>> = {
      GrpcBidiStream: true satisfies Same<channel.GrpcBidiStream, sdkGrpc.GrpcBidiStream>,
      GrpcCall: true satisfies Same<channel.GrpcCall, sdkGrpc.GrpcCall>,
      GrpcChannel: true satisfies Same<channel.GrpcChannel, sdkGrpc.GrpcChannel>,
      GrpcChannelConfig: true satisfies Same<channel.GrpcChannelConfig, sdkGrpc.GrpcChannelConfig>,
      GrpcServerStream: true satisfies Same<channel.GrpcServerStream, sdkGrpc.GrpcServerStream>,
      GrpcServerStreamLimits: true satisfies Same<channel.GrpcServerStreamLimits, sdkGrpc.GrpcServerStreamLimits>,
      GrpcConfigWords: true satisfies Same<tls.GrpcConfigWords, sdkGrpc.GrpcConfigWords>,
      GrpcTlsMaterial: true satisfies Same<tls.GrpcTlsMaterial, sdkGrpc.GrpcTlsMaterial>,
      GrpcTlsOptions: true satisfies Same<tls.GrpcTlsOptions, sdkGrpc.GrpcTlsOptions>,
    };
    const typeNames = Object.values(CORE_EXPORTS)
      .flat()
      .filter((name) => /^[A-Z]/.test(name) && name !== "ClosingCredentials");
    expect(Object.keys(sameTypes).sort()).toEqual(typeNames.sort());
  });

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
