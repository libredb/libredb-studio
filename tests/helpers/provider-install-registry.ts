/**
 * An offline npm registry for the provider installer's tests (scripts/providers-install.ts): its fetch answers each URL
 * the installer reads from the recorded responses under tests/fixtures/provider-install, and from a provider catalog
 * package built here, whose rows are the recorded versions' alone, and from provider packages a test builds.
 *
 * The catalog package is `package/package.json` and `package/catalog.json` (one of the recorded catalog documents,
 * `catalog-<version>.json`) in a gzip over a POSIX ustar archive, its packument written here: its `dist.integrity` the
 * tarball's sha512, one registry signature over `<name>@<version>:<integrity>` by a P-256 key this module generates
 * (`TEST_REGISTRY_KEY`, which a test adds to the pinned npm keys), and GitHub as its trusted publisher. It lists no
 * attestations, so a test verifies its provenance with a check that answers for the built packages alone. The one
 * published catalog recorded here, `RECORDED_CATALOG`, comes with its own attestations, which verify.
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { NpmRegistryKey } from "@/lib/provider-install/verify";

export const FIXTURES = path.join(import.meta.dir, "..", "fixtures", "provider-install");
const REGISTRY = "https://registry.npmjs.org";
const CATALOG = "@libredb/provider-catalog";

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

/** A gzip of `level` over a ustar archive of `files`, each a regular file by its path. */
function tarball(files: Readonly<Record<string, string | Uint8Array>>, level?: number): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = typeof text === "string" ? new TextEncoder().encode(text) : text;
    parts.push(header(name, body.length), body, new Uint8Array((512 - (body.length % 512)) % 512));
  }
  parts.push(new Uint8Array(1024));
  return gzipSync(Buffer.concat(parts), { level });
}

export function integrityOf(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** One version of a package the registry serves: its tarball, and its attestations document when it has one. */
export interface CatalogVersion {
  readonly version: string;
  readonly tarball: Uint8Array;
  readonly integrity: string;
  readonly attestations?: Uint8Array;
}

/** The published catalog 1.1.0 with its attestations document: it holds rows for redis 0.1.1 to 0.1.4. */
export const RECORDED_CATALOG: CatalogVersion = (() => {
  const bytes = readFileSync(path.join(FIXTURES, "provider-catalog-1.1.0.tgz"));
  const attestations = readFileSync(path.join(FIXTURES, "attestations-provider-catalog-1.1.0.json"));
  return { version: "1.1.0", tarball: bytes, integrity: integrityOf(bytes), attestations };
})();

/** A version of a provider package a test builds of `files`, by their path below the package, its gzip of `level`. */
export function packageVersion(
  version: string,
  files: Readonly<Record<string, string | Uint8Array>>,
  level?: number,
): CatalogVersion {
  const below = Object.entries(files).map(([file, body]) => [`package/${file}`, body]);
  const bytes = tarball(Object.fromEntries(below), level);
  return { version, tarball: bytes, integrity: integrityOf(bytes) };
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

/** The packument of the package `name` holding `versions`, `latest` its `dist-tags.latest`. */
function builtPackument(name: string, versions: readonly CatalogVersion[], latest: string): unknown {
  const entries = versions.map(({ version, integrity, attestations }) => {
    const signature = sign("sha256", Buffer.from(`${name}@${version}:${integrity}`), privateKey).toString("base64");
    return [
      version,
      {
        name,
        version,
        dist: {
          integrity,
          signatures: [{ keyid: TEST_REGISTRY_KEY.keyid, sig: signature }],
          ...(attestations === undefined ? {} : { attestations: { url: attestationsUrl(name, version) } }),
        },
        _npmUser: { name: "GitHub Actions", trustedPublisher: { id: "github" } },
      },
    ] as const;
  });
  return {
    name,
    "dist-tags": { latest },
    time: Object.fromEntries(versions.map(({ version }) => [version, "2026-12-14T00:00:00.000Z"])),
    versions: Object.fromEntries(entries),
  };
}

function packumentUrl(name: string): string {
  return `${REGISTRY}/${name.replace("/", "%2f")}`;
}

export function tarballUrl(name: string, version: string): string {
  return `${REGISTRY}/${name}/-/${name.split("/")[1]}-${version}.tgz`;
}

export function attestationsUrl(name: string, version: string): string {
  return `${REGISTRY}/-/npm/v1/attestations/${name.replace("/", "%2f")}@${version}`;
}

/** The recorded responses of the three provider packages: packuments, tarballs and attestation documents by URL. */
function recordedResponses(): Map<string, Uint8Array> {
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

/** Adds the built package `name` of `versions` to `responses`, `latest` its newest. */
export function serve(
  responses: Map<string, Uint8Array>,
  name: string,
  versions: readonly CatalogVersion[],
  latest: string,
): void {
  const packument = builtPackument(name, versions, latest);
  responses.set(packumentUrl(name), new TextEncoder().encode(JSON.stringify(packument)));
  for (const { version, tarball: bytes, attestations } of versions) {
    responses.set(tarballUrl(name, version), bytes);
    if (attestations !== undefined) responses.set(attestationsUrl(name, version), attestations);
  }
}

/** The responses with the catalog package of `versions` served, `latest` its newest. */
export function registryResponses(versions: readonly CatalogVersion[], latest: string): Map<string, Uint8Array> {
  const responses = recordedResponses();
  serve(responses, CATALOG, versions, latest);
  return responses;
}
