/**
 * The provider installer's verifier (#3538): integrity, registry signature, SLSA provenance and trusted publisher, each
 * a pure function over bytes the registry served, run here on the recorded responses of tests/fixtures/provider-install
 * (its README says how each was fetched) with the pinned npm keys and the pinned Sigstore trusted root, offline.
 *
 * The recorded versions are the cases the plan measured: redis 0.1.4, opcua 0.1.4 and db2 0.1.4 pass every check;
 * redis 0.1.1 passes every check too (only the catalog and the downgrade rule refuse it); redis 0.1.0 has a signature
 * and provenance but no trusted publisher; redis 0.0.0-stage has a signature and nothing else. A test that edits a
 * recorded document does so where the registry could serve the edited shape but no recorded version has it.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pinnedKeys from "@/lib/provider-install/npm-keys.json";
import {
  PINNED_NPM_KEYS,
  type PackageVersion,
  pinnedTrustMaterial,
  PROVENANCE_ISSUER,
  PROVENANCE_SUBJECT_ALTERNATIVE_NAME,
  identityReason,
  statementReason,
  verifyIntegrity,
  verifyProvenance,
  verifyRegistrySignature,
  verifyTrustedPublisher,
} from "@/lib/provider-install/verify";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "fixtures", "provider-install");

function bytes(file: string): Uint8Array {
  return readFileSync(join(FIXTURES, file));
}

function json(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURES, file), "utf8"));
}

/** A fresh copy of the recorded packument of `@libredb/provider-<engine>`, so a test may edit it. */
function packument(engine: string): Record<string, any> {
  return json(`packument-provider-${engine}.json`);
}

function id(engine: string, version: string): PackageVersion {
  return { name: `@libredb/provider-${engine}`, version };
}

/** The `dist.integrity` the recorded packument states for one version. */
function integrityOf(engine: string, version: string): string {
  return packument(engine).versions[version].dist.integrity;
}

function attestations(engine: string, version: string): Record<string, any> {
  return json(`attestations-provider-${engine}-${version}.json`);
}

const SLSA = "https://slsa.dev/provenance/v1";

/** The decoded in-toto statement of a recorded SLSA attestation. */
function statementOf(document: Record<string, any>): Record<string, any> {
  const slsa = document.attestations.find((entry: Record<string, any>) => entry.predicateType === SLSA);
  return JSON.parse(Buffer.from(slsa.bundle.dsseEnvelope.payload, "base64").toString("utf8"));
}

function hexOf(integrity: string): string {
  return Buffer.from(integrity.slice("sha512-".length), "base64").toString("hex");
}

const TRUST = pinnedTrustMaterial();

const PASSING: readonly [string, string][] = [
  ["redis", "0.1.4"],
  ["redis", "0.1.1"],
  ["opcua", "0.1.4"],
  ["db2", "0.1.4"],
];

describe("the recorded versions the plan measured as passing", () => {
  test.each(PASSING)("%s %s passes all four checks", (engine, version) => {
    const integrity = integrityOf(engine, version);
    const tarball = bytes(`provider-${engine}-${version}.tgz`);
    expect(verifyIntegrity(id(engine, version), tarball, integrity, packument(engine))).toBeNull();
    expect(verifyRegistrySignature(id(engine, version), integrity, packument(engine), PINNED_NPM_KEYS)).toBeNull();
    expect(verifyProvenance(id(engine, version), integrity, attestations(engine, version), TRUST)).toBeNull();
    expect(verifyTrustedPublisher(id(engine, version), packument(engine))).toBeNull();
  });
});

