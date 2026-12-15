/**
 * The provider installer's verifier (#3538): four checks over bytes the npm registry served for one version of a
 * provider package, each a pure function that answers null when the version passes and a refusal naming its rule id
 * when it does not. Nothing here fetches, writes or runs package code; the installer fetches, calls every check and
 * collects every refusal before it writes anything.
 *
 * - `install-integrity`: the tarball's sha512 is the set's integrity, and the packument's `dist.integrity` is the same.
 * - `install-registry-signature`: every `dist.signatures` entry is an ECDSA P-256 SHA-256 signature over
 *   `<name>@<version>:<integrity>` by a pinned npm registry key (`npm-keys.json`, the registry's `/-/npm/v1/keys`) that
 *   had not expired when the version was published (`time[version]`), npm's own rule. At least one signature is needed.
 * - `install-provenance`: the attestations document holds exactly one SLSA v1 provenance attestation, whose Sigstore
 *   bundle verifies against the pinned trusted root (`sigstore-trusted-root.json`, Sigstore's TUF target
 *   `trusted_root.json`): signature, certificate chain to Fulcio, transparency log inclusion and timestamp. Its
 *   certificate names exactly the plugins repository's release workflow on `refs/heads/main`, issued by GitHub Actions,
 *   and its in-toto statement names exactly this package version with the same sha512 and that workflow, repository,
 *   path and ref. `@sigstore/verify` treats a string SAN policy as a regular expression, so the identity is compared
 *   here, by equality, rather than through its policy argument.
 * - `install-trusted-publisher`: `_npmUser.trustedPublisher.id` is `github`. That field is in no signed object (neither
 *   the registry signature nor either attestation covers it), so the check rests on the registry's TLS answer alone; it
 *   is defence in depth behind the signed catalog row (lead decision Q1 of the plan).
 *
 * A malformed document the registry served is a refusal of the check that read it. An error that is neither, such as
 * a failure inside `@sigstore/verify` other than its own validation and verification errors, is raised.
 */
import { createHash, verify as verifySignature } from "node:crypto";
import { bundleFromJSON, type Envelope, ValidationError } from "@sigstore/bundle";
import { TrustedRoot } from "@sigstore/protobuf-specs";
import {
  type Signer,
  type TrustMaterial,
  toSignedEntity,
  toTrustMaterial,
  VerificationError,
  Verifier,
} from "@sigstore/verify";
import { isRecord } from "@/lib/is-record";
import npmKeys from "./npm-keys.json";
import trustedRoot from "./sigstore-trusted-root.json";

/** The rule ids of the four checks, as the installer prints them. */
export type VerifyRule =
  | "install-integrity"
  | "install-registry-signature"
  | "install-provenance"
  | "install-trusted-publisher";

/** One package version, as the set names it. */
export interface PackageVersion {
  readonly name: string;
  readonly version: string;
}

/** A refused check: its rule id, the version it refused and one sentence saying why. */
export interface VerifyRefusal extends PackageVersion {
  readonly rule: VerifyRule;
  readonly reason: string;
}

/** An npm registry signing key: its id, its SPKI DER public key in base64 and its expiry, null for none. */
export interface NpmRegistryKey {
  readonly keyid: string;
  readonly key: string;
  readonly expires: string | null;
}

/** The npm registry keys pinned from `https://registry.npmjs.org/-/npm/v1/keys`; every one is ECDSA P-256. */
export const PINNED_NPM_KEYS: readonly NpmRegistryKey[] = npmKeys.keys;

/** The certificate SAN of the plugins repository's release workflow on main, the only signer a provenance may name. */
export const PROVENANCE_SUBJECT_ALTERNATIVE_NAME =
  "https://github.com/libredb/libredb-studio-plugins/.github/workflows/release.yml@refs/heads/main";

/** The OIDC issuer of GitHub Actions, the only issuer the signing certificate may name. */
export const PROVENANCE_ISSUER = "https://token.actions.githubusercontent.com";

const SLSA_PROVENANCE_V1 = "https://slsa.dev/provenance/v1";

/**
 * Sigstore trust material from the pinned `sigstore-trusted-root.json`, Sigstore's TUF target `trusted_root.json`
 * (tests/fixtures/provider-install/README.md says how it was fetched).
 */
export function pinnedTrustMaterial(): TrustMaterial {
  return toTrustMaterial(TrustedRoot.fromJSON(trustedRoot));
}

function refusal(rule: VerifyRule, id: PackageVersion, reason: string): VerifyRefusal {
  return { rule, name: id.name, version: id.version, reason };
}

/** The packument's manifest of one version, or null when it holds none. */
function versionManifest(packument: unknown, version: string): Record<string, unknown> | null {
  const versions = isRecord(packument) ? packument.versions : undefined;
  const manifest = isRecord(versions) ? versions[version] : undefined;
  return isRecord(manifest) ? manifest : null;
}

