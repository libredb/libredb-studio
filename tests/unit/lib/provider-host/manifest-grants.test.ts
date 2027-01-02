/**
 * The grants of several bundled packages handed to the grant register at once (`withEveryManifestGrant`,
 * src/lib/provider-host/manifest-grants.ts): the register reads every row it holds again at each call, so boot hands it
 * the rows of all of them in one, and they are the rows, in the order, one call for each package adds.
 */
import { describe, expect, test } from "bun:test";
import type { GrantRegister, RegisterGrants } from "@/lib/grant-register";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { withEveryManifestGrant, withManifestGrants } from "@/lib/provider-host/manifest-grants";
import { admittedFor, admittedManifest, manifestGrants, packageRow } from "../../../helpers/package-catalog";

/** A package of one engine whose manifest grants it `grants`, or states none where it is null. */
function granting(id: string, grants: Partial<RegisterGrants> | null) {
  return admittedFor(
    `acme-${id}`,
    admittedManifest(id, (engine) => {
      if (grants === null) return;
      const row = packageRow({ name: id, version: "1.0.0", digest: "" }, id, grants);
      (engine as Record<string, unknown>).grants = { grants: manifestGrants(row.grants) };
    }),
  );
}

const one = granting("acmeone", { statementRead: true });
const none = granting("acmenone", null);
const two = granting("acmetwo", {});

const oneByOne = (packages: readonly (typeof one)[]) =>
  packages.reduce((register, pkg) => withManifestGrants(register, pkg, pkg.manifest), STUDIO_GRANT_REGISTER);

describe("the grants of several bundled packages", () => {
  test("are the rows one call for each package adds, in the order handed, added in one call", () => {
    let calls = 0;
    /** `register`, each call for more rows counted, on it and on every register it answers. */
    const counted = (register: GrantRegister): GrantRegister => ({
      ...register,
      withPackageRows(rows) {
        calls += 1;
        return counted(register.withPackageRows(rows));
      },
    });
    const packages = [two, none, one];
    const granted = withEveryManifestGrant(counted(STUDIO_GRANT_REGISTER), packages);
    expect(calls).toBe(1);
    expect(granted.packageRows()).toEqual(oneByOne(packages).packageRows());
    expect(
      granted
        .packageRows()
        .slice(-2)
        .map(({ engine }) => engine),
    ).toEqual(["acmetwo", "acmeone"]);
  });

  test("name the one package whose grant the register refuses, as its own call does", () => {
    const refused = granting("acmerefused", { decidesAlone: true });
    const message = (read: () => unknown): string => {
      try {
        read();
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error("no grant was refused");
    };
    const told = message(() => withEveryManifestGrant(STUDIO_GRANT_REGISTER, [one, refused, two]));
    expect(told).toStartWith("The bundled provider package acme-acmerefused 1.0.0 states a grant the grant register");
    expect(told).toContain("package-language-unreviewed");
    expect(told).toBe(message(() => oneByOne([one, refused, two])));
  });
});
