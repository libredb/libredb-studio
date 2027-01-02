/**
 * What the server's engine catalog keeps of a package none of whose engines is in use: what its engines are known by,
 * never the package's manifest, which is most of what not loading the package saves. A function in a served engine's
 * record keeps every variable of the function it was made in, so a manifest can stay with no member holding it: this
 * asks the collector, in a file of its own, and a record whose confirmation reader is its package's is among those
 * composed, since it holds a function.
 *
 * It runs the source as it is written, so it holds the facts the catalog keeps. What the minified server build makes of
 * it is not seen here: there one function can be written into another and share its variables, which `claimsOfUnloaded`
 * (src/lib/db/server-catalog-compose.ts) is written against, and which was measured on a built server.
 */
import { expect, test } from "bun:test";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { installServerCatalog, notInUseEngines, servedEngines } from "@/lib/db/server-catalog";
import { composeServerCatalog, type GrantedPackage } from "@/lib/db/server-catalog-compose";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { admittedFor, admittedManifest, declaredLanguageSha256, packageRow } from "../../../helpers/package-catalog";
import {
  namingConfirmationReader,
  namingDrop,
  PLANTED_CONFIRMATION_FUNCTION,
  PLANTED_CONFIRMATION_LANGUAGE,
} from "../../../helpers/planted-confirmation-readers";

const LEFT_OUT = 24;

/** Installs a catalog of one served engine and `LEFT_OUT` packages not loaded, and answers their manifests, weakly. */
function install(): WeakRef<ProviderManifest>[] {
  const manifest = admittedManifest("acmeserved", (engine) => namingConfirmationReader(engine));
  const pkg = admittedFor("acme-served", manifest, {
    functions: { acmeserved: { [PLANTED_CONFIRMATION_FUNCTION]: namingDrop } },
  });
  // The row reviews the language data that names the reader, so the record holds the package's reader.
  const register = STUDIO_GRANT_REGISTER.withPackageRows([
    packageRow(pkg, "acmeserved", {
      statementLanguage: PLANTED_CONFIRMATION_LANGUAGE,
      languageSha256: declaredLanguageSha256(manifest),
    }),
  ]);
  const unloaded = Array.from({ length: LEFT_OUT }, (_, index): GrantedPackage => {
    const {
      name,
      version,
      digest,
      bundled,
      manifest: left,
    } = admittedFor(`acme-left-${index}`, admittedManifest(`acmeleft${index}`));
    return { name, version, digest, bundled, manifest: left };
  });
  installServerCatalog(composeServerCatalog([pkg], [], register, unloaded));
  return unloaded.map((left) => new WeakRef(left.manifest));
}

test("the manifests of the packages that were not loaded are collected once the catalog is composed", async () => {
  const manifests = install();
  await Bun.sleep(0);
  Bun.gc(true);
  await Bun.sleep(0);
  Bun.gc(true);

  expect(servedEngines().get("acmeserved")?.grants.reviewedLanguage).toBe(true);
  expect(notInUseEngines().size).toBe(LEFT_OUT);
  // The collector reads the stack as it finds it, so one or two may be seen from there.
  expect(manifests.filter((manifest) => manifest.deref() !== undefined).length).toBeLessThan(LEFT_OUT / 4);
});
