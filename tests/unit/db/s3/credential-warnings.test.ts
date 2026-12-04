/**
 * S3's credential warning rows: describe "the s3 rows" moved out of the shared test
 * tests/unit/lib/db/credential-warnings.test.ts with its docblock, titles, inputs and assertions kept (the rotated
 * secret is generated at run time; the MinIO and RustFS pairs are the vendors' published defaults the record declares).
 * The rules over every row stay in that file on the synthetic pair and no-secret entries ("credentialWarningFor: a
 * declared pair", "readOnlySeedRefusal"). S3's switch ports or removes tests/unit/db/s3/ and names each title here in its
 * case table.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CREDENTIAL_WARNINGS,
  type CredentialWarning,
  credentialWarningFor,
  readOnlySeedRefusal,
} from "@/lib/db/credential-warnings";
import type { DatabaseType } from "@/lib/types";

/** Engine `type`'s row of the shared record, or none: the warnings its catalog entry holds for a bundled engine. */
const warningsOf = (type: DatabaseType): readonly CredentialWarning[] => CREDENTIAL_WARNINGS[type] ?? [];

/**
 * The S3 rows: MinIO and RustFS start with a documented default credential, so each pair warns
 * in the dialog and refuses a read-only seed. No no-secret row: an unsigned connection is anonymous to the server.
 */
describe("the s3 rows", () => {
  const MINIO_SENTENCE =
    "Credential warning: This is the documented default root credential a MinIO server starts with when MINIO_ROOT_USER and MINIO_ROOT_PASSWORD are not set, so anyone who knows MinIO can sign in with it as the administrator. Set both on the server, or connect with an access key of your own.";
  const RUSTFS_SENTENCE =
    "Credential warning: This is the documented default credential a RustFS server starts with when RUSTFS_ACCESS_KEY and RUSTFS_SECRET_KEY are not set, so anyone who knows RustFS can sign in with it. Set both on the server, or connect with an access key of your own.";

  test("the MinIO and RustFS default pairs warn with their framed sentences", () => {
    expect(credentialWarningFor(warningsOf("s3"), { user: "minioadmin", password: "minioadmin" })).toBe(MINIO_SENTENCE);
    expect(credentialWarningFor(warningsOf("s3"), { user: "rustfsadmin", password: "rustfsadmin" })).toBe(
      RUSTFS_SENTENCE,
    );
  });

  test("a default access key with another secret does not warn", () => {
    expect(credentialWarningFor(warningsOf("s3"), { user: "minioadmin", password: randomUUID() })).toBeUndefined();
    expect(credentialWarningFor(warningsOf("s3"), { user: "rustfsadmin", password: "minioadmin" })).toBeUndefined();
  });

  test("a read-only seed with a default pair is refused, and an unsigned one is not", () => {
    expect(readOnlySeedRefusal("s3", { user: "minioadmin", password: "minioadmin" })).toBe(MINIO_SENTENCE);
    expect(readOnlySeedRefusal("s3", { user: "rustfsadmin", password: "rustfsadmin" })).toBe(RUSTFS_SENTENCE);
    expect(readOnlySeedRefusal("s3", {})).toBeUndefined();
    expect(readOnlySeedRefusal("s3", { user: "", password: "" })).toBeUndefined();
  });
});
