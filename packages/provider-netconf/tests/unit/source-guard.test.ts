/**
 * What the package's sources may import and hand to ssh2, read from the sources themselves, since no behaviour can
 * show that a module does not import something or that an option is not passed.
 *
 * Every module under src/ is parsed with the TypeScript compiler's parser, which the package builds with, and its
 * import specifiers are read from its import and export declarations and its `import()` calls. A type declaration
 * file (`*.d.ts`) states types alone, which no bundle carries, so it is not a module here.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const SRC = path.resolve(import.meta.dir, "../../src");

/** Every module of the package, by its file name under src/. */
const MODULES = readdirSync(SRC)
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
  .sort();

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(path.join(SRC, file), "utf8"), ts.ScriptTarget.Latest, true);
}

/** Every specifier `file` imports, by declaration, re-export or `import()` with a string. */
function specifiersOf(file: string): string[] {
  const found: string[] = [];
  const pending: ts.Node[] = [parse(file)];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      if (ts.isStringLiteral(node.moduleSpecifier)) found.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      found.push(argument !== undefined && ts.isStringLiteral(argument) ? argument.text : "<computed>");
    }
    ts.forEachChild(node, (child) => {
      pending.push(child);
    });
  }
  return found;
}

/** The modules that import a specifier `matches` accepts. */
function importersOf(matches: (specifier: string) => boolean): string[] {
  return MODULES.filter((file) => specifiersOf(file).some(matches));
}

describe("the package's sources", () => {
  test("only the node port imports ssh2 and node:net", () => {
    expect(MODULES).toContain("node-ports.ts");
    expect(importersOf((specifier) => specifier === "ssh2" || specifier.startsWith("ssh2/"))).toEqual([
      "node-ports.ts",
    ]);
    expect(importersOf((specifier) => specifier === "node:net" || specifier === "net")).toEqual(["node-ports.ts"]);
    // And the node port imports ssh2's client alone, never the whole library with its server.
    expect(specifiersOf("node-ports.ts").filter((specifier) => specifier.startsWith("ssh2"))).toEqual([
      "ssh2/lib/client.js",
    ]);
  });

  test("no module imports node:dns: every host is resolved through the call's egress service", () => {
    expect(
      importersOf((specifier) => specifier === "node:dns" || specifier.startsWith("node:dns/") || specifier === "dns"),
    ).toEqual([]);
  });

  test("no module names an ssh2 option outside the closed set", () => {
    // The one call of ssh2's `connect` is the node port's, and its options are an object literal whose members are
    // the closed set: the socket, the account, the handshake's wait, the credential the connection gave, the
    // verifier, and keyboard-interactive off. No agent, agent forwarding, host-based or custom authentication.
    const calls: ts.CallExpression[] = [];
    for (const file of MODULES) {
      const pending: ts.Node[] = [parse(file)];
      for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "connect" &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === "client"
        ) {
          calls.push(node);
        }
        ts.forEachChild(node, (child) => {
          pending.push(child);
        });
      }
    }
    expect(calls).toHaveLength(1);
    const [options] = calls[0]?.arguments ?? [];
    if (options === undefined || !ts.isObjectLiteralExpression(options)) {
      throw new Error("ssh2's connect is not handed an object literal");
    }
    const names = options.properties.flatMap((member) => {
      if (ts.isPropertyAssignment(member) && ts.isIdentifier(member.name)) return [member.name.text];
      if (ts.isSpreadAssignment(member)) {
        // A spread of a conditional that adds one named member, `...(x === undefined ? {} : { name: x })`.
        const text = member.expression.getText();
        const added = /\{ (\w+): options\.\w+ \}/.exec(text)?.[1];
        return [added ?? `<spread ${text}>`];
      }
      return [`<${ts.SyntaxKind[member.kind]}>`];
    });
    expect(names.sort()).toEqual([
      "hostVerifier",
      "passphrase",
      "password",
      "privateKey",
      "readyTimeout",
      "sock",
      "tryKeyboard",
      "username",
    ]);
    const keyboard = options.properties.find(
      (member) => ts.isPropertyAssignment(member) && ts.isIdentifier(member.name) && member.name.text === "tryKeyboard",
    );
    expect(keyboard !== undefined && ts.isPropertyAssignment(keyboard) && keyboard.initializer.kind).toBe(
      ts.SyntaxKind.FalseKeyword,
    );
  });

  test("no module imports anything but node built-ins, ssh2, the SDK and the package's own modules", () => {
    const outside = MODULES.flatMap((file) =>
      specifiersOf(file)
        .filter(
          (specifier) =>
            !specifier.startsWith("node:") &&
            !specifier.startsWith("./") &&
            // The package's own manifest, which the entry hands the SDK.
            specifier !== "../libredb-provider.json" &&
            !specifier.startsWith("@libredb/provider-sdk/") &&
            specifier !== "ssh2/lib/client.js",
        )
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(outside).toEqual([]);
  });
});
