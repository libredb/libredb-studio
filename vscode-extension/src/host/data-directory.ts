import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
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
 * adoption ran, whatever it found, so it never runs twice, and a lock file makes two starts at once adopt once.
 */

/** The file under the global storage that records that adoption ran, with what it found. */
export const ADOPTION_MARKER = "data-adoption.json";

/** The file under the global storage that one start holds while it adopts, so two starts at once adopt once. */
export const ADOPTION_LOCK = "data-adoption.lock";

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
  | { readonly kind: "kept" }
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
      `LibreDB found two folders of version ${first.text} holding data, ${a} and ${b}, and cannot tell which to copy to ${to}; copy the files of the right one's data folder into ${to} yourself, then restart the backend.`,
    );
  }
  return join(first.folder, "data");
}

function mark(place: DataPlace, outcome: Adoption["kind"], from: string | null): void {
  writeFileSync(join(place.globalStoragePath, ADOPTION_MARKER), `${JSON.stringify({ outcome, from })}\n`);
}

/** How long a start waits for another start's adoption by default: a copy of a few files takes milliseconds. */
const ADOPTION_WAIT_MS = 5000;

/** How often a waiting start looks at the lock and the marker again. */
const POLL_MS = 25;

const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** Blocks this thread for `ms`: adoption is synchronous, since it runs inside the supervisor's synchronous start. */
function sleep(ms: number): void {
  Atomics.wait(sleeper, 0, 0, ms);
}

/** The process id a lock file names, or undefined when it names none yet or is gone. */
function lockOwner(lock: string): number | undefined {
  let text: string;
  try {
    text = readFileSync(lock, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return /^\d+$/.test(text) ? Number(text) : undefined;
}

/** Whether process `pid` runs: signal 0 checks without signalling; EPERM is a process of another user, which runs. */
function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * Takes the adoption lock, a file created exclusively (`wx`) holding this process's id, or answers false when, while
 * this start waited, another start recorded adoption.
 *
 * A lock is never removed by anyone but its holder. A lock whose process no longer runs was left by a start that
 * stopped mid-copy (VS Code killed, the machine down): its folder's state is unknown, so this start refuses at once
 * naming the file, and the person deletes it; nothing is guessed. A lock whose process runs is waited for up to
 * `waitMs`, then refused naming the file.
 *
 * @throws {Error} The refusal of a stale lock or of one held past `waitMs`.
 */
function takeLock(place: DataPlace, lock: string, waitMs: number): boolean {
  const to = backendDataDirectory(place.globalStoragePath);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (existsSync(join(place.globalStoragePath, ADOPTION_MARKER))) return false;
    const owner = lockOwner(lock);
    if (owner !== undefined && !runs(owner)) {
      throw new Error(
        `LibreDB found ${lock} left by process ${owner}, which no longer runs: a start stopped while it copied the previous version's data to ${to}. Delete that file, then restart the backend.`,
      );
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `LibreDB waited ${waitMs / 1000} s for process ${owner ?? "unknown"} to copy the previous version's data, and ${lock} is still held; restart the backend once that start is done, or delete that file if no VS Code window is starting LibreDB.`,
      );
    }
    sleep(POLL_MS);
  }
}

/** The sentence of a global storage this start could not make or lock, naming the data directory. */
const preparationFailure = (to: string, reason: string): string =>
  `LibreDB could not prepare the backend's data directory ${to}: ${reason}.`;

/**
 * Adopts the previous version's data once: copies it, never moving it, into the backend's data directory when that
 * holds nothing yet. Every step after the marker's first read runs under the adoption lock (`takeLock`), so two starts
 * at once, two VS Code windows, adopt once: the second waits and then reads the first's marker. The copy goes to a
 * staging folder of this process's own and is renamed into place, so a failure leaves no part of a copy; a data
 * directory that holds anything is never copied into nor removed, and an empty one is removed with `rmdirSync` alone.
 * Every outcome but a failure writes the marker. Under the lock no other start writes the marker, so a failed rename
 * is this start's failure and is raised.
 *
 * @throws {Error} `adoptionFailure`'s sentence when the copy fails, with no marker written, so the next start tries
 * again; a global storage that cannot be made or locked; the lock refusals of `takeLock`; and the refusal of two
 * candidate folders of one version.
 */
export function adoptPreviousData(place: DataPlace, options: { waitMs?: number } = {}): Adoption {
  const marker = join(place.globalStoragePath, ADOPTION_MARKER);
  if (existsSync(marker)) return { kind: "ran-before" };
  const to = backendDataDirectory(place.globalStoragePath);
  const lock = join(place.globalStoragePath, ADOPTION_LOCK);
  let locked: boolean;
  try {
    mkdirSync(place.globalStoragePath, { recursive: true });
    locked = takeLock(place, lock, options.waitMs ?? ADOPTION_WAIT_MS);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === undefined) throw error;
    throw new Error(preparationFailure(to, (error as Error).message), { cause: error });
  }
  if (!locked) return { kind: "ran-before" };
  try {
    if (existsSync(marker)) return { kind: "ran-before" };
    // Checked before the earlier folders are read, so data a person copied in by hand ends any refusal below.
    if (holdsDirectory(to) && readdirSync(to).length > 0) {
      mark(place, "kept", null);
      return { kind: "kept" };
    }
    const from = previousData(place, to);
    if (from === undefined) {
      mark(place, "nothing", null);
      return { kind: "nothing" };
    }
    const staging = join(place.globalStoragePath, `${basename(to)}.adopting-${process.pid}`);
    try {
      // cpSync keeps each file's and folder's mode on POSIX, so the private key stays readable by its owner alone.
      cpSync(from, staging, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
      // Only an empty data directory reaches here; rmdirSync refuses any other, so nothing in it is ever deleted.
      if (holdsDirectory(to)) rmdirSync(to);
      renameSync(staging, to);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw new Error(adoptionFailure(from, to, error instanceof Error ? error.message : String(error)), {
        cause: error,
      });
    }
    mark(place, "adopted", from);
    return { kind: "adopted", from };
  } finally {
    unlinkSync(lock);
  }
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
    log.info(`Copied no earlier version's data: ${to} already holds the backend's data.`);
  }
  mkdirSync(to, { recursive: true });
  return to;
}
