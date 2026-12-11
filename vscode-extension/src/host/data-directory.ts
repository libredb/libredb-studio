import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Where the backend keeps its data, and the one adoption of a previous version's.
 *
 * The backend's data directory is Studio's (`storageLocation` in src/lib/data-dir.ts): a provider package's state
 * directory, such as a client certificate and key a provider generated and the server certificates it trusts, lies
 * under it. It is `data`
 * under the extension's global storage, which VS Code keeps across updates, as every other launcher of Studio names a
 * per-user directory. Before 0.6.0 it was `data` under the extension's own folder, which VS Code replaces at every
 * update, so a server that trusted the client certificate had to trust a new one each time.
 *
 * The previous version's folder may still be there at the first start after an update: VS Code removes it later. Its
 * `data` is then copied once, never moved, into a data directory that holds nothing yet; the marker file records that
 * adoption ran, whatever it found, so it never runs twice.
 */

/** The file under the global storage that records that adoption ran, with what it found. */
export const ADOPTION_MARKER = "data-adoption.json";

/** Where the running extension lies and keeps its state. */
export interface DataPlace {
  /** The running version's installed folder, `<extensions dir>/<id>-<version>[-<target>]`. */
  readonly extensionPath: string;
  /** `<publisher>.<name>`, which VS Code writes in lower case in the folder's name. */
  readonly extensionId: string;
  /** The running version, `x.y.z`. */
  readonly version: string;
  /** The extension's global storage folder (`ExtensionContext.globalStorageUri`). */
  readonly globalStoragePath: string;
}

/**
 * What adoption did: ran before this start; found no earlier version's data; kept a data directory that already held
 * something; or copied the previous version's data.
 */
export type Adoption =
  | { readonly kind: "ran-before" }
  | { readonly kind: "nothing" }
  | { readonly kind: "kept"; readonly from: string }
  | { readonly kind: "adopted"; readonly from: string };

/** The backend's data directory: `data` under the extension's global storage. */
export function backendDataDirectory(globalStoragePath: string): string {
  return join(globalStoragePath, "data");
}

/** The sentence of a copy that failed, naming both folders, the reason and what the person does. */
export function adoptionFailure(from: string, to: string, reason: string): string {
  return `LibreDB could not copy the previous version's data from ${from} to ${to}: ${reason}; copy that folder there yourself, then restart the backend.`;
}

type Version = readonly [number, number, number];

const compare = (a: Version, b: Version): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function parseVersion(text: string): Version | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** The installed folders of the extension beside the running one, each with its version. */
function installedFolders(place: DataPlace): { folder: string; version: Version; text: string }[] {
  const prefix = `${place.extensionId.toLowerCase()}-`;
  const parent = dirname(place.extensionPath);
  const found: { folder: string; version: Version; text: string }[] = [];
  for (const name of readdirSync(parent).sort()) {
    if (!name.startsWith(prefix)) continue;
    // The version, then an optional platform target such as linux-x64.
    const match = /^(\d+\.\d+\.\d+)(?:-[a-z0-9]+)*$/.exec(name.slice(prefix.length));
    const version = match === null ? undefined : parseVersion(match[1]);
    if (match === null || version === undefined) continue;
    found.push({ folder: join(parent, name), version, text: match[1] });
  }
  return found;
}

const holdsDirectory = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/**
 * The previous version's `data` directory: that of the highest version below the running one whose folder holds one.
 *
 * @throws {Error} When two folders of that version both hold one, since nothing tells which is the person's.
 */
function previousData(place: DataPlace, to: string): string | undefined {
  const running = parseVersion(place.version);
  if (running === undefined) throw new Error(`The extension's version ${place.version} is not x.y.z.`);
  const holding = installedFolders(place)
    .filter((each) => compare(each.version, running) < 0 && holdsDirectory(join(each.folder, "data")))
    .sort((a, b) => compare(b.version, a.version));
  if (holding.length === 0) return undefined;
  const [first, second] = holding;
  if (second !== undefined && compare(first.version, second.version) === 0) {
    const [a, b] = [first.folder, second.folder].sort();
    throw new Error(
      `LibreDB found two folders of version ${first.text} holding data, ${a} and ${b}, and cannot tell which to copy to ${to}; copy the right one's data folder there yourself, then restart the backend.`,
    );
  }
  return join(first.folder, "data");
}

function mark(place: DataPlace, outcome: Adoption["kind"], from: string | null): void {
  mkdirSync(place.globalStoragePath, { recursive: true });
  writeFileSync(join(place.globalStoragePath, ADOPTION_MARKER), `${JSON.stringify({ outcome, from })}\n`);
}

/**
 * Adopts the previous version's data once: copies it, never moving it, into the backend's data directory when that
 * holds nothing yet, through a sibling folder renamed into place, so a failure leaves no part of a copy. Every outcome
 * but a failure writes the marker.
 *
 * @throws {Error} `adoptionFailure`'s sentence when the copy fails, with no marker written, so the next start tries
 * again; and the refusal of two candidate folders of one version.
 */
export function adoptPreviousData(place: DataPlace): Adoption {
  if (existsSync(join(place.globalStoragePath, ADOPTION_MARKER))) return { kind: "ran-before" };
  const to = backendDataDirectory(place.globalStoragePath);
  const from = previousData(place, to);
  if (from === undefined) {
    mark(place, "nothing", null);
    return { kind: "nothing" };
  }
  if (holdsDirectory(to) && readdirSync(to).length > 0) {
    mark(place, "kept", from);
    return { kind: "kept", from };
  }
  const staging = join(place.globalStoragePath, `${basename(to)}.adopting`);
  try {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(place.globalStoragePath, { recursive: true });
    // cpSync keeps each file's and folder's mode on POSIX, so the private key stays readable by its owner alone.
    cpSync(from, staging, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    rmSync(to, { recursive: true, force: true });
    renameSync(staging, to);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw new Error(adoptionFailure(from, to, error instanceof Error ? error.message : String(error)), {
      cause: error,
    });
  }
  mark(place, "adopted", from);
  return { kind: "adopted", from };
}

/**
 * The backend's data directory, made, after adoption ran; an adoption or a kept directory is logged.
 *
 * @throws {Error} What `adoptPreviousData` throws.
 */
export function prepareDataDirectory(place: DataPlace, log: { info(line: string): void }): string {
  const to = backendDataDirectory(place.globalStoragePath);
  const adoption = adoptPreviousData(place);
  if (adoption.kind === "adopted") {
    log.info(
      `Copied the previous version's data from ${adoption.from} to ${to}, so the provider packages' state, such as a client certificate a server trusts, is kept.`,
    );
  } else if (adoption.kind === "kept") {
    log.info(`Copied nothing from ${adoption.from}: ${to} already holds the backend's data.`);
  }
  mkdirSync(to, { recursive: true });
  return to;
}
