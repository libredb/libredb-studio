/**
 * What the package's source may reach, read from the source itself: Node's built-ins, the SDK and the package's own
 * modules, and nothing of Studio's; a socket only in the client; and the one write to it after the valve.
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
          if (specifier === "../libredb-provider.json") return false;
          return !/^\.\/[a-z-]+$/.test(specifier) || !MODULES.includes(`${specifier.slice(2)}.ts`);
        })
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(outside).toEqual([]);
    // The control: the reader finds the imports there are.
    expect(specifiers("client.ts")).toContain("node:net");
  });

  test("only the client imports node:net or node:tls", () => {
    const sockets = MODULES.filter((file) =>
      specifiers(file).some((specifier) => specifier === "node:net" || specifier === "node:tls"),
    );
    expect(sockets).toEqual(["client.ts"]);
  });

  test("the one socket.write follows the valve", () => {
    const writes = MODULES.flatMap((file) => [...source(file).matchAll(/\.write\(/g)].map(() => file));
    expect(writes).toEqual(["client.ts"]);
    expect(source("client.ts")).toMatch(/assertOutboundAllowed\(adu\);\n\s+socket\.write\(adu\);/);
  });
});