describe("verifyIntegrity", () => {
  test("a tarball with one flipped byte is refused by install-integrity", () => {
    const integrity = integrityOf("redis", "0.1.4");
    expect(
      verifyIntegrity(id("redis", "0.1.4"), bytes("tampered-provider-redis-0.1.4.tgz"), integrity, packument("redis")),
    ).toEqual({
      rule: "install-integrity",
      name: "@libredb/provider-redis",
      version: "0.1.4",
      reason: `the tarball's sha512 is ${sha512Integrity(bytes("tampered-provider-redis-0.1.4.tgz"))}, not the set's ${integrity}`,
    });
  });

  test("a set integrity that names another artifact refuses the tarball", () => {
    const refusal = verifyIntegrity(
      id("redis", "0.1.4"),
      bytes("provider-redis-0.1.4.tgz"),
      integrityOf("opcua", "0.1.4"),
      packument("redis"),
    );
    expect(refusal?.rule).toBe("install-integrity");
    expect(refusal?.reason).toStartWith("the tarball's sha512 is ");
  });

  test("a packument whose dist.integrity differs from the set's is refused even when the tarball matches the set", () => {
    const recorded = packument("redis");
    recorded.versions["0.1.4"].dist.integrity = integrityOf("redis", "0.1.1");
    expect(
      verifyIntegrity(id("redis", "0.1.4"), bytes("provider-redis-0.1.4.tgz"), integrityOf("redis", "0.1.4"), recorded),
    ).toEqual({
      rule: "install-integrity",
      name: "@libredb/provider-redis",
      version: "0.1.4",
      reason: `the registry's dist.integrity is ${integrityOf("redis", "0.1.1")}, not the set's ${integrityOf("redis", "0.1.4")}`,
    });
  });
});

function sha512Integrity(data: Uint8Array): string {
  return `sha512-${createHash("sha512").update(data).digest("base64")}`;
}

describe("a packument that does not hold the version", () => {
  test("every check that reads the packument refuses it by its own rule", () => {
    const missing = id("redis", "9.9.9");
    const integrity = integrityOf("redis", "0.1.4");
    const reason = "the registry's packument holds no version 9.9.9";
    expect(verifyIntegrity(missing, bytes("provider-redis-0.1.4.tgz"), integrity, packument("redis"))).toEqual({
      rule: "install-integrity",
      ...missing,
      reason,
    });
    expect(verifyRegistrySignature(missing, integrity, packument("redis"), PINNED_NPM_KEYS)).toEqual({
      rule: "install-registry-signature",
      ...missing,
      reason,
    });
    expect(verifyTrustedPublisher(missing, packument("redis"))).toEqual({
      rule: "install-trusted-publisher",
      ...missing,
      reason,
    });
  });
});

describe("verifyRegistrySignature", () => {
  test("the placeholder 0.0.0-stage, signed once, passes", () => {
    expect(
      verifyRegistrySignature(
        id("redis", "0.0.0-stage"),
        integrityOf("redis", "0.0.0-stage"),
        packument("redis"),
        PINNED_NPM_KEYS,
      ),
    ).toBeNull();
  });

  test("a signature over another integrity does not verify", () => {
    expect(
      verifyRegistrySignature(id("redis", "0.1.4"), integrityOf("redis", "0.1.1"), packument("redis"), PINNED_NPM_KEYS),
    ).toEqual({
      rule: "install-registry-signature",
      name: "@libredb/provider-redis",
      version: "0.1.4",
      reason: `signature 0 by key SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U does not verify over @libredb/provider-redis@0.1.4:${integrityOf("redis", "0.1.1")}`,
    });
  });

  test("a version with no signatures is refused", () => {
    const recorded = packument("redis");
    delete recorded.versions["0.1.4"].dist.signatures;
    expect(
      verifyRegistrySignature(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), recorded, PINNED_NPM_KEYS)?.reason,
    ).toBe("the registry states no signature for this version");
    recorded.versions["0.1.4"].dist.signatures = [];
    expect(
      verifyRegistrySignature(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), recorded, PINNED_NPM_KEYS)?.reason,
    ).toBe("the registry states no signature for this version");
  });

  test("a malformed signature entry is refused by its index", () => {
    const recorded = packument("redis");
    recorded.versions["0.1.4"].dist.signatures.push({ keyid: 7 });
    expect(
      verifyRegistrySignature(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), recorded, PINNED_NPM_KEYS)?.reason,
    ).toBe("signature 2 is not an object with a string keyid and sig");
  });

  test("every signature must verify: one by a key outside the pin refuses the version", () => {
    const recorded = packument("redis");
    recorded.versions["0.1.4"].dist.signatures[1].keyid = "SHA256:unknown";
    expect(
      verifyRegistrySignature(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), recorded, PINNED_NPM_KEYS)?.reason,
    ).toBe("signature 1 names key SHA256:unknown, which is not a pinned npm registry key");
  });

  test("a key counts only where it had not expired when the version was published (npm's rule)", () => {
    const published = packument("redis").time["0.1.4"];
    const expired = PINNED_NPM_KEYS.map((key) => ({ ...key, expires: published }));
    expect(
      verifyRegistrySignature(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), packument("redis"), expired)?.reason,
    ).toBe(
      `signature 0 names key SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U, which expired at ${published}, not after the version's publish time ${published}`,
    );
    const later = PINNED_NPM_KEYS.map((key) => ({ ...key, expires: "2026-12-14T11:53:55.569Z" }));
    expect(
      verifyRegistrySignature(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), packument("redis"), later),
    ).toBeNull();
  });

  test("a version without a readable publish time is refused, since no key's expiry can be judged", () => {
    const recorded = packument("redis");
    delete recorded.time["0.1.4"];
    expect(
      verifyRegistrySignature(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), recorded, PINNED_NPM_KEYS)?.reason,
    ).toBe("the registry states no readable publish time for this version");
  });

  test("the pin is the registry's keys document, every key ECDSA P-256", () => {
    expect(PINNED_NPM_KEYS).toEqual(pinnedKeys.keys);
    for (const key of pinnedKeys.keys) {
      expect([key.keytype, key.scheme]).toEqual(["ecdsa-sha2-nistp256", "ecdsa-sha2-nistp256"]);
    }
  });
});

