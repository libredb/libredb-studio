/**
 * The storage class reader of a connection's engine (src/lib/db/stored-field-classes.ts): the classes the server
 * catalog's record of the engine grants its declared fields, or null where the catalog serves no record of the type,
 * which the store reads as "the record's fields cannot be classified". The engine here is planted, its id generated
 * for no shipped engine.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { admittedFor, admittedManifest, packageRow, withDeclaredFields } from "../../../helpers/package-catalog";

const ENGINE = "acmeclasses";

afterEach(() => forgetServerCatalog());

describe("storedFieldClasses", () => {
  test("an engine the server serves answers its granted classes and any other type answers null", () => {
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
    expect(storedFieldClasses(ENGINE)).toEqual([
      { field: "plannedRoute", class: "identity" },
      { field: "tenantToken", class: "secret" },
    ]);
    // A refused package's engine, a type naming no engine and a value that is not text: none is served.
    forgetServerCatalog();
    installServerCatalog(
      composeServerCatalog(
        [],
        [{ name: "acme-classes", version: "1.0.0", engines: [ENGINE], code: "PROVIDER_LOAD_FAILED" }],
        register,
      ),
    );
    expect(storedFieldClasses(ENGINE)).toBeNull();
    expect(storedFieldClasses("acmenothing")).toBeNull();
    expect(storedFieldClasses(7)).toBeNull();
    expect(storedFieldClasses(undefined)).toBeNull();
    // A shipped engine answers the classes its register row grants the fields its declaration declares for itself:
    // NETCONF's host key pin, OPC UA's security mode, server certificate pin, security policy URI and client
    // certificate and private key paths, and Oxia's data servers, and none for every other.
    const declaring: Record<string, readonly { field: string; class: string }[]> = {
      netconf: [{ field: "hostKeyFingerprint", class: "identity" }],
      opcua: [
        { field: "securityMode", class: "identity" },
        { field: "serverCertificateThumbprint", class: "identity" },
        { field: "securityPolicyUri", class: "identity" },
        { field: "clientCertificatePath", class: "identity" },
        { field: "clientPrivateKeyPath", class: "identity" },
      ],
      oxia: [{ field: "dataServers", class: "identity" }],
    };
    for (const type of SHIPPED_DATABASE_TYPES)
      expect<unknown>({ type, classes: storedFieldClasses(type) }).toEqual({ type, classes: declaring[type] ?? [] });
  });
});
