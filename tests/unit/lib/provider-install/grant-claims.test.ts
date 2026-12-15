/**
 * The claims a plan shows for each engine the installer left ungranted (src/lib/provider-install/grant-claims.ts): read
 * from the package's verified manifest as data, through the SDK's manifest validator and its composed grant, never by
 * running package code. Each such engine answers the claims its manifest's grant states and the grant register row an
 * operator would copy into the grants file, keyed by the lock entry's digest, without the package's review notes, which
 * are package text; an engine whose manifest states no grant answers no row.
 */
import { describe, expect, test } from "bun:test";
import { compileManifestValidator } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { loosenedClaims } from "@/lib/db/server-catalog-compose";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { reportClaims } from "@/lib/provider-install/grant-claims";
import type { InstallReport, InstallReportPackage } from "@/lib/provider-install/report";
import { manifestGrants, packageRow, rawManifest } from "../../../helpers/package-catalog";

const DIGEST = `sha256:${"1".repeat(64)}`;
const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const REASON_CANARY = "REASON-CANARY-3539";

/** A manifest of engines `ids`, the first stating a grant of `exposable` and `statementRead` with a review note. */
function manifest(ids: readonly string[], granted = true): Record<string, unknown> {
  const value = rawManifest(ids[0] as string);
  for (const id of ids.slice(1)) {
    const other = rawManifest(id);
    value.engines.push(...other.engines);
    (value.compatibility as unknown[]).push(...(other.compatibility as unknown[]));
  }
  if (granted) {
    const { grants } = packageRow({ name: "x", version: "1.0.0", digest: "" }, ids[0] as string, {
      exposable: true,
      statementRead: true,
    });
    (value.engines as Record<string, unknown>[])[0]!.grants = {
      grants: manifestGrants(grants),
      reasons: { exposable: REASON_CANARY },
    };
  }
  return value;
}

function pkg(overrides: Partial<InstallReportPackage> & { readonly manifestValue?: unknown }): InstallReportPackage {
  const { manifestValue, ...rest } = overrides;
  return {
    name: "@libredb/provider-acme",
    version: "1.2.3",
    integrity: INTEGRITY,
    outcome: "passed",
    engines: ["acmedb"],
    unpackedSize: 10,
    native: false,
    stateDirectory: false,
    ungrantedEngines: ["acmedb"],
    lockDigest: DIGEST,
    manifest: Buffer.from(JSON.stringify(manifestValue ?? manifest(["acmedb"]))).toString("base64"),
    ...rest,
  };
}

function report(packages: readonly InstallReportPackage[]): InstallReport {
  return { packages } as unknown as InstallReport;
}

describe("reportClaims", () => {
  test("an ungranted engine whose manifest states a grant answers its stated claims and the row to copy, without review notes", () => {
    const [claims] = reportClaims(report([pkg({})]));
    expect(claims?.name).toBe("@libredb/provider-acme");
    expect(claims?.version).toBe("1.2.3");
    const [engine] = claims?.engines ?? [];
    expect(engine?.engine).toBe("acmedb");
    // The row grants exposable and statementRead, but the engine requests neither, and Studio grants the more
    // restrictive of a request and its row, so the row loosens neither: they are not listed. It loosens the server
    // level read at admission, a claim the row grants through serverLevelWithoutDatabase, not one of its own name.
    expect(engine?.claims).toEqual([
      { member: "serverLevelAtAdmission", stated: null, restrictive: { field: null }, rowMember: null },
    ]);
    expect(engine?.grantRow?.package).toEqual({ name: "@libredb/provider-acme", version: "1.2.3", digest: DIGEST });
    expect(engine?.grantRow?.engine).toBe("acmedb");
    expect(engine?.grantRow?.grants.exposable).toBe(true);
    expect(engine?.grantRow?.grants.agentExecution).toBe(false);
    expect(JSON.stringify(claims)).not.toContain(REASON_CANARY);
    expect(Object.keys(engine?.grantRow ?? {})).toEqual(["package", "engine", "grants"]);
  });

  test("the claims listed are exactly the ones boot reads as loosened by the row, with a claim stated at its restrictive value left out", () => {
    const value = manifest(["acmedb"]);
    const engine = (value.engines as Record<string, Record<string, Record<string, unknown>>>[])[0]!;
    engine.grants!.grants = {
      ...(engine.grants!.grants as Record<string, unknown>),
      writeReach: "open",
      opensLocalFile: true,
    };
    const [claims] = reportClaims(report([pkg({ manifestValue: value })]));
    const listed = claims?.engines[0]?.claims ?? [];
    const verdict = compileManifestValidator(new TextEncoder().encode(MANIFEST_SCHEMA_TEXT)).validate(value);
    if (!verdict.admitted) throw new Error("the fixture manifest is refused");
    const key = { name: "@libredb/provider-acme", version: "1.2.3", digest: DIGEST };
    const register = STUDIO_GRANT_REGISTER.withPackageRows(manifestGrantRows(key, verdict.manifest));
    const loosened = loosenedClaims({ ...key, bundled: false, manifest: verdict.manifest }, "acmedb", register);
    expect(listed.map((claim) => claim.member)).toEqual([...loosened]);
    expect(listed.map((claim) => claim.member)).not.toContain("writeReach");
    expect(listed.map((claim) => claim.member)).not.toContain("opensLocalFile");
    for (const claim of listed) expect(claim.stated).not.toEqual(claim.restrictive);
  });

  test("an ungranted engine whose manifest states no grant answers no row and no claim: every claim stays restrictive", () => {
    const [claims] = reportClaims(report([pkg({ manifestValue: manifest(["acmedb"], false) })]));
    expect(claims?.engines).toEqual([{ engine: "acmedb", claims: [], grantRow: null }]);
  });

  test("only the engines the lock left ungranted are answered, and a package with none, or not locked, is left out", () => {
    const two = manifest(["acmedb", "acmekv"]);
    const answered = reportClaims(
      report([
        pkg({ engines: ["acmedb", "acmekv"], ungrantedEngines: ["acmekv"], manifestValue: two }),
        pkg({ name: "@libredb/provider-granted", ungrantedEngines: [] }),
        pkg({ name: "@libredb/provider-refused", outcome: "refused", ungrantedEngines: null, lockDigest: null }),
      ]),
    );
    expect(answered.map((claims) => [claims.name, claims.engines.map((engine) => engine.engine)])).toEqual([
      ["@libredb/provider-acme", ["acmekv"]],
    ]);
  });

  test("a manifest the SDK's validator refuses is raised: the child admission admitted it, so that is a defect", () => {
    expect(() => reportClaims(report([pkg({ manifestValue: { contract: "0.1" } })]))).toThrow(
      "The manifest of @libredb/provider-acme@1.2.3 in the trial's report is refused by the manifest validator",
    );
  });
});
