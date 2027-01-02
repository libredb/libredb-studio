/**
 * The bodies the provider install screen's routes answer (src/lib/provider-install/screen.ts), as the admin screen reads
 * them. Types alone, so the browser bundle holds no server module.
 */
import type { CatalogWithdrawal } from "@/lib/provider-install/catalog";
import type { PackageClaims } from "@/lib/provider-install/grant-claims";
import type { ProviderInstallFailure } from "@/lib/provider-install/install-outcome";
import type { RemovalWarning } from "@/lib/provider-install/removal-warning";
import type {
  CatalogPin,
  CatalogRowReason,
  InstallReport,
  InstallReportPackage,
  RunRefusal,
} from "@/lib/provider-install/report";
import type { RestartCost } from "@/lib/provider-install/restart-cost";
import type { ProviderSetAction, ProviderSetVersionSummary, StoredReplica } from "@/lib/storage/types";
import type { ScreenFailure } from "./screen-answer";

/** A read the screen shows: loading, failed with what failed, or its answer. */
export type Loadable<T> =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly failure: ScreenFailure }
  | { readonly kind: "ready"; readonly answer: T };

/** One row of GET /api/admin/providers/catalog. */
export interface CatalogAnswerRow {
  readonly name: string;
  readonly version: string;
  readonly engines: readonly string[];
  readonly unpackedSize: number;
  readonly native: boolean;
  readonly stateDirectory: boolean;
  readonly withdrawn: CatalogWithdrawal | null;
  readonly installable: boolean;
  readonly reasons: readonly CatalogRowReason[];
  readonly inSet: "same" | "other-version" | null;
}

/** GET /api/admin/providers/catalog. */
export interface CatalogAnswer {
  readonly catalog: CatalogPin;
  readonly readAt: string;
  readonly rows: readonly CatalogAnswerRow[];
  /** Each desired set package the catalog has no row of: its version gone from the catalog, or its name. */
  readonly unlisted: readonly UnlistedPackage[];
}

/** A desired set package the catalog does not list, which can still be removed. */
export interface UnlistedPackage {
  readonly name: string;
  readonly version: string;
  readonly missing: "version" | "name";
}

/** One replica of GET /api/admin/providers/rollout. */
export type RolloutReplica = Omit<StoredReplica, "detail"> & {
  readonly failure: ProviderInstallFailure | null;
  readonly recent: boolean;
};

/** GET /api/admin/providers/rollout. */
export interface RolloutAnswer {
  readonly desired: ProviderSetVersionSummary | null;
  readonly replicas: readonly RolloutReplica[];
  readonly restartRequired: boolean;
  readonly versions: readonly ProviderSetVersionSummary[];
  /** The versions whose row this version of Studio does not understand. */
  readonly unreadableVersions: readonly number[];
}

/** The body of POST /api/admin/providers/plans. */
export type PlanRequestBody =
  | { readonly action: "install"; readonly name: string; readonly version: string; readonly confirmDowngrade?: true }
  | { readonly action: "remove"; readonly name: string }
  | { readonly action: "revert"; readonly toVersion: number; readonly confirmDowngrade?: true };

/** One package of the trial's report as the plans route answers it. */
export type PlanReportPackage = Omit<InstallReportPackage, "manifest">;

/** The trial's report as the plans route answers it. */
export type PlanReport = Pick<InstallReport, "mode" | "outcome" | "setDigest" | "catalog" | "timing"> & {
  readonly packages: readonly PlanReportPackage[];
  readonly refusals: readonly RunRefusal[];
};

/** A 201 of POST /api/admin/providers/plans. */
export interface PlanAnswer {
  readonly plan: {
    readonly id: string;
    readonly baseVersion: number;
    /** A choice of engines is saved without a plan. */
    readonly action: Exclude<ProviderSetAction, "choose" | "begin">;
    readonly subject: string;
    readonly digest: string;
    readonly author: string;
    readonly expiresAt: string;
  };
  readonly report: PlanReport;
  readonly claims: readonly PackageClaims[];
  readonly restartCost: RestartCost;
  /** Null for any action but a removal, and for the removal of a package Studio ships, whose engines stay. */
  readonly removal: (RemovalWarning & { readonly enginesKnown: boolean }) | null;
}

/** A 200 of the apply route and of DELETE /api/admin/providers/packages/[name]. */
export type AppliedAnswer = ProviderSetVersionSummary;