/** The value at a path of nested objects, or undefined where a step is not an object. */
function at(value: unknown, ...path: (string | number)[]): unknown {
  let current = value;
  for (const step of path) {
    if (!isRecord(current) && !Array.isArray(current)) return undefined;
    current = (current as Record<string | number, unknown>)[step];
  }
  return current;
}

function missingVersion(version: string): string {
  return `the registry's packument holds no version ${version}`;
}

/**
 * `install-integrity`: the tarball's sha512 is the set's integrity, and the packument states the same `dist.integrity`.
 * @param id the package version the set names
 * @param tarball the tarball's bytes as fetched
 * @param integrity the set's `sha512-` integrity
 * @param packument the registry's packument of the package
 */
export function verifyIntegrity(
  id: PackageVersion,
  tarball: Uint8Array,
  integrity: string,
  packument: unknown,
): VerifyRefusal | null {
  const manifest = versionManifest(packument, id.version);
  if (manifest === null) return refusal("install-integrity", id, missingVersion(id.version));
  const actual = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
  if (actual !== integrity) {
    return refusal("install-integrity", id, `the tarball's sha512 is ${actual}, not the set's ${integrity}`);
  }
  const stated = at(manifest, "dist", "integrity");
  if (stated !== integrity) {
    return refusal("install-integrity", id, `the registry's dist.integrity is ${stated}, not the set's ${integrity}`);
  }
  return null;
}

/**
 * `install-registry-signature`: every registry signature of the version verifies over `<name>@<version>:<integrity>`
 * with a pinned key that had not expired at the version's publish time, and there is at least one.
 * @param id the package version the set names
 * @param integrity the verified `sha512-` integrity
 * @param packument the registry's packument of the package
 * @param keys the npm registry keys to accept, the pinned ones in the installer
 */
export function verifyRegistrySignature(
  id: PackageVersion,
  integrity: string,
  packument: unknown,
  keys: readonly NpmRegistryKey[],
): VerifyRefusal | null {
  const manifest = versionManifest(packument, id.version);
  if (manifest === null) return refusal("install-registry-signature", id, missingVersion(id.version));
  const signatures = at(manifest, "dist", "signatures");
  if (!Array.isArray(signatures) || signatures.length === 0) {
    return refusal("install-registry-signature", id, "the registry states no signature for this version");
  }
  const publishedAt = at(packument, "time", id.version);
  const published = typeof publishedAt === "string" ? Date.parse(publishedAt) : Number.NaN;
  if (Number.isNaN(published)) {
    return refusal("install-registry-signature", id, "the registry states no readable publish time for this version");
  }
  const message = Buffer.from(`${id.name}@${id.version}:${integrity}`, "utf8");
  for (const [index, entry] of signatures.entries()) {
    if (!isRecord(entry) || typeof entry.keyid !== "string" || typeof entry.sig !== "string") {
      return refusal(
        "install-registry-signature",
        id,
        `signature ${index} is not an object with a string keyid and sig`,
      );
    }
    const key = keys.find((candidate) => candidate.keyid === entry.keyid);
    if (key === undefined) {
      return refusal(
        "install-registry-signature",
        id,
        `signature ${index} names key ${entry.keyid}, which is not a pinned npm registry key`,
      );
    }
    if (key.expires !== null && !(published < Date.parse(key.expires))) {
      return refusal(
        "install-registry-signature",
        id,
        `signature ${index} names key ${key.keyid}, which expired at ${key.expires}, not after the version's publish time ${publishedAt}`,
      );
    }
    const publicKey = { key: Buffer.from(key.key, "base64"), format: "der", type: "spki" } as const;
    if (!verifySignature("sha256", message, publicKey, Buffer.from(entry.sig, "base64"))) {
      return refusal(
        "install-registry-signature",
        id,
        `signature ${index} by key ${key.keyid} does not verify over ${message.toString("utf8")}`,
      );
    }
  }
  return null;
}

/**
 * Why a signing certificate's identity is not the plugins release workflow on main issued by GitHub Actions, compared
 * by equality, or null when it is.
 * @param identity the identity `@sigstore/verify` read from the verified certificate
 */
export function identityReason(identity: Signer["identity"]): string | null {
  const name = identity?.subjectAlternativeName;
  const issuer = identity?.extensions?.issuer;
  if (name === PROVENANCE_SUBJECT_ALTERNATIVE_NAME && issuer === PROVENANCE_ISSUER) return null;
  return `the signing certificate names ${name} issued by ${issuer}, not ${PROVENANCE_SUBJECT_ALTERNATIVE_NAME} issued by ${PROVENANCE_ISSUER}`;
}

/**
 * Why a verified in-toto statement does not name this package version, its digest and the release workflow on main,
 * each field compared by equality, or null when it does.
 * @param payloadType the DSSE envelope's payload type, which its signature covers
 * @param statement the parsed payload
 * @param id the package version the set names
 * @param sha512Hex the verified sha512, in hex
 */
