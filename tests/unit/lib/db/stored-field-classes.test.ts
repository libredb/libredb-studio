/**
 * The storage class reader of a connection's engine (src/lib/db/stored-field-classes.ts): the classes the server
 * catalog's record of the engine grants its declared fields, those of a package that is on the server and was not loaded
 * where no record is served, or null where the catalog knows neither, which the store reads as "the record's fields cannot be classified". The engine here is planted, its id generated
 * for no shipped engine.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { admittedFor, admittedManifest, packageRow, withDeclaredFields } from "../../../helpers/package-catalog";

const ENGINE = "acmeclasses";

afterEach(() => forgetServerCatalog());

describe("storedFieldClasses", () => {
  test("an engine the server serves, and one whose package was not loaded, answer their granted classes and which of the two it is, and any other type answers null", () => {
    const pkg = admittedFor(
      "acme-classes",
      admittedManifest(
        ENGINE,
        withDeclaredFields([
          { name: "plannedRoute", class: "identity", cacheKey: false },
          { name: "tenantToken", class: "secret", cacheKey: true },
        ]),
      ),
    );
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, ENGINE, { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] }),
    ]);

    // Before admission, the package engine is no engine the server serves.
    expect(storedFieldClasses(ENGINE)).toBeNull();
    installServerCatalog(composeServerCatalog([pkg], [], register));
    expect(storedFieldClasses(ENGINE)).toEqual({
      classes: [
        { field: "plannedRoute", class: "identity" },
        { field: "tenantToken", class: "secret" },
      ],
      served: true,
    });
    // A package on the server that was not loaded: the classes its manifest and grants give, read without a record.
    const refused = [{ name: "acme-classes", version: "1.0.0", engines: [ENGINE], code: "PROVIDER_LOAD_FAILED" }];
    forgetServerCatalog();
    installServerCatalog(composeServerCatalog([], refused, register, [pkg]));
    expect(storedFieldClasses(ENGINE)).toEqual({
      classes: [
        { field: "plannedRoute", class: "identity" },
        { field: "tenantToken", class: "secret" },
      ],
      served: false,
    });
    // A served engine is answered by its own record, whatever a package that was not loaded says of it.
    forgetServerCatalog();
    installServerCatalog(composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER, [{ ...pkg, name: "acme-copy" }]));
    expect(storedFieldClasses(ENGINE)?.classes.map((granted) => granted.class)).toEqual(["secret", "secret"]);
    expect(storedFieldClasses(ENGINE)?.served).toBe(true);
    // A refused package nothing was read of, a type naming no engine and a value that is not text: none is known.
    forgetServerCatalog();
    installServerCatalog(composeServerCatalog([], refused, register));
    expect(storedFieldClasses(ENGINE)).toBeNull();
    expect(storedFieldClasses("acmenothing")).toBeNull();
    expect(storedFieldClasses(7)).toBeNull();
    expect(storedFieldClasses(undefined)).toBeNull();
  });
});
