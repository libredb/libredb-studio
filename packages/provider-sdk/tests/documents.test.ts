/**
 * The SDK's two documents, the provider author's guide (README.md) and the provider contract (CONTRACT.md), move with
 * the SDK's directory and ship in its tarball (scripts/sdk-pack.ts), so they hold only what stays true wherever that
 * directory is: a relative link names the other document and nothing else, and an entry point is named by the
 * specifier a package imports it by, `@libredb/provider-sdk` or `@libredb/provider-sdk/<subpath>`, never by a path
 * into the SDK's source.
 *
 * A link is an inline Markdown link, `[text](target)`; it is relative when its target has no URL scheme. A specifier
 * is read wherever the text names `@libredb/provider-sdk`, its subpath ending at the last letter, digit, `_` or `-`,
 * so a full stop that ends a sentence is not read as part of it. The guide's entry point table is the table under its
 * heading "Entry points": each row's first cell is one specifier in backticks. Its row for the package root names, as
 * specifiers, exactly the module entries (every exports key but the root and the JSON files) one of whose runtime
 * exports the root does not re-export as the same value.
 *
 * The test compares text only, so it reaches the same step on Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const PACKAGE_ROOT = path.resolve(import.meta.dir, "..");
const GUIDE = "README.md";
const CONTRACT = "CONTRACT.md";
const DOCUMENTS = [GUIDE, CONTRACT] as const;
const SDK_NAME = "@libredb/provider-sdk";

/** The text of the SDK's document `name`; a missing document fails by name. */
function documentText(name: string): string {
  const file = path.join(PACKAGE_ROOT, name);
  expect({ document: name, exists: existsSync(file) }).toEqual({ document: name, exists: true });
  return readFileSync(file, "utf8");
}

/** The keys of the SDK's `exports`, in the manifest's order. */
function exportKeys(): string[] {
  const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")) as {
    exports: Record<string, string>;
  };
  return Object.keys(manifest.exports);
}

/** The exports key a specifier of the SDK names: `.` for the package's own name, `./<subpath>` for a subpath. */
function keyOf(specifier: string): string {
  return specifier === SDK_NAME ? "." : `./${specifier.slice(SDK_NAME.length + 1)}`;
}

/** The target of every inline link of `text` that has no URL scheme. */
function relativeLinkTargets(text: string): string[] {
  return [...text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)]
    .map((match) => match[1] as string)
    .filter((target) => !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target));
}

/** Every specifier of the SDK `text` names. */
function specifiersNamed(text: string): string[] {
  return [...text.matchAll(/@libredb\/provider-sdk(?:\/[A-Za-z0-9._-]*[A-Za-z0-9_-])?/g)].map((match) => match[0]);
}

/** The specifier in the first cell of each row of the guide's entry point table. */
function entryPointTableSpecifiers(text: string): string[] {
  const lines = text.split("\n");
  const heading = lines.indexOf("## Entry points");
  expect(heading).toBeGreaterThanOrEqual(0);
  const specifiers: string[] = [];
  for (const line of lines.slice(heading + 1)) {
    if (line.startsWith("## ")) break;
    const cell = /^\| `(@libredb\/provider-sdk[^`]*)` \|/.exec(line);
    if (cell !== null) specifiers.push(cell[1] as string);
  }
  return specifiers;
}

/** The second cell of the guide's entry point table row for the package root, `@libredb/provider-sdk`. */
function rootRowDescription(text: string): string {
  const row = text.split("\n").find((line) => line.startsWith(`| \`${SDK_NAME}\` |`));
  expect(row).toBeDefined();
  return (row as string).split(" | ")[1] as string;
}

describe("the SDK's documents", () => {
  test("every relative link of the SDK's two documents names the other document", () => {
    for (const name of DOCUMENTS) {
      const other = name === GUIDE ? CONTRACT : GUIDE;
      const targets = relativeLinkTargets(documentText(name));

      expect({ document: name, links: targets.length > 0 }).toEqual({ document: name, links: true });
      expect({
        document: name,
        elsewhere: targets.filter((target) => target.split("#")[0] !== other),
      }).toEqual({ document: name, elsewhere: [] });
    }
  });

  test("every @libredb/provider-sdk subpath the documents name is an exports key", () => {
    const keys = new Set(exportKeys());
    for (const name of DOCUMENTS) {
      const named = specifiersNamed(documentText(name));

      expect({ document: name, named: named.length > 0 }).toEqual({ document: name, named: true });
      expect({
        document: name,
        unknown: [...new Set(named)].filter((specifier) => !keys.has(keyOf(specifier))),
      }).toEqual({ document: name, unknown: [] });
    }
  });

  test("the guide's package root row names exactly the module entries the root does not re-export", async () => {
    const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")) as {
      exports: Record<string, string>;
    };
    const root = (await import(path.join(PACKAGE_ROOT, manifest.exports["."] as string))) as Record<string, unknown>;
    const notReExported: string[] = [];
    for (const [key, file] of Object.entries(manifest.exports)) {
      if (key === "." || file.endsWith(".json")) continue;
      const entry = (await import(path.join(PACKAGE_ROOT, file))) as Record<string, unknown>;
      if (Object.keys(entry).some((name) => root[name] !== entry[name])) notReExported.push(key);
    }

    expect(notReExported.length).toBeGreaterThan(0);
    expect([...new Set(specifiersNamed(rootRowDescription(documentText(GUIDE))))].map(keyOf).sort()).toEqual(
      notReExported.sort(),
    );
  });

  test("every exports key is named by the guide's entry point table", () => {
    const rows = entryPointTableSpecifiers(documentText(GUIDE)).map(keyOf);

    expect(rows.length).toBe(new Set(rows).size);
    expect([...rows].sort()).toEqual(exportKeys().sort());
  });
});
