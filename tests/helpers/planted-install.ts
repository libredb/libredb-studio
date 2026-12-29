/**
 * A planted installed set for the bundled step (scripts/bundled-providers.ts): the `node_modules` tree a bundled
 * install writes, one directory per package, and an install that writes such a tree in place of the registry's, for a
 * unit test, which reaches no registry. A planted provider package's manifest and entry are the session fixture's
 * (tests/helpers/package-session-fixture.ts), so the server's admission admits it, with the native packages it
 * declares stated under `runtime.native` in both.
 */
import * as fs from "node:fs";
import path from "node:path";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import type { BundledInstall } from "../../scripts/bundled-providers";
import { type SessionPackage, sessionPackageFiles } from "./package-session-fixture";
import { FIXTURE_ENTRY } from "./provider-artifacts";

/** A declared native target as a planted manifest states it. */
export interface PlantedTarget {
  readonly os: string;
  readonly cpu: string;
  readonly libc?: string;
  readonly file: string;
  readonly libraries?: readonly string[];
}

/** A native package a planted manifest declares: its name, its version and its targets. */
export interface PlantedNative {
  readonly package: string;
  readonly version: string;
  readonly targets: readonly PlantedTarget[];
}

/** A planted provider package: the session fixture's, with its installed version, its native packages and more files. */
export interface PlantedProvider extends SessionPackage {
  /** Its installed version; 1.0.0 where left out. */
  readonly version?: string;
  readonly natives?: readonly PlantedNative[];
  /** More files of the installed package, by path relative to it. */
  readonly extra?: Readonly<Record<string, string>>;
}

/** Writes `files` under `directory`, each by its POSIX path relative to it. */
export function writeTree(directory: string, files: Readonly<Record<string, string>>): void {
  for (const [file, content] of Object.entries(files)) {
    const into = path.join(directory, ...file.split("/"));
    fs.mkdirSync(path.dirname(into), { recursive: true });
    fs.writeFileSync(into, content);
  }
}

/**
 * The installed files of `provider`, `node_modules/<name>/`: its package.json, its manifest, stating its native
 * packages under `runtime.native`, and its entry, which exports that manifest and loads no native file.
 */
export function installedProvider(provider: PlantedProvider): Record<string, string> {
  const files = sessionPackageFiles(provider);
  const written = files[MANIFEST_FILE_NAME] as string;
  const manifest = JSON.parse(written) as { runtime: Record<string, unknown> };
  if (provider.natives !== undefined) {
    manifest.runtime = { ...manifest.runtime, native: provider.natives.map((native) => ({ ...native, nodeApi: 8 })) };
  }
  const entry = (files[FIXTURE_ENTRY] as string).replace(JSON.stringify(JSON.parse(written)), JSON.stringify(manifest));
  const base = `node_modules/${provider.name}`;
  const packageJson = { name: provider.name, version: provider.version ?? "1.0.0", type: "module" };
  return {
    [`${base}/package.json`]: `${JSON.stringify(packageJson, null, 2)}\n`,
    [`${base}/${MANIFEST_FILE_NAME}`]: `${JSON.stringify(manifest, null, 2)}\n`,
    [`${base}/${FIXTURE_ENTRY}`]: entry,
    ...Object.fromEntries(Object.entries(provider.extra ?? {}).map(([file, text]) => [`${base}/${file}`, text])),
  };
}

/**
 * The installed files of the native package `native`, `node_modules/<package>/`: its package.json at `version`, and
 * each of its targets' files under its base name, a darwin one a directory down, each holding the package's name and
 * the declared path, but those `unwritten` names.
 */
export function installedNative(
  native: PlantedNative,
  version: string = native.version,
  unwritten: readonly string[] = [],
): Record<string, string> {
  const base = `node_modules/${native.package}`;
  const files: Record<string, string> = {
    [`${base}/package.json`]: `${JSON.stringify({ name: native.package, version })}\n`,
  };
  for (const file of native.targets.flatMap((target) => [target.file, ...(target.libraries ?? [])])) {
    if (unwritten.includes(file)) continue;
    const name = path.posix.basename(file);
    files[`${base}/${name.includes("darwin") ? `prebuilds/${name}` : name}`] = `${native.package} ${file}\n`;
  }
  return files;
}

/** The installed tree of `providers` and of every native package they declare, each native package whole. */
export function installedTree(...providers: readonly PlantedProvider[]): Record<string, string> {
  return Object.assign(
    {},
    ...providers.map(installedProvider),
    ...providers.flatMap((provider) => (provider.natives ?? []).map((native) => installedNative(native))),
  );
}

/** An install that writes `tree` into its directory and answers `status`, recording each call's flags in `calls`. */
export function plantedInstall(
  tree: Readonly<Record<string, string>>,
  calls: (readonly string[])[] = [],
  status: number | null = 0,
): BundledInstall {
  return (directory, flags) => {
    calls.push(flags);
    writeTree(directory, tree);
    return status;
  };
}
