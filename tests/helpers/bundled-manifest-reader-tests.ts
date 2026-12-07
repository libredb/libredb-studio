/**
 * The cases every discovery exporter's bundled manifest reader is held to, registered once in each exporter's test
 * file (tests/unit/docker-discover.test.ts and tests/unit/docker-discover-kubernetes.test.ts), since each script
 * carries its own copy of the reader and the copies are held to one text by the first of those files.
 *
 * The reader takes the bundled providers directory from `LIBREDB_BUNDLED_PROVIDERS_DIR`, reads its lock and, for each
 * entry in the lock's order, that package's manifest, each file at most `BUNDLED_FILE_BYTES` bytes before it is parsed,
 * and keeps of each engine its id, its resource discovery and its container discovery's env keys and command password
 * flag. A failure throws one line naming the variable or the file, never a file's text: an exporter started on a
 * reason a file's text could choose must not echo that text into its log.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as nodeFs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  BUNDLED_LOCK_FILE,
  type BundledPackage,
  bundledManifestPath,
  committedBundledPackages,
  writeBundledProviders,
} from "./bundled-providers-fixture";

/** One engine as the reader keeps it. */
interface ReadEngine {
  readonly id: string;
  readonly resourceDiscovery?: unknown;
  readonly envKeys?: unknown;
  readonly commandPasswordFlag?: unknown;
}

/** One package as the reader answers it. */
interface ReadPackage {
  readonly name: string;
  readonly version: string;
  readonly engines: readonly ReadEngine[];
}

/** An exporter's reader and its byte cap, as the script exports them. */
export interface BundledManifestReader {
  readonly read: (env: Record<string, string | undefined>, files?: typeof nodeFs) => readonly ReadPackage[];
  readonly fileBytes: number;
}

const VARIABLE = "LIBREDB_BUNDLED_PROVIDERS_DIR";

/** A planted package whose manifest states the engines `ids`, each with nothing but its id. */
function planted(name: string, version: string, ids: readonly string[]): BundledPackage {
  return { name, version, manifest: { engines: ids.map((id) => ({ id })) } };
}

