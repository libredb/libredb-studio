/**
 * S3's published default pair at seed load: describe "load: the S3 default pair" moved out of the shared test
 * tests/unit/seed/read-only-credential-refusal.test.ts with its titles, inputs and assertions kept, and the file-local
 * `base`, `refusedAtLoad` and `issuesOf` it reads copied (the base's type is S3's here, as the describe spread it).
 * The rules over every engine stay in that file on the synthetic pair ("load: what the file shows"). S3's switch ports
 * or removes tests/unit/db/s3/ and names each title here in its case table.
 */
import { describe, expect, it } from "bun:test";
import { SeedConnectionSchema } from "@/lib/seed/types";

const base = {
  id: "cluster-read",
  name: "Cluster",
  type: "s3",
  host: "db.internal",
  port: 2379,
  roles: ["*"],
  managed: true,
  readOnly: true,
} as const;

function refusedAtLoad(refusal: string): string {
  return `Seed connection "cluster-read": ${refusal} readOnly: true is refused with this credential, because the mode would promise a boundary the server does not keep. Give this connection a credential of its own, or remove readOnly.`;
}

function issuesOf(connection: Record<string, unknown>): [string, string][] {
  const result = SeedConnectionSchema.safeParse(connection);
  return result.success ? [] : result.error.issues.map((issue) => [issue.path.join("."), issue.message]);
}

describe("load: the S3 default pair", () => {
  const s3 = { ...base, type: "s3", host: "minio.internal", port: 9000 } as const;
  const MINIO_SENTENCE =
    "Credential warning: This is the documented default root credential a MinIO server starts with when MINIO_ROOT_USER and MINIO_ROOT_PASSWORD are not set, so anyone who knows MinIO can sign in with it as the administrator. Set both on the server, or connect with an access key of your own.";

  it("refuses a read-only S3 seed with minioadmin:minioadmin, naming the connection and the field", () => {
    expect(issuesOf({ ...s3, user: "minioadmin", password: "minioadmin" })).toEqual([
      ["password", refusedAtLoad(MINIO_SENTENCE)],
    ]);
  });

  it("loads an S3 seed with the default pair that is not read-only; the dialog's warning is what tells its operator", () => {
    expect(issuesOf({ ...s3, readOnly: undefined, user: "minioadmin", password: "minioadmin" })).toEqual([]);
  });
});
