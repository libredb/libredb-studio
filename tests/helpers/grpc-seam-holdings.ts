/**
 * Which files each gRPC seam guard holds, in one place.
 *
 * The transport guard's G14 (tests/unit/db/grpc/seam-guard.test.ts) is the repository-wide default: no file that no
 * row here holds, read through `heldByARow`, imports @grpc/grpc-js, @grpc/proto-loader, a provider's descriptor or
 * its generator. Every gRPC seam guard reads its own row's `held` from here, so the files a guard holds and the files
 * G14 reads are two halves of one list by construction. A new gRPC provider adds its row here and edits no other
 * provider's guard.
 *
 * The transport row holds the transport's code, packages/provider-sdk/src/grpc/ (the SDK's gRPC entry), its binding
 * for the legacy gRPC engines, src/lib/db/grpc/, and the tests and helpers of both.
 */

/** One gRPC seam guard's share of the repository. */
export interface GrpcSeamHolding {
  /** Files this row's own guard holds, which the transport guard's repository-wide default (G14) skips. */
  readonly held: readonly RegExp[];
  /** The source files of this row that import the binding src/lib/db/grpc/, held exactly by tests/unit/db/grpc/seam-guard.test.ts (G5). */
  readonly transportImporters: readonly string[];
  /** The provider directory the "no third copy" TLS check reads (G10); absent for the transport row. */
  readonly providerDirectory?: string;
}

export const GRPC_SEAM_HOLDINGS: Readonly<Record<string, GrpcSeamHolding>> = {
  transport: {
    held: [
      /^packages\/provider-sdk\/src\/grpc\//,
      /^packages\/provider-sdk\/tests\/grpc\//,
      /^packages\/provider-sdk\/tests\/helpers\/grpc-/,
      /^src\/lib\/db\/grpc\//,
      /^tests\/unit\/db\/grpc\//,
      /^tests\/helpers\/grpc-/,
    ],
    transportImporters: [],
  },
  etcd: {
    held: [/^packages\/provider-etcd\//],
    transportImporters: [],
    providerDirectory: "packages/provider-etcd/src",
  },
  milvus: {
    held: [/^packages\/provider-milvus\//],
    transportImporters: [],
    providerDirectory: "packages/provider-milvus/src",
  },
  oxia: {
    held: [/^packages\/provider-oxia\//],
    transportImporters: [],
    providerDirectory: "packages/provider-oxia/src",
  },
  spark: {
    held: [
      /^src\/lib\/db\/providers\/sql\/spark\//,
      /^scripts\/generate-spark-descriptor\.mjs$/,
      /^tests\/unit\/db\/spark\//,
      /^tests\/helpers\/spark-/,
      /^tests\/live\/spark-/,
    ],
    transportImporters: [
      "src/lib/db/providers/sql/spark/connection-options.ts",
      "src/lib/db/providers/sql/spark/grpc-client.ts",
    ],
    providerDirectory: "src/lib/db/providers/sql/spark",
  },
};

/** Whether a repository path is held by a row's own guard: any row's `held` pattern matches it. */
export function heldByARow(path: string): boolean {
  return Object.values(GRPC_SEAM_HOLDINGS).some((holding) => holding.held.some((pattern) => pattern.test(path)));
}
