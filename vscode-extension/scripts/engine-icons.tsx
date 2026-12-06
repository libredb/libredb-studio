// The engine logos and labels of the Connections tree (part 3, "Icons"), rendered at build time so the host bundle never
// loads React or src/lib/db-ui-config.ts: each bundled engine's from DB_UI_CONFIG, and each engine of a bundled provider
// package that declares an icon from its manifest's presentation (docs/providers/CONTRACT.md, clauses M-92 and C-119),
// drawn by Studio's own renderer (src/components/icons/declared-icon.tsx) and labelled with its declared display name.
// The packages are read from the bundled providers directory the build has just written, dist/providers, so the logos
// come from exactly what the VSIX ships. The output under media/engines/ is a build artifact: git ignores it and every
// build writes it again.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compileManifestValidator } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { declaredIconComponent } from "@/components/icons/declared-icon";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { DB_UI_CONFIG, type DatabaseUIConfig, type DBIcon } from "@/lib/db-ui-config";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { checkProvidersLock, LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";

/** The default icon foreground of the Light and Dark themes (builder's call in part 3; the owner's manual check accepts them). */
export const ICON_COLOURS = { light: "#424242", dark: "#C5C5C5" } as const;

export interface IconSource {
  readonly label: string;
  readonly icon: DBIcon;
}

function listed(types: readonly string[]): string {
  return types.length === 0 ? "none" : types.join(", ");
}

/**
 * Empties outDir, renders each source with createElement(icon, { width: 16, height: 16 }), writes <type>.light.svg and
 * <type>.dark.svg with every currentColor replaced by ICON_COLOURS, then index.json as { "<type>": { "label": "<label>" } }.
 * Throws before writing anything unless the source keys and `expected` are the same set.
 */
export function writeEngineIcons(
  sources: Readonly<Record<string, IconSource>>,
  expected: readonly string[],
  outDir: string,
): void {
  const given = Object.keys(sources);
  const missing = expected.filter((type) => !Object.hasOwn(sources, type));
  const unknown = given.filter((type) => !expected.includes(type));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `engine-icons: every DatabaseType needs a logo and a label; missing: ${listed(missing)}; unknown: ${listed(unknown)}.`,
    );
  }
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const index: Record<string, { label: string }> = {};
  for (const [type, { label, icon }] of Object.entries(sources)) {
    const markup = renderToStaticMarkup(createElement(icon, { width: 16, height: 16 }));
    for (const theme of ["light", "dark"] as const) {
      writeFileSync(join(outDir, `${type}.${theme}.svg`), markup.replaceAll("currentColor", ICON_COLOURS[theme]));
    }
    index[type] = { label };
  }
  writeFileSync(join(outDir, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
}

/**
 * The tree logo of each engine a package of the bundled providers directory `providers` serves whose presentation
 * declares an icon: its declared icon drawn by `declaredIconComponent`, labelled with its declared display name. The
 * packages are the lock's entries, each manifest read from `<name>/<version>/libredb-provider.json` and validated by
 * the SDK's validator. An engine that declares no icon has no source, so the tree draws it with the neutral codicon.
 *
 * @throws {Error} Naming the directory, when it holds no lock or a lock the lock check refuses; naming the package,
 *   when its manifest is not JSON or the validator refuses it.
 */
export function bundledPackageIconSources(providers: string): Record<string, IconSource> {
  const lockFile = join(providers, LOCK_FILE_NAME);
  if (!existsSync(lockFile)) {
    throw new Error(
      `engine-icons: the bundled providers directory ${providers} holds no ${LOCK_FILE_NAME}, so the build's bundled providers step did not run before the engine icons.`,
    );
  }
  const lock = checkProvidersLock(JSON.parse(readFileSync(lockFile, "utf8")), lockFile);
  if (!lock.ok) throw new Error(`engine-icons: ${lockFile} is refused: ${JSON.stringify(lock.refusal)}`);
  const validator = compileManifestValidator(new TextEncoder().encode(MANIFEST_SCHEMA_TEXT));
  const sources: Record<string, IconSource> = {};
  for (const entry of lock.entries) {
    const file = join(providers, ...entry.name.split("/"), entry.version, MANIFEST_FILE_NAME);
    const verdict = validator.validate(JSON.parse(readFileSync(file, "utf8")));
    if (!verdict.admitted) {
      throw new Error(
        `engine-icons: the bundled package ${entry.name} ${entry.version}'s manifest is refused: ${JSON.stringify(verdict.refusals)}`,
      );
    }
    for (const engine of verdict.manifest.engines) {
      const icon = engine.presentation?.icon;
      if (icon !== undefined) sources[engine.id] = { label: engine.displayName, icon: declaredIconComponent(icon) };
    }
  }
  return sources;
}

/**
 * The build's call: DB_UI_CONFIG over SHIPPED_DATABASE_TYPES, and each bundled package engine that declares an icon
 * (`bundledPackageIconSources` of <extensionRoot>/dist/providers), into <extensionRoot>/media/engines. Run after the
 * bundled providers step (esbuild.mjs).
 */
export function writeShippedEngineIcons(extensionRoot: string): void {
  const legacy = Object.fromEntries(
    SHIPPED_DATABASE_TYPES.map((type) => {
      const config: DatabaseUIConfig = DB_UI_CONFIG[type];
      return [type, { label: config.label, icon: config.icon }];
    }),
  );
  const packaged = bundledPackageIconSources(join(extensionRoot, "dist", "providers"));
  writeEngineIcons(
    { ...legacy, ...packaged },
    [...SHIPPED_DATABASE_TYPES, ...Object.keys(packaged)],
    join(extensionRoot, "media", "engines"),
  );
}
