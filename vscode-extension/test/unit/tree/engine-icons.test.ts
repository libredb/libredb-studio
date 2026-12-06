import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, type SVGAttributes } from "react";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { LOCK_FILE_NAME, serializeProvidersLock } from "@/lib/provider-host/providers-lock-format";
import { writeEngineIcons, writeShippedEngineIcons } from "../../../scripts/engine-icons";
import { EngineIcons, readEngineIndex } from "../../../src/host/tree/icons";
import { writePlantedPackages } from "../../fakes/planted-package";
import { Uri } from "../../fakes/vscode";

/** A logo drawn the way src/components/icons/db-icons.tsx draws them: currentColor strokes and fills. */
function Mark(props: SVGAttributes<SVGSVGElement>) {
  return createElement(
    "svg",
    { viewBox: "0 0 24 24", stroke: "currentColor", ...props },
    createElement("path", { fill: "currentColor", d: "M0 0h24" }),
  );
}

function freshDir(): string {
  return mkdtempSync(join(tmpdir(), "engine-icons-"));
}

/** An extension root whose dist/providers holds `packages`, as the build's bundled providers step writes it. */
function extensionRootWith(packages: Parameters<typeof writePlantedPackages>[1]): string {
  const root = freshDir();
  const providers = join(root, "dist", "providers");
  mkdirSync(providers, { recursive: true });
  writePlantedPackages(providers, packages);
  return root;
}

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..", "..");

/**
 * An extension root whose dist/providers holds LibreDB's provider package's committed manifest under a lock pinning
 * it, as the build's bundled providers step writes the package: the lock and the manifest are all the icon step reads
 * of a bundled package, so no other file of it is copied.
 */
function extensionRootWithLibreDB(): string {
  const root = freshDir();
  const providers = join(root, "dist", "providers");
  const source = join(REPOSITORY_ROOT, "packages", "provider-libredb");
  const { name, version } = JSON.parse(readFileSync(join(source, "package.json"), "utf8")) as {
    name: string;
    version: string;
  };
  const directory = join(providers, ...name.split("/"), version);
  mkdirSync(directory, { recursive: true });
  copyFileSync(join(source, "libredb-provider.json"), join(directory, "libredb-provider.json"));
  const digest = createHash("sha256")
    .update(readFileSync(join(source, "libredb-provider.json")))
    .digest("hex");
  writeFileSync(
    join(providers, LOCK_FILE_NAME),
    serializeProvidersLock([
      {
        name,
        version,
        engines: ["libredb"],
        entry: "dist/index.mjs",
        digest: `sha256:${digest}`,
        source: "local",
        imports: [],
      },
    ]),
  );
  return root;
}

/** A declared mark: a circle and a path, the circle filled in the mark's colour. */
const DECLARED_ICON = {
  shapes: [{ circle: { cx: 6, cy: 18, r: 1.5, fill: "currentColor" } }, { path: { d: "M6 9a9 9 0 0 1 9 9" } }],
};