describe("verifyProvenance", () => {
  test("redis 0.1.0, published by a maintainer, still carries provenance from release.yml on main", () => {
    expect(
      verifyProvenance(id("redis", "0.1.0"), integrityOf("redis", "0.1.0"), attestations("redis", "0.1.0"), TRUST),
    ).toBeNull();
  });

  test("a version the registry lists no attestations for is refused", () => {
    expect(verifyProvenance(id("redis", "0.0.0-stage"), integrityOf("redis", "0.0.0-stage"), null, TRUST)).toEqual({
      rule: "install-provenance",
      name: "@libredb/provider-redis",
      version: "0.0.0-stage",
      reason: "the registry lists no attestations for this version",
    });
  });

  test("an attestations document of another shape is refused", () => {
    for (const document of [{}, [], { attestations: {} }, { attestations: ["x"] }]) {
      expect(verifyProvenance(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), document, TRUST)?.reason).toBe(
        "the attestations document is not an object holding an attestations array of objects",
      );
    }
  });

  test("no SLSA v1 attestation, or more than one, is refused", () => {
    const document = attestations("redis", "0.1.4");
    const slsa = document.attestations.find((entry: Record<string, any>) => entry.predicateType === SLSA);
    const without = { attestations: document.attestations.filter((entry: unknown) => entry !== slsa) };
    expect(verifyProvenance(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), without, TRUST)?.reason).toBe(
      "the version has 0 SLSA v1 provenance attestations, not exactly one",
    );
    const twice = { attestations: [...document.attestations, slsa] };
    expect(verifyProvenance(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), twice, TRUST)?.reason).toBe(
      "the version has 2 SLSA v1 provenance attestations, not exactly one",
    );
  });

  test("a statement with one flipped payload byte fails Sigstore verification", () => {
    const refusal = verifyProvenance(
      id("redis", "0.1.4"),
      integrityOf("redis", "0.1.4"),
      json("tampered-attestations-provider-redis-0.1.4.json"),
      TRUST,
    );
    expect(refusal?.rule).toBe("install-provenance");
    expect(refusal?.reason).toStartWith("the Sigstore bundle does not verify (TLOG_BODY_ERROR): ");
  });

  test("a bundle that is not a Sigstore bundle is refused", () => {
    const document = attestations("redis", "0.1.4");
    const slsa = document.attestations.find((entry: Record<string, any>) => entry.predicateType === SLSA);
    slsa.bundle = { mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json" };
    const refusal = verifyProvenance(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), document, TRUST);
    expect(refusal?.reason).toStartWith("the Sigstore bundle is malformed: ");
  });

  test("a bundle that carries a message signature instead of an in-toto envelope is refused", () => {
    const document = attestations("redis", "0.1.4");
    const slsa = document.attestations.find((entry: Record<string, any>) => entry.predicateType === SLSA);
    const { dsseEnvelope, ...rest } = slsa.bundle;
    slsa.bundle = {
      ...rest,
      messageSignature: {
        messageDigest: { algorithm: "SHA2_256", digest: createHash("sha256").update("x").digest("base64") },
        signature: dsseEnvelope.signatures[0].sig,
      },
    };
    expect(verifyProvenance(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), document, TRUST)?.reason).toBe(
      "the Sigstore bundle carries a message signature, not an in-toto envelope",
    );
  });

  test("an error that is not Sigstore's own validation or verification error is raised, not refused", () => {
    const broken = {} as ReturnType<typeof pinnedTrustMaterial>;
    expect(() =>
      verifyProvenance(id("redis", "0.1.4"), integrityOf("redis", "0.1.4"), attestations("redis", "0.1.4"), broken),
    ).toThrow(TypeError);
  });

  test("a validly signed provenance from another repository's release workflow is refused by its signer identity", () => {
    const refusal = verifyProvenance(
      { name: "@sigstore/verify", version: "4.1.5" },
      integrityOf("redis", "0.1.4"),
      json("attestations-sigstore-verify-4.1.5.json"),
      TRUST,
    );
    expect(refusal).toEqual({
      rule: "install-provenance",
      name: "@sigstore/verify",
      version: "4.1.5",
      reason: `the signing certificate names https://github.com/sigstore/sigstore-js/.github/workflows/release.yml@refs/heads/main issued by ${PROVENANCE_ISSUER}, not ${PROVENANCE_SUBJECT_ALTERNATIVE_NAME} issued by ${PROVENANCE_ISSUER}`,
    });
  });

  test("a verified statement for another version is refused by its subject", () => {
    expect(
      verifyProvenance(id("redis", "0.1.1"), integrityOf("redis", "0.1.1"), attestations("redis", "0.1.4"), TRUST)
        ?.reason,
    ).toBe(
      'the statement\'s subject[0].name is "pkg:npm/%40libredb/provider-redis@0.1.4", not "pkg:npm/%40libredb/provider-redis@0.1.1"',
    );
  });
});

