/**
 * What the package's source may reach, read from the source itself: Node's built-ins, the SDK and the package's own
 * modules, its own data files and its manifest among them, and nothing of Studio's; a UDP socket only in the client and the guarded facade; no resolver of its own;
 * and the one raw send after the valve.
 *
 * Read as text on purpose: an import a bundle could drop or a type-only import would still be a dependency a reader of
 * the package has to account for, and the text is what a reviewer reads.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";

const SRC = path.resolve(import.meta.dir, "../../src");
const MODULES = readdirSync(SRC)
  .filter((file) => file.endsWith(".ts"))
  .sort();
/** The package's own data a module may import: a JSON file beside the modules, and the package's manifest. */
const DATA = new Set([
  ...readdirSync(SRC)
    .filter((file) => file.endsWith(".json"))
    .map((file) => `./${file}`),
  "../libredb-provider.json",
]);
const BUILTINS = new Set(builtinModules);
const source = (file: string) => readFileSync(path.join(SRC, file), "utf8");

/** Every module specifier `file` imports or re-exports, static or dynamic. */
function specifiers(file: string): string[] {
  const text = source(file);
  return [
    ...[...text.matchAll(/^(?:import|export)\s[^;]*?\sfrom\s+"([^"]+)"/gm)].map((match) => match[1] as string),
    ...[...text.matchAll(/^import\s+"([^"]+)"/gm)].map((match) => match[1] as string),
    ...[...text.matchAll(/\bimport\(\s*"([^"]+)"/g)].map((match) => match[1] as string),
  ];
}

describe("the package's source", () => {
  test("no module imports anything but node built-ins, the SDK and the package's own modules", () => {
    const outside = MODULES.flatMap((file) =>
      specifiers(file)
        .filter((specifier) => {
          if (specifier.startsWith("node:")) return !BUILTINS.has(specifier.slice(5));
          if (specifier.startsWith("@libredb/provider-sdk/")) return false;
          if (DATA.has(specifier)) return false;
          return !/^\.\/[a-z0-9-]+$/.test(specifier) || !MODULES.includes(`${specifier.slice(2)}.ts`);
        })
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(outside).toEqual([]);
    // The control: the reader finds the imports there are.
    expect(specifiers("client.ts")).toContain("node:dgram");
    expect(specifiers("client.ts")).toContain("./egress");
  });

  test("only the client and the transport import node:dgram", () => {
    const sockets = MODULES.filter((file) => specifiers(file).includes("node:dgram"));
    expect(sockets).toEqual(["client.ts", "transport.ts"]);
  });

  test("no module imports node:dns: every name is resolved through the call's egress service", () => {
    const resolvers = MODULES.filter((file) =>
      specifiers(file).some((specifier) => /^(node:)?dns(\/|$)/.test(specifier)),
    );
    expect(resolvers).toEqual([]);
    // And no socket is handed a lookup of its own: the one socket the client creates is created with its type alone.
    expect(source("client.ts")).toMatch(/\(\) => createSocket\(socketType\)/);
    expect(MODULES.filter((file) => /createSocket\([^)]*lookup/.test(source(file)))).toEqual([]);
  });

  test("the one raw send follows the valve", () => {
    // The guarded facade calls the raw socket's send once, and only after `inspectOutbound` read the datagram; the
    // client sends through the facade it is handed, never on a socket of its own.
    const rawSends = MODULES.flatMap((file) => [...source(file).matchAll(/\braw\.send\(/g)].map(() => file));
    expect(rawSends).toEqual(["transport.ts"]);
    const transport = source("transport.ts");
    const inspected = transport.indexOf("verdict = inspectOutbound(call.bytes);");
    expect(inspected).toBeGreaterThan(-1);
    expect(transport.indexOf("raw.send(")).toBeGreaterThan(inspected);
    expect(source("client.ts")).toMatch(/const socket = factory\.dgramModule\.createSocket\(socketType\);/);
  });
});
