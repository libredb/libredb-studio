/**
 * The boot check of STORAGE_POSTGRES_URL's TLS keys (docs/STORAGE.md, PostgreSQL), which the auth preflight
 * (src/lib/config/auth-preflight.ts) runs with its other storage checks while STORAGE_PROVIDER selects that store. A URL
 * that `@/lib/pg-ssl` refuses, such as one with a TLS setting Studio does not take or one that names no host, stops the
 * boot by name, instead of failing at the first storage request. An unset URL is left to that request, which names it.
 */
import { pgConnection } from "@/lib/pg-ssl";

export function verifyStorageUrlAtBoot(): boolean {
  const url = process.env.STORAGE_POSTGRES_URL;
  if (!url) return true;
  try {
    pgConnection("STORAGE_POSTGRES_URL", url);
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
