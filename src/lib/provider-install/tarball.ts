/**
 * The strict tar reader of the provider installer: an npm tarball, gzip over a POSIX ustar archive, read in memory into
 * the files and directories under its `package/` directory, or refused. It runs nothing and writes nothing.
 *
 * - `install-size`: a tarball over `TARBALL_BYTE_CAP` bytes is refused before it is decompressed, and an archive that
 *   decompresses past `UNPACKED_BYTE_CAP` bytes, headers and padding included, is refused once it passes the cap, so
 *   no tarball holds more than the cap in memory.
 * - `install-tarball-shape`: bytes that are not one gzip stream (`not-gzip`); a header or a body cut short
 *   (`truncated`); no end of two zero blocks (`missing-end`); anything after the end but zero blocks
 *   (`trailing-data`); a header whose checksum does not match (`bad-checksum`), whose magic and version are not
 *   POSIX ustar's `ustar\0` `00` (`not-ustar`), whose size is not octal digits, whose name is not UTF-8 or that gives a
 *   directory a size (`bad-header`); a pax or GNU extended header (`extended-header`), whose names and attributes the
 *   reader would otherwise have to trust; an entry that is neither a regular file nor a directory, a link included
 *   (`entry-type`); a path that is absolute (`absolute-path`), outside `package/` (`outside-package`), holds a `.` or
 *   `..` name (`dot-segment`), an empty one (`empty-segment`) or one holding a backslash or a colon, which Windows
 *   reads as a separator, a drive or an alternate data stream (`unportable-segment`), names an entry twice
 *   (`duplicate`), or lies below a file or is a file above an earlier entry (`path-conflict`).
 *
 * A refusal names its rule, its problem and the index of the entry it was found at (null for the stream as a whole),
 * never a name read from the tarball. The first refusal ends the read: past a broken header nothing can be trusted.
 * A path is the ustar prefix and name joined by `/`, without `package/` and without a directory's one trailing slash;
 * the package root's own entry is dropped. Mode, owner and time fields are not read: the staging writer gives every
 * file and directory its own mode.
 */
import { gunzipSync } from "node:zlib";

/** A tarball over 8 MiB is refused: 13 times the largest first-party tarball measured on 2026-12-14 (631 KB). */
export const TARBALL_BYTE_CAP = 8 * 1024 * 1024;

/** An archive over 32 MiB decompressed is refused: 10 times the largest first-party package unpacked (3.02 MB). */
export const UNPACKED_BYTE_CAP = 32 * 1024 * 1024;

const BLOCK = 512;
const PACKAGE_DIRECTORY = "package/";
const USTAR_MAGIC = "ustar\u000000";
const REGULAR_TYPES = ["0", "\0"];
const DIRECTORY_TYPE = "5";
const EXTENDED_TYPES = ["x", "g", "L", "K"];
const OCTAL_SIZE = /^[0-7]+[ \0]*$/;
/** A backslash or a colon in a name: a separator, a drive or an alternate data stream on Windows. */
const UNPORTABLE = /[\\:]/;

export type TarballRule = "install-size" | "install-tarball-shape";

export type TarballProblem =
  | "over-tarball-cap"
  | "over-unpacked-cap"
  | "not-gzip"
  | "truncated"
  | "missing-end"
  | "trailing-data"
  | "bad-checksum"
  | "not-ustar"
  | "bad-header"
  | "extended-header"
  | "entry-type"
  | "absolute-path"
  | "outside-package"
  | "dot-segment"
  | "empty-segment"
  | "unportable-segment"
  | "duplicate"
  | "path-conflict";

/** One refusal of a tarball: its rule, its problem, and the entry's index, null for the stream as a whole. */
export interface TarballRefusal {
  readonly rule: TarballRule;
  readonly problem: TarballProblem;
  readonly entry: number | null;
}

/** A file or a directory of the package, by its path below `package/`. */
export type TarEntry =
  | { readonly kind: "file"; readonly path: string; readonly bytes: Uint8Array }
  | { readonly kind: "directory"; readonly path: string };

export type TarballRead =
  | { readonly ok: true; readonly entries: readonly TarEntry[] }
  | { readonly ok: false; readonly refusal: TarballRefusal };

/** A refusal thrown inside the read and answered by `readProviderTarball`. */
class Refused extends Error {
  constructor(readonly refusal: TarballRefusal) {
    super(refusal.problem);
  }
}

function refuse(rule: TarballRule, problem: TarballProblem, entry: number | null): never {
  throw new Refused(Object.freeze({ rule, problem, entry }));
}

/** The archive under the gzip stream, refused past `UNPACKED_BYTE_CAP` or when the bytes are not gzip. */
function decompress(tarball: Uint8Array): Uint8Array {
  if (tarball.length > TARBALL_BYTE_CAP) refuse("install-size", "over-tarball-cap", null);
  try {
    return gunzipSync(tarball, { maxOutputLength: UNPACKED_BYTE_CAP });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ERR_BUFFER_TOO_LARGE") refuse("install-size", "over-unpacked-cap", null);
    if (!code?.startsWith("Z_")) throw error;
    return refuse("install-tarball-shape", "not-gzip", null);
  }
}

const LATIN1 = new TextDecoder("latin1");
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** The bytes of a NUL-terminated field. */
function fieldBytes(block: Uint8Array, offset: number, length: number): Uint8Array {
  const bytes = block.subarray(offset, offset + length);
  const end = bytes.indexOf(0);
  return end === -1 ? bytes : bytes.subarray(0, end);
}

function isZero(bytes: Uint8Array): boolean {
  return bytes.every((byte) => byte === 0);
}