describe("identityReason compares the certificate identity exactly", () => {
  test("the release workflow on main, issued by GitHub Actions, passes", () => {
    expect(
      identityReason({
        subjectAlternativeName: PROVENANCE_SUBJECT_ALTERNATIVE_NAME,
        extensions: { issuer: PROVENANCE_ISSUER },
      }),
    ).toBeNull();
  });

  test.each([
    [
      "another ref",
      `${PROVENANCE_SUBJECT_ALTERNATIVE_NAME.replace("refs/heads/main", "refs/heads/mainline")}`,
      PROVENANCE_ISSUER,
    ],
    ["a longer SAN a pattern match would accept", `${PROVENANCE_SUBJECT_ALTERNATIVE_NAME}x`, PROVENANCE_ISSUER],
    ["another issuer", PROVENANCE_SUBJECT_ALTERNATIVE_NAME, "https://token.actions.githubusercontent.com.example"],
    ["no issuer", PROVENANCE_SUBJECT_ALTERNATIVE_NAME, undefined],
  ])("%s is refused", (_case, subjectAlternativeName, issuer) => {
    expect(identityReason({ subjectAlternativeName, extensions: { issuer } })).toBe(
      `the signing certificate names ${subjectAlternativeName} issued by ${issuer}, not ${PROVENANCE_SUBJECT_ALTERNATIVE_NAME} issued by ${PROVENANCE_ISSUER}`,
    );
  });

  test("a signer without a certificate identity is refused", () => {
    expect(identityReason(undefined)).toBe(
      `the signing certificate names undefined issued by undefined, not ${PROVENANCE_SUBJECT_ALTERNATIVE_NAME} issued by ${PROVENANCE_ISSUER}`,
    );
  });
});

