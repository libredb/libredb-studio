/**
 * Which files each gRPC seam guard holds, in one place.
 *
 * The seam guard's G14 (tests/unit/db/grpc/seam-guard.test.ts) is Studio's repository-wide default: no file of Studio's
 * that no row here holds, read through `heldByARow`, imports @grpc/grpc-js, @grpc/proto-loader, a provider's
 * descriptor or its generator. A row's files are the guard's own to read, so the files a guard holds and the files G14
 * reads are two halves of one list by construction.
 *
 * The SDK's gRPC entry and the gRPC provider packages are the plugins repository's, whose own seam guard holds them;
 * Studio keeps one row, the seam guard's own tests and helpers.
 */

/** One gRPC seam guard's share of the repository. */
export interface GrpcSeamHolding {
  /** Files this row's own guard holds, which the seam guard's repository-wide default (G14) skips. */
  readonly held: readonly RegExp[];
}

export const GRPC_SEAM_HOLDINGS: Readonly<Record<string, GrpcSeamHolding>> = {
  guards: {
    held: [/^tests\/unit\/db\/grpc\//, /^tests\/helpers\/grpc-/],
  },
};

/** Whether a repository path is held by a row's own guard: any row's `held` pattern matches it. */
export function heldByARow(path: string): boolean {
  return Object.values(GRPC_SEAM_HOLDINGS).some((holding) => holding.held.some((pattern) => pattern.test(path)));
}
