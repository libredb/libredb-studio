/**
 * Core's gRPC modules are the SDK's gRPC entry (`@libredb/provider-sdk/grpc`), re-exported for the legacy gRPC
 * engines: each name they export is the entry's own binding, but `openGrpcChannel` and its config, which are the
 * SDK's channel with core's lookup source, Studio's egress rule under the process's decision. So a legacy engine and a
 * provider package dial under one implementation, and the SDK and the repository load one copy of grpc-js at one
 * version, so the engine suites' spies on grpc-js see the transport's calls.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import net, { type AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import * as sdkGrpc from "@libredb/provider-sdk/grpc";
import * as channel from "@/lib/db/grpc/channel";
import * as credentials from "@/lib/db/grpc/credentials";
import * as tls from "@/lib/db/grpc/tls";
import { DatabaseConfigError } from "@/lib/db/errors";
import { BLOCKED_HOST, LINK_LOCAL_HOST } from "@/lib/db/http/egress-policy";
import { setEgressFlag } from "../../../helpers/egress-flag";

const ORIGINAL_FLAG = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

afterEach(() => {
  setEgressFlag(ORIGINAL_FLAG);
});

const ROOT = path.resolve(import.meta.dir, "../../../..");
const SDK = path.join(ROOT, "packages/provider-sdk");

/** What each of core's three gRPC modules re-exports from the SDK's grpc entry, types included. */
const CORE_EXPORTS: Readonly<Record<string, readonly string[]>> = {
  "channel.ts": [
    "GrpcBidiStream",
    "GrpcCall",
    "GrpcChannel",
    "GrpcServerStream",
    "GrpcServerStreamLimits",
    "grpcChannelOptions",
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

/** What core's channel.ts declares itself: the SDK's channel and config with core's lookup source. */
const CHANNEL_OWN = ["GrpcChannelConfig", "openGrpcChannel"];
/** What core's channel.ts imports to state that source, besides the SDK's grpc entry. */
const CHANNEL_IMPORTS = [
  "import node:net",
  "import @libredb/provider-sdk/grpc",
  "import @/lib/db/egress-decision",
  "import @/lib/db/errors",
  "import @/lib/db/http/egress-policy",
];

/**
 * Every name `file` re-exports, types included, read with the TypeScript compiler, with the specifiers it imports and
 * re-exports from, and the names it declares and exports itself.
 */
function exportedNames(file: string): { readonly names: string[]; readonly from: string[]; readonly own: string[] } {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const from: string[] = [];
  const own: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      from.push(`import ${statement.moduleSpecifier.text}`);
    }
    const exported = ts.canHaveModifiers(statement)
      ? (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      : false;
    if (exported && (ts.isFunctionDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && statement.name) {
      own.push(statement.name.text);
    }
    if (!ts.isExportDeclaration(statement) || statement.exportClause === undefined) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    if (statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier)) {
      from.push(statement.moduleSpecifier.text);
    }
    for (const element of statement.exportClause.elements) names.push(element.name.text);
  }
  return { names: names.sort(), from: [...new Set(from)], own: own.sort() };
}

/** True when `A` and `B` are each assignable to the other: a type core re-exports is the SDK's. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

describe("core's gRPC modules and the SDK's grpc entry", () => {
  test("each name core's gRPC modules export is the SDK's grpc entry's binding of that name", () => {
    for (const [file, expected] of Object.entries(CORE_EXPORTS)) {
      const read = exportedNames(path.join(ROOT, "src/lib/db/grpc", file));
      const isChannel = file === "channel.ts";
      expect({ file, names: read.names, from: read.from, own: read.own }).toEqual({
        file,
        names: [...expected].sort(),
        from: isChannel ? [...CHANNEL_IMPORTS, "@libredb/provider-sdk/grpc"] : ["@libredb/provider-sdk/grpc"],
        own: isChannel ? CHANNEL_OWN : [],
      });
    }
    expect(channel.grpcChannelOptions).toBe(sdkGrpc.grpcChannelOptions);
    // The binding's own: the SDK's channel with core's lookup source (the next test), so not the SDK's binding.
    expect(channel.openGrpcChannel).not.toBe(sdkGrpc.openGrpcChannel);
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
      GrpcChannelConfig: true satisfies Same<channel.GrpcChannelConfig, Omit<sdkGrpc.GrpcChannelConfig, "lookup">>,
      GrpcServerStream: true satisfies Same<channel.GrpcServerStream, sdkGrpc.GrpcServerStream>,
      GrpcServerStreamLimits: true satisfies Same<channel.GrpcServerStreamLimits, sdkGrpc.GrpcServerStreamLimits>,
      GrpcConfigWords: true satisfies Same<tls.GrpcConfigWords, sdkGrpc.GrpcConfigWords>,
      GrpcTlsMaterial: true satisfies Same<tls.GrpcTlsMaterial, sdkGrpc.GrpcTlsMaterial>,
      GrpcTlsOptions: true satisfies Same<tls.GrpcTlsOptions, sdkGrpc.GrpcTlsOptions>,
    };
    const typeNames = [...Object.values(CORE_EXPORTS).flat(), ...CHANNEL_OWN].filter(
      (name) => /^[A-Z]/.test(name) && name !== "ClosingCredentials",
    );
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

  test("core's openGrpcChannel is the SDK's with core's lookup source", async () => {
    let accepted = 0;
    const listener = net.createServer((socket) => {
      accepted++;
      socket.destroy();
    });
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const port = (listener.address() as AddressInfo).port;
    const open = (host: string) =>
      channel.openGrpcChannel({
        target: tls.grpcTarget(host, port),
        receiveCapBytes: 1024,
        retries: "none",
        unsent: () => new Error("unsent: no call here is aborted"),
      });
    const call = { metadata: {}, deadline: new Date(Date.now() + 5000), signal: new AbortController().signal };
    const method = {
      path: "/binding.Test/Echo",
      requestStream: false,
      responseStream: false,
      requestSerialize: (value: Buffer) => value,
      requestDeserialize: (value: Buffer) => value,
      responseSerialize: (value: Buffer) => value,
      responseDeserialize: (value: Buffer) => value,
    } as unknown as Parameters<ReturnType<typeof open>["unary"]>[0];
    const failureOf = async (run: () => Promise<unknown>) => {
      try {
        await run();
        return null;
      } catch (error) {
        return error;
      }
    };
    try {
      setEgressFlag("true");
      // A blocked literal is refused when the channel opens, before any socket.
      const literal = await failureOf(async () => open("127.0.0.1"));
      expect(literal).toBeInstanceOf(DatabaseConfigError);
      expect(literal).toMatchObject({ message: BLOCKED_HOST, outcome: "not-sent" });
      // A name is checked by the lookup: the call rejects with core's refusal, and nothing reached the listener.
      const named = open("localhost");
      const byName = await failureOf(() => named.unary(method, Buffer.alloc(0), call));
      named.close();
      expect(byName).toBeInstanceOf(DatabaseConfigError);
      expect(byName).toMatchObject({ message: BLOCKED_HOST, outcome: "not-sent" });
      expect(accepted).toBe(0);
      setEgressFlag("false");
      // A link-local literal is refused whatever the flag.
      const linkLocal = await failureOf(async () => open("169.254.169.254"));
      expect(linkLocal).toMatchObject({ message: LINK_LOCAL_HOST, outcome: "not-sent" });
      // The control: with the flag off the same name reaches the listener.
      const allowed = open("localhost");
      await failureOf(() => allowed.unary(method, Buffer.alloc(0), call));
      allowed.close();
      expect(accepted).toBeGreaterThan(0);
    } finally {
      listener.close();
    }
  }, 15_000);
});
