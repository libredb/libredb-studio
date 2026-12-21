/**
 * An offline npm registry for the provider installer's tests (scripts/providers-install.ts): its fetch answers each URL
 * the installer reads from the recorded responses under tests/fixtures/provider-install, and from a provider catalog
 * package built here, since `@libredb/provider-catalog` is not published yet.
 *
 * The catalog package is `package/package.json` and `package/catalog.json` (one of the recorded catalog documents,
 * `catalog-<version>.json`) in a gzip over a POSIX ustar archive, its packument written here: its `dist.integrity` the
 * tarball's sha512, one registry signature over `<name>@<version>:<integrity>` by a P-256 key this module generates
 * (`TEST_REGISTRY_KEY`, which a test adds to the pinned npm keys), and GitHub as its trusted publisher. It lists no
 * attestations, so a test verifies its provenance with a check that answers for the catalog alone.
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { NpmRegistryKey } from "@/lib/provider-install/verify";

export const FIXTURES = path.join(import.meta.dir, "..", "fixtures", "provider-install");
export const REGISTRY = "https://registry.npmjs.org";
export const CATALOG = "@libredb/provider-catalog";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

/** The registry key the built catalog packument is signed with. */
export const TEST_REGISTRY_KEY: NpmRegistryKey = {
  keyid: "SHA256:provider-install-test-key",
  key: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  expires: null,
};

/** The ustar header of a regular file `name` of `size` bytes. */
function header(name: string, size: number): Uint8Array {
  const block = new Uint8Array(512);
  const put = (offset: number, text: string) => block.set(new TextEncoder().encode(text), offset);
  put(0, name);
  put(100, "0000644\0");
  put(108, "0000000\0");
  put(116, "0000000\0");
  put(124, `${size.toString(8).padStart(11, "0")}\0`);
  put(136, "00000000000\0");
  put(156, "0");
  put(257, "ustar\u000000");
  block.fill(0x20, 148, 156);
  const sum = block.reduce((total, byte) => total + byte, 0);
  put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
  return block;
}

/** A gzip over a ustar archive of `files`, each a regular file by its path. */
export function tarball(files: Readonly<Record<string, string | Uint8Array>>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = typeof text === "string" ? new TextEncoder().encode(text) : text;
    parts.push(header(name, body.length), body, new Uint8Array((512 - (body.length % 512)) % 512));
  }
  parts.push(new Uint8Array(1024));
  return gzipSync(Buffer.concat(parts));
}

export function integrityOf(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** One version of a built catalog package: its tarball and the packument entry the registry would serve. */
export interface CatalogVersion {
  readonly version: string;
  readonly tarball: Uint8Array;
  readonly integrity: string;
}

/** A catalog package version holding `catalogJson`, `catalog-<version>.json` unless given. */
export function catalogVersion(version: string, catalogJson?: string): CatalogVersion {
  const files: Record<string, string> = {
    "package/package.json": `${JSON.stringify({ name: CATALOG, version })}\n`,
  };
  const text = catalogJson ?? readFileSync(path.join(FIXTURES, `catalog-${version}.json`), "utf8");
  if (text !== "") files["package/catalog.json"] = text;
  const bytes = tarball(files);
  return { version, tarball: bytes, integrity: integrityOf(bytes) };
}

/** The packument of the catalog package holding `versions`, `latest` its `dist-tags.latest`. */
export function catalogPackument(versions: readonly CatalogVersion[], latest: string): unknown {
  const entries = versions.map(({ version, integrity }) => {
    const signature = sign("sha256", Buffer.from(`${CATALOG}@${version}:${integrity}`), privateKey).toString("base64");
    return [
      version,
      {
        name: CATALOG,
        version,
        dist: { integrity, signatures: [{ keyid: TEST_REGISTRY_KEY.keyid, sig: signature }] },
        _npmUser: { name: "GitHub Actions", trustedPublisher: { id: "github" } },
      },
    ] as const;
  });
  return {
    name: CATALOG,
    "dist-tags": { latest },
    time: Object.fromEntries(versions.map(({ version }) => [version, "2026-12-14T00:00:00.000Z"])),
    versions: Object.fromEntries(entries),
  };
}

export function packumentUrl(name: string): string {
  return `${REGISTRY}/${name.replace("/", "%2f")}`;
}

export function tarballUrl(name: string, version: string): string {
  return `${REGISTRY}/${name}/-/${name.split("/")[1]}-${version}.tgz`;
}

export function attestationsUrl(name: string, version: string): string {
  return `${REGISTRY}/-/npm/v1/attestations/${name.replace("/", "%2f")}@${version}`;
}

/** The recorded responses of the three provider packages: packuments, tarballs and attestation documents by URL. */
export function recordedResponses(): Map<string, Uint8Array> {
  const responses = new Map<string, Uint8Array>();
  const read = (file: string) => readFileSync(path.join(FIXTURES, file));
  for (const engine of ["redis", "opcua", "db2"]) {
    responses.set(packumentUrl(`@libredb/provider-${engine}`), read(`packument-provider-${engine}.json`));
  }
  const versions = [
    ["redis", "0.1.4"],
    ["redis", "0.1.1"],
    ["redis", "0.1.0"],
    ["redis", "0.0.0-stage"],
    ["opcua", "0.1.4"],
    ["db2", "0.1.4"],
  ] as const;
  for (const [engine, version] of versions) {
    const name = `@libredb/provider-${engine}`;
    responses.set(tarballUrl(name, version), read(`provider-${engine}-${version}.tgz`));
    if (version !== "0.0.0-stage") {
      responses.set(attestationsUrl(name, version), read(`attestations-provider-${engine}-${version}.json`));
    }
  }
  return responses;
}

/** The responses with the catalog package of `versions` served, `latest` its newest. */
export function registryResponses(versions: readonly CatalogVersion[], latest: string): Map<string, Uint8Array> {
  const responses = recordedResponses();
  responses.set(packumentUrl(CATALOG), new TextEncoder().encode(JSON.stringify(catalogPackument(versions, latest))));
  for (const { version, tarball: bytes } of versions) responses.set(tarballUrl(CATALOG, version), bytes);
  return responses;
}
