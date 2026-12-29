/**
 * The boot check of STORAGE_POSTGRES_URL's TLS keys and the keys Studio sets itself (docs/STORAGE.md, PostgreSQL),
 * which the auth preflight (src/lib/config/auth-preflight.ts) runs with its other storage checks while STORAGE_PROVIDER
 * selects that store. A URL that the storage pool's config (`./pool-config`) refuses, such as one with a TLS setting
 * Studio does not take, one that names no host or one that sets an option of the pool, stops the boot by name, instead
 * of failing at the first storage request. An unset URL is left to that request, which names it.
 */
import { storagePoolConfig } from "./pool-config";

export function verifyStorageUrlAtBoot(): boolean {
  const url = process.env.STORAGE_POSTGRES_URL;
  if (!url) return true;
  try {
    storagePoolConfig(url);
    return true;
  } catch (error) {
    console.error(
      [
        "",
        "============================================================",
        " LibreDB Studio cannot start: STORAGE_POSTGRES_URL cannot be used",
        ` ${(error as Error).message}`,
        "============================================================",
        "",
      ].join("\n"),
    );
    process.exit(1);
    return false;
  }
}