/** Whether the header's checksum field holds the sum of its bytes with the field read as spaces. */
function checksumMatches(block: Uint8Array): boolean {
  let sum = 0;
  for (let index = 0; index < BLOCK; index++) sum += index >= 148 && index < 156 ? 0x20 : (block[index] as number);
  const stated = LATIN1.decode(fieldBytes(block, 148, 8)).trim();
  return /^[0-7]+$/.test(stated) && Number.parseInt(stated, 8) === sum;
}

/** The header's path, prefix and name joined, or a `bad-header` refusal when it is not UTF-8. */
function headerPath(block: Uint8Array, entry: number): string {
  const name = fieldBytes(block, 0, 100);
  const prefix = fieldBytes(block, 345, 155);
  try {
    const decodedName = STRICT_UTF8.decode(name);
    return prefix.length === 0 ? decodedName : `${STRICT_UTF8.decode(prefix)}/${decodedName}`;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return refuse("install-tarball-shape", "bad-header", entry);
  }
}

/** The path below `package/` of an entry's full path, a directory's one trailing slash removed. */
function packagePath(full: string, directory: boolean, entry: number): string {
  if (full.startsWith("/")) refuse("install-tarball-shape", "absolute-path", entry);
  if (!full.startsWith(PACKAGE_DIRECTORY)) refuse("install-tarball-shape", "outside-package", entry);
  const below = full.slice(PACKAGE_DIRECTORY.length);
  const relative = directory && below.endsWith("/") ? below.slice(0, -1) : below;
  if (directory && relative === "") return relative;
  for (const name of relative.split("/")) {
    if (name === "." || name === "..") refuse("install-tarball-shape", "dot-segment", entry);
    if (name === "") refuse("install-tarball-shape", "empty-segment", entry);
    if (UNPORTABLE.test(name)) refuse("install-tarball-shape", "unportable-segment", entry);
  }
  return relative;
}

/** The paths read so far: each entry's, and every directory an entry lies below. */
class PathTable {
  private readonly named = new Map<string, "file" | "directory">();
  private readonly above = new Set<string>();

  add(relative: string, kind: "file" | "directory", entry: number): void {
    if (this.named.has(relative)) refuse("install-tarball-shape", "duplicate", entry);
    if (kind === "file" && this.above.has(relative)) refuse("install-tarball-shape", "path-conflict", entry);
    const names = relative.split("/");
    for (let depth = 1; depth < names.length; depth++) {
      const ancestor = names.slice(0, depth).join("/");
      if (this.named.get(ancestor) === "file") refuse("install-tarball-shape", "path-conflict", entry);
      this.above.add(ancestor);
    }
    this.named.set(relative, kind);
  }
}

/** The end of the archive at `offset`, a zero block: at least one more zero block, and nothing but zero blocks. */
function checkEnd(archive: Uint8Array, offset: number): void {
  const rest = archive.subarray(offset + BLOCK);
  if (rest.length === 0) refuse("install-tarball-shape", "missing-end", null);
  if (rest.length % BLOCK !== 0 || !isZero(rest)) refuse("install-tarball-shape", "trailing-data", null);
}

/** The entries of the uncompressed archive. */
function readArchive(archive: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  const paths = new PathTable();
  let offset = 0;
  for (let entry = 0; ; entry++) {
    if (offset === archive.length) refuse("install-tarball-shape", "missing-end", null);
    if (offset + BLOCK > archive.length) refuse("install-tarball-shape", "truncated", entry);
    const block = archive.subarray(offset, offset + BLOCK);
    if (isZero(block)) {
      checkEnd(archive, offset);
      return entries;
    }
    if (!checksumMatches(block)) refuse("install-tarball-shape", "bad-checksum", entry);
    if (LATIN1.decode(block.subarray(257, 265)) !== USTAR_MAGIC) refuse("install-tarball-shape", "not-ustar", entry);
    const sizeField = LATIN1.decode(block.subarray(124, 136));
    if (!OCTAL_SIZE.test(sizeField)) refuse("install-tarball-shape", "bad-header", entry);
    const size = Number.parseInt(sizeField, 8);
    const full = headerPath(block, entry);
    const type = LATIN1.decode(block.subarray(156, 157));
    if (EXTENDED_TYPES.includes(type)) refuse("install-tarball-shape", "extended-header", entry);
    const directory = type === DIRECTORY_TYPE;
    if (!directory && !REGULAR_TYPES.includes(type)) refuse("install-tarball-shape", "entry-type", entry);
    if (directory && size !== 0) refuse("install-tarball-shape", "bad-header", entry);
    const bodyStart = offset + BLOCK;
    if (bodyStart + size > archive.length) refuse("install-tarball-shape", "truncated", entry);
    const relative = packagePath(full, directory, entry);
    offset = bodyStart + Math.ceil(size / BLOCK) * BLOCK;
    if (relative === "") continue;
    paths.add(relative, directory ? "directory" : "file", entry);
    entries.push(
      Object.freeze(
        directory
          ? { kind: "directory", path: relative }
          : { kind: "file", path: relative, bytes: archive.slice(bodyStart, bodyStart + size) },
      ),
    );
  }
}

/** The files and directories of the npm tarball `tarball`, or its one refusal; frozen either way. */
export function readProviderTarball(tarball: Uint8Array): TarballRead {
  try {
    const entries = readArchive(decompress(tarball));
    return Object.freeze({ ok: true, entries: Object.freeze(entries) });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return Object.freeze({ ok: false, refusal: error.refusal });
  }
}