describe("statementReason checks the verified statement's fields exactly", () => {
  const recorded = () => statementOf(attestations("redis", "0.1.4"));
  const hex = hexOf(integrityOf("redis", "0.1.4"));
  const IN_TOTO = "application/vnd.in-toto+json";

  test("the recorded statement of redis 0.1.4 passes", () => {
    expect(statementReason(IN_TOTO, recorded(), id("redis", "0.1.4"), hex)).toBeNull();
  });

  test("a payload type other than in-toto is refused", () => {
    expect(statementReason("text/plain", recorded(), id("redis", "0.1.4"), hex)).toBe(
      'the envelope\'s payloadType is "text/plain", not "application/vnd.in-toto+json"',
    );
  });

  const WORKFLOW = "predicate.buildDefinition.externalParameters.workflow";
  const BUILD_TYPE = "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1";
  const edits: readonly [string, string, (statement: Record<string, any>) => void, string][] = [
    [
      "another statement type",
      "_type",
      (s) => (s._type = "https://in-toto.io/Statement/v0.1"),
      '"https://in-toto.io/Statement/v0.1", not "https://in-toto.io/Statement/v1"',
    ],
    [
      "another predicate type",
      "predicateType",
      (s) => (s.predicateType = "https://slsa.dev/provenance/v0.2"),
      '"https://slsa.dev/provenance/v0.2", not "https://slsa.dev/provenance/v1"',
    ],
    ["a second subject", "subject.length", (s) => s.subject.push(s.subject[0]), "2, not 1"],
    ["another digest", "subject[0].digest.sha512", (s) => (s.subject[0].digest.sha512 = "00"), `"00", not "${hex}"`],
    [
      "another build type",
      "predicate.buildDefinition.buildType",
      (s) => (s.predicate.buildDefinition.buildType = "https://example.com/other"),
      `"https://example.com/other", not "${BUILD_TYPE}"`,
    ],
    [
      "no predicate",
      "predicate.buildDefinition.buildType",
      (s) => delete s.predicate,
      `undefined, not "${BUILD_TYPE}"`,
    ],
    [
      "another repository",
      `${WORKFLOW}.repository`,
      (s) =>
        (s.predicate.buildDefinition.externalParameters.workflow.repository =
          "https://github.com/libredb/libredb-studio"),
      '"https://github.com/libredb/libredb-studio", not "https://github.com/libredb/libredb-studio-plugins"',
    ],
    [
      "another workflow path",
      `${WORKFLOW}.path`,
      (s) => (s.predicate.buildDefinition.externalParameters.workflow.path = ".github/workflows/ci.yml"),
      '".github/workflows/ci.yml", not ".github/workflows/release.yml"',
    ],
    [
      "another ref",
      `${WORKFLOW}.ref`,
      (s) => (s.predicate.buildDefinition.externalParameters.workflow.ref = "refs/tags/0.1.4"),
      '"refs/tags/0.1.4", not "refs/heads/main"',
    ],
  ];

  test.each(edits)("a statement with %s is refused", (_case, field, edit, difference) => {
    const statement = recorded();
    edit(statement);
    expect(statementReason(IN_TOTO, statement, id("redis", "0.1.4"), hex)).toBe(
      `the statement's ${field} is ${difference}`,
    );
  });

  test("a statement that is not an object is refused", () => {
    expect(statementReason(IN_TOTO, [], id("redis", "0.1.4"), hex)).toBe(
      'the statement\'s _type is undefined, not "https://in-toto.io/Statement/v1"',
    );
  });
});

describe("verifyTrustedPublisher", () => {
  test("a maintainer publish (redis 0.1.0) is refused", () => {
    expect(verifyTrustedPublisher(id("redis", "0.1.0"), packument("redis"))).toEqual({
      rule: "install-trusted-publisher",
      name: "@libredb/provider-redis",
      version: "0.1.0",
      reason:
        "the registry states no GitHub trusted publisher for this version (_npmUser.trustedPublisher.id is undefined)",
    });
  });

  test("the placeholder 0.0.0-stage is refused", () => {
    expect(verifyTrustedPublisher(id("redis", "0.0.0-stage"), packument("redis"))?.rule).toBe(
      "install-trusted-publisher",
    );
  });

  test("a trusted publisher other than GitHub is refused", () => {
    const recorded = packument("redis");
    recorded.versions["0.1.4"]._npmUser.trustedPublisher.id = "gitlab";
    expect(verifyTrustedPublisher(id("redis", "0.1.4"), recorded)?.reason).toBe(
      'the registry states no GitHub trusted publisher for this version (_npmUser.trustedPublisher.id is "gitlab")',
    );
  });
});