/** Registers the reader's cases under one describe block. */
export function describeBundledManifestReader(reader: BundledManifestReader): void {
  describe("the bundled manifest reader", () => {
    const made: string[] = [];
    afterEach(() => {
      for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
    });

    /** A bundled providers directory removed after the case. */
    function bundled(packages?: readonly BundledPackage[]): string {
      const directory = writeBundledProviders(packages);
      made.push(directory);
      return directory;
    }

    /** The message the reader throws for `env`; a reader that answers fails the case. */
    function refusal(env: Record<string, string | undefined>): string {
      try {
        reader.read(env);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error("the reader answered where it must refuse");
    }

    test("reads the manifest of every package the bundled lock lists, in the lock's order, and no file the lock does not list", () => {
      const alpha = planted("@planted/provider-alpha", "1.2.0", ["alpha"]);
      const beta = planted("planted-beta", "0.1.0-rc.1", ["beta", "gamma"]);
      const unlisted = planted("planted-unlisted", "1.0.0", ["delta"]);
      const directory = bundled([beta, alpha]);
      const unlistedFile = bundledManifestPath(directory, unlisted);
      mkdirSync(path.dirname(unlistedFile), { recursive: true });
      writeFileSync(unlistedFile, JSON.stringify(unlisted.manifest));
      const opened: string[] = [];
      const files = {
        ...nodeFs,
        openSync: (file: nodeFs.PathLike, flags: nodeFs.OpenMode) => {
          opened.push(String(file));
          return nodeFs.openSync(file, flags);
        },
      } as typeof nodeFs;

      const read = reader.read({ [VARIABLE]: directory }, files);

      expect(read.map(({ name, version }) => `${name}@${version}`)).toEqual([
        "planted-beta@0.1.0-rc.1",
        "@planted/provider-alpha@1.2.0",
      ]);
      expect(read.map(({ engines }) => engines.map(({ id }) => id))).toEqual([["beta", "gamma"], ["alpha"]]);
      expect(opened).toEqual([
        path.join(directory, BUNDLED_LOCK_FILE),
        bundledManifestPath(directory, beta),
        bundledManifestPath(directory, alpha),
      ]);
    });

    test("reads every committed bundled package's engines", () => {
      const committed = committedBundledPackages();
      const read = reader.read({ [VARIABLE]: bundled() });
      expect(read.map(({ name }) => name)).toEqual(committed.map(({ name }) => name));
      expect(read.map(({ engines }) => engines.map(({ id }) => id))).toEqual(
        committed.map(({ manifest }) => (manifest as { engines: { id: string }[] }).engines.map(({ id }) => id)),
      );
    });

    test("keeps of each engine its id, its resource discovery and its container discovery's env keys and command password flag, and nothing else", () => {
      const resourceDiscovery = { connection: "plantedConnection", kinds: [{ slug: "planted" }] };
      const directory = bundled([
        {
          name: "planted-kept",
          version: "1.0.0",
          manifest: {
            name: "planted-kept",
            engines: [
              {
                id: "alpha",
                displayName: "Alpha",
                resourceDiscovery,
                discovery: {
                  variants: [{ label: "Alpha" }],
                  envKeys: ["ALPHA_PASSWORD"],
                  commandPasswordFlag: "--planted-flag",
                  connection: "plantedDiscovered",
                },
              },
              { id: "beta", displayName: "Beta" },
            ],
          },
        },
      ]);

      const [kept] = reader.read({ [VARIABLE]: directory });

      expect(kept.engines).toStrictEqual([
        { id: "alpha", resourceDiscovery, envKeys: ["ALPHA_PASSWORD"], commandPasswordFlag: "--planted-flag" },
        { id: "beta", resourceDiscovery: undefined, envKeys: undefined, commandPasswordFlag: undefined },
      ]);
    });

    test("refuses, naming the variable or the file and never its text, without the variable, a readable lock or a readable manifest under the size cap", () => {
      const marker = `planted${randomUUID().replaceAll("-", "")}`;
      // Over the cap by a padding member, so each file would be read as a valid one were the cap not applied.
      const pad = `${marker}${"a".repeat(reader.fileBytes)}`;
      const listed = planted("planted-listed", "1.0.0", ["alpha"]);

      expect(refusal({})).toContain(VARIABLE);
      expect(refusal({ [VARIABLE]: "   " })).toContain(VARIABLE);

      const empty = mkdtempSync(path.join(tmpdir(), "libredb-bundled-"));
      made.push(empty);
      expect(refusal({ [VARIABLE]: empty })).toContain(path.join(empty, BUNDLED_LOCK_FILE));

      const lockCases: readonly string[] = [
        `{ "entries": [ ${marker}`,
        JSON.stringify({ entries: [], pad }),
        JSON.stringify({ lockVersion: 2 }),
        JSON.stringify({ entries: "planted" }),
        JSON.stringify({ entries: [{ name: 5, version: "1.0.0" }] }),
        JSON.stringify({ entries: [{ version: "1.0.0" }] }),
        JSON.stringify({ entries: [{ name: "../outside", version: "1.0.0" }] }),
        JSON.stringify({ entries: [{ name: "planted-listed", version: "../.." }] }),
        JSON.stringify({ entries: [{ name: "planted-listed" }] }),
      ];
      for (const lock of lockCases) {
        const directory = bundled([listed]);
        const lockFile = path.join(directory, BUNDLED_LOCK_FILE);
        writeFileSync(lockFile, lock);
        const message = refusal({ [VARIABLE]: directory });
        expect(message).toContain(lockFile);
        expect(message).not.toContain(marker);
      }

      const missing = bundled([listed]);
      rmSync(bundledManifestPath(missing, listed));
      expect(refusal({ [VARIABLE]: missing })).toContain(bundledManifestPath(missing, listed));

      const manifestCases: readonly string[] = [
        `{ "engines": [ ${marker}`,
        JSON.stringify({ engines: [{ id: "alpha" }], pad }),
        JSON.stringify({ name: marker }),
        JSON.stringify({ engines: { id: marker } }),
        JSON.stringify({ engines: [{ id: 5 }] }),
        JSON.stringify({ engines: [null] }),
      ];
      for (const manifest of manifestCases) {
        const directory = bundled([{ ...listed, manifest }]);
        const message = refusal({ [VARIABLE]: directory });
        expect(message).toContain(bundledManifestPath(directory, listed));
        expect(message).not.toContain(marker);
      }
    });
  });
}