export function statementReason(
  payloadType: string,
  statement: unknown,
  id: PackageVersion,
  sha512Hex: string,
): string | null {
  if (payloadType !== "application/vnd.in-toto+json") {
    return `the envelope's payloadType is ${JSON.stringify(payloadType)}, not "application/vnd.in-toto+json"`;
  }
  const workflow = ["predicate", "buildDefinition", "externalParameters", "workflow"];
  const subjects = at(statement, "subject");
  const expected: readonly [string, unknown, unknown][] = [
    ["_type", at(statement, "_type"), "https://in-toto.io/Statement/v1"],
    ["predicateType", at(statement, "predicateType"), SLSA_PROVENANCE_V1],
    ["subject.length", Array.isArray(subjects) ? subjects.length : undefined, 1],
    ["subject[0].name", at(subjects, 0, "name"), `pkg:npm/${id.name.replace(/^@/, "%40")}@${id.version}`],
    ["subject[0].digest.sha512", at(subjects, 0, "digest", "sha512"), sha512Hex],
    [
      "predicate.buildDefinition.buildType",
      at(statement, "predicate", "buildDefinition", "buildType"),
      "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
    ],
    [
      `${workflow.join(".")}.repository`,
      at(statement, ...workflow, "repository"),
      "https://github.com/libredb/libredb-studio-plugins",
    ],
    [`${workflow.join(".")}.path`, at(statement, ...workflow, "path"), ".github/workflows/release.yml"],
    [`${workflow.join(".")}.ref`, at(statement, ...workflow, "ref"), "refs/heads/main"],
  ];
  for (const [field, actual, wanted] of expected) {
    if (actual !== wanted)
      return `the statement's ${field} is ${JSON.stringify(actual)}, not ${JSON.stringify(wanted)}`;
  }
  return null;
}

/** The sentence for a Sigstore validation or verification error; any other error is raised. */
function sigstoreFailure(error: unknown): string {
  if (error instanceof ValidationError) return `the Sigstore bundle is malformed: ${error.message}`;
  if (error instanceof VerificationError)
    return `the Sigstore bundle does not verify (${error.code}): ${error.message}`;
  throw error;
}

/**
 * `install-provenance`: exactly one SLSA v1 provenance attestation, its Sigstore bundle verified against the trust
 * material, its certificate identity and its statement compared exactly.
 * @param id the package version the set names
 * @param integrity the verified `sha512-` integrity
 * @param attestations the registry's attestations document of the version, or null when the packument lists none
 * @param trust the Sigstore trust material, the pinned trusted root's in the installer unless an operator names another
 */
export function verifyProvenance(
  id: PackageVersion,
  integrity: string,
  attestations: unknown,
  trust: TrustMaterial,
): VerifyRefusal | null {
  if (attestations === null) {
    return refusal("install-provenance", id, "the registry lists no attestations for this version");
  }
  const entries = at(attestations, "attestations");
  if (!isRecord(attestations) || !Array.isArray(entries) || !entries.every(isRecord)) {
    return refusal(
      "install-provenance",
      id,
      "the attestations document is not an object holding an attestations array of objects",
    );
  }
  const provenance = entries.filter((entry) => entry.predicateType === SLSA_PROVENANCE_V1);
  if (provenance.length !== 1) {
    return refusal(
      "install-provenance",
      id,
      `the version has ${provenance.length} SLSA v1 provenance attestations, not exactly one`,
    );
  }
  let signer: Signer;
  let envelope: Envelope;
  try {
    const bundle = bundleFromJSON(provenance[0].bundle);
    if (bundle.content.$case !== "dsseEnvelope") {
      return refusal(
        "install-provenance",
        id,
        "the Sigstore bundle carries a message signature, not an in-toto envelope",
      );
    }
    signer = new Verifier(trust).verify(toSignedEntity(bundle));
    envelope = bundle.content.dsseEnvelope;
  } catch (error) {
    return refusal("install-provenance", id, sigstoreFailure(error));
  }
  const identity = identityReason(signer.identity);
  if (identity !== null) return refusal("install-provenance", id, identity);
  const sha512Hex = Buffer.from(integrity.slice("sha512-".length), "base64").toString("hex");
  const statement = statementReason(envelope.payloadType, JSON.parse(envelope.payload.toString("utf8")), id, sha512Hex);
  return statement === null ? null : refusal("install-provenance", id, statement);
}

/**
 * `install-trusted-publisher`: the registry states GitHub as the version's trusted publisher.
 * @param id the package version the set names
 * @param packument the registry's packument of the package
 */
export function verifyTrustedPublisher(id: PackageVersion, packument: unknown): VerifyRefusal | null {
  const manifest = versionManifest(packument, id.version);
  if (manifest === null) return refusal("install-trusted-publisher", id, missingVersion(id.version));
  const publisher = at(manifest, "_npmUser", "trustedPublisher", "id");
  if (publisher === "github") return null;
  return refusal(
    "install-trusted-publisher",
    id,
    `the registry states no GitHub trusted publisher for this version (_npmUser.trustedPublisher.id is ${JSON.stringify(publisher)})`,
  );
}