describe("engine-icons", () => {
  it("writes a light and a dark logo per source with the theme colour, and the label index", () => {
    const dir = freshDir();
    writeEngineIcons({ alpha: { label: "Alpha", icon: Mark } }, ["alpha"], dir);
    assert.deepEqual(readdirSync(dir).sort(), ["alpha.dark.svg", "alpha.light.svg", "index.json"]);
    const light = readFileSync(join(dir, "alpha.light.svg"), "utf8");
    for (const part of ['stroke="#424242"', 'fill="#424242"', 'width="16"', 'height="16"']) {
      assert.ok(light.includes(part), `${part} in ${light}`);
    }
    assert.ok(!light.includes("currentColor"));
    const dark = readFileSync(join(dir, "alpha.dark.svg"), "utf8");
    for (const part of ['stroke="#C5C5C5"', 'fill="#C5C5C5"', 'width="16"', 'height="16"']) {
      assert.ok(dark.includes(part), `${part} in ${dark}`);
    }
    assert.ok(!dark.includes("currentColor"));
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "index.json"), "utf8")), { alpha: { label: "Alpha" } });
  });

  it("removes a stale file the directory held", () => {
    const dir = freshDir();
    writeFileSync(join(dir, "old.light.svg"), "<svg/>");
    writeEngineIcons({ alpha: { label: "Alpha", icon: Mark } }, ["alpha"], dir);
    assert.ok(!existsSync(join(dir, "old.light.svg")));
  });

  it("refuses a missing type and writes nothing", () => {
    const dir = join(freshDir(), "out");
    assert.throws(() => writeEngineIcons({ alpha: { label: "Alpha", icon: Mark } }, ["alpha", "beta"], dir), {
      message: "engine-icons: every DatabaseType needs a logo and a label; missing: beta; unknown: none.",
    });
    assert.ok(!existsSync(dir));
  });

  it("refuses an unknown type and writes nothing", () => {
    const dir = join(freshDir(), "out");
    assert.throws(
      () =>
        writeEngineIcons(
          { alpha: { label: "Alpha", icon: Mark }, gamma: { label: "Gamma", icon: Mark } },
          ["alpha"],
          dir,
        ),
      { message: "engine-icons: every DatabaseType needs a logo and a label; missing: none; unknown: gamma." },
    );
    assert.ok(!existsSync(dir));
  });

  it("writes every shipped type's logos and labels into media/engines: the bundled LibreDB package's, and no legacy one", () => {
    // Studio ships no engine of its own since LibreDB, the last legacy engine, moved into its provider package (#3182):
    // its logo and label are the ones its manifest declares.
    assert.deepEqual(SHIPPED_DATABASE_TYPES, []);
    const dir = extensionRootWithLibreDB();
    writeShippedEngineIcons(dir);
    const out = join(dir, "media", "engines");
    assert.deepEqual(readdirSync(out).sort(), ["index.json", "libredb.dark.svg", "libredb.light.svg"]);
    const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8")) as Record<string, { label: string }>;
    assert.deepEqual(index, { libredb: { label: "LibreDB" } });
  });

  it("writes the labels the host reads", () => {
    const dir = extensionRootWithLibreDB();
    writeShippedEngineIcons(dir);
    const index = readEngineIndex(readFileSync(join(dir, "media", "engines", "index.json"), "utf8"));
    assert.equal(new EngineIcons(Uri.file(dir), index, { current: () => undefined }).label("libredb"), "LibreDB");
  });

  it("a bundled package's declared icon is written as its tree logo", () => {
    const dir = extensionRootWith([
      {
        name: "acme-icons-drawn",
        engine: "acmeiconsdrawn",
        displayName: "Acme Icons Drawn",
        commitKeyword: "COMMIT",
        presentation: { icon: DECLARED_ICON, color: "hue-teal" },
      },
      // A package whose engine declares no icon keeps the neutral codicon: no file and no index entry.
      { name: "acme-icons-bare", engine: "acmeiconsbare", displayName: "Acme Icons Bare", commitKeyword: "COMMIT" },
    ]);
    writeShippedEngineIcons(dir);
    const out = join(dir, "media", "engines");
    const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8")) as Record<string, { label: string }>;
    assert.deepEqual(index.acmeiconsdrawn, { label: "Acme Icons Drawn" });
    assert.equal(Object.hasOwn(index, "acmeiconsbare"), false);
    assert.equal(existsSync(join(out, "acmeiconsbare.light.svg")), false);
    assert.equal(Object.keys(index).length, SHIPPED_DATABASE_TYPES.length + 1);

    const light = readFileSync(join(out, "acmeiconsdrawn.light.svg"), "utf8");
    assert.equal(
      light,
      '<svg viewBox="0 0 24 24" fill="none" stroke="#424242" stroke-width="1.5" stroke-linecap="round" ' +
        'stroke-linejoin="round" width="16" height="16"><circle cx="6" cy="18" r="1.5" fill="#424242"></circle>' +
        '<path d="M6 9a9 9 0 0 1 9 9"></path></svg>',
    );
    const dark = readFileSync(join(out, "acmeiconsdrawn.dark.svg"), "utf8");
    assert.equal(dark, light.replaceAll("#424242", "#C5C5C5"));
    const icons = new EngineIcons(Uri.file(dir), readEngineIndex(readFileSync(join(out, "index.json"), "utf8")), {
      current: () => undefined,
    });
    assert.equal(icons.label("acmeiconsdrawn"), "Acme Icons Drawn");
  });

  it("a declared shape that states no stroke is written with none in both themes", () => {
    const dir = extensionRootWith([
      {
        name: "acme-icons-dot",
        engine: "acmeiconsdot",
        displayName: "Acme Icons Dot",
        commitKeyword: "COMMIT",
        presentation: {
          icon: { shapes: [{ circle: { cx: 19.5, cy: 16, r: 1.2, fill: "currentColor", stroke: "none" } }] },
        },
      },
    ]);
    writeShippedEngineIcons(dir);
    const out = join(dir, "media", "engines");
    for (const [theme, colour] of [
      ["light", "#424242"],
      ["dark", "#C5C5C5"],
    ] as const) {
      assert.equal(
        readFileSync(join(out, `acmeiconsdot.${theme}.svg`), "utf8"),
        `<svg viewBox="0 0 24 24" fill="none" stroke="${colour}" stroke-width="1.5" stroke-linecap="round" ` +
          `stroke-linejoin="round" width="16" height="16"><circle cx="19.5" cy="16" r="1.2" fill="${colour}" ` +
          'stroke="none"></circle></svg>',
      );
    }
  });

  it("a bundled providers directory the build did not write, or a manifest the validator refuses, is refused by name", () => {
    const missing = freshDir();
    assert.throws(
      () => writeShippedEngineIcons(missing),
      /engine-icons: the bundled providers directory .* holds no providers\.lock\.json/,
    );
    assert.ok(!existsSync(join(missing, "media", "engines")));

    const refused = extensionRootWith([
      {
        name: "acme-icons-refused",
        engine: "acmeiconsrefused",
        displayName: "Acme Icons Refused",
        commitKeyword: "COMMIT",
        presentation: { icon: { shapes: [{ star: { cx: 1, cy: 1, r: 1 } }] } },
      },
    ]);
    assert.throws(
      () => writeShippedEngineIcons(refused),
      /engine-icons: the bundled package acme-icons-refused 1\.0\.0's manifest is refused: .*no-variant/,
    );
    assert.ok(!existsSync(join(refused, "media", "engines")));
  });
});
