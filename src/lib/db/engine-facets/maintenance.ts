/**
 * The maintenance half of the engine facets contract (FND-4): the check `POST /api/db/maintenance` and
 * `POST /api/db/maintenance/preview` make before they open a session, against the `maintenance` list of the engine's
 * record (`EngineRecord` in src/lib/db/server-catalog.ts), and the one they make after the open, against what the
 * session's server accepts.
 *
 * Both refuse with `FacetNotOfferedError`, answered `400 FACET_NOT_OFFERED`, in a sentence that names the operation,
 * quoted by `quoteTypeId` so a caller's value stays on one line, and the engine, by its record's display name; the
 * error names the record's legacy provider type, none for a provider package's engine. Both are raised before any call,
 * so each error is marked not-sent (`markNotSent`) for every engine.
 *
 * It also holds Studio's one reading of a session's maintenance in Studio's form, `studioMaintenance`, which the
 * accepted maintenance of an opened package session (src/lib/api/session-target.ts) and the maintenance controls a
 * package engine's record offers before any open (`recordCapabilities` in src/lib/db/client-capabilities.ts) both
 * read, so the controls offered before an open and the operations accepted after it are one form.
 */
import type { EngineMaintenance } from "@libredb/provider-sdk/calls";
import type { Calls, MaintenanceSpec } from "@libredb/provider-sdk/manifest";
import { FacetNotOfferedError, markNotSent } from "@/lib/db/errors";
import { type EngineRecord, legacyProviderType } from "@/lib/db/server-catalog";
import { quoteTypeId } from "@/lib/db/type-id";
import type { MaintenanceOperation, MaintenanceOperationSpec, ProviderCapabilities } from "@/lib/db/types";

/** A session's maintenance in Studio's form, the form Studio's maintenance checks and its clients read. */
export type StudioMaintenance = Pick<
  ProviderCapabilities,
  "supportsMaintenance" | "maintenanceOperations" | "maintenanceOperationSpecs"
>;

/**
 * `spec`, one spec of a session's maintenance in the SDK's form, in Studio's form: the card fields `title`,
 * `description`, `confirmation` and `kinds` present only where the spec states them, and `preview` only where it is
 * true, the inverse of the bridge's `declaredSpec` (src/lib/provider-host/legacy-bridge.ts).
 */
function studioSpec(spec: MaintenanceSpec): MaintenanceOperationSpec {
  return {
    label: spec.label,
    perEntity: spec.perEntity,
    global: spec.global,
    ...(spec.title === null ? {} : { title: spec.title }),
    ...(spec.description === null ? {} : { description: spec.description }),
    ...(spec.confirmation === null ? {} : { confirmation: spec.confirmation }),
    ...(spec.preview ? { preview: true as const } : {}),
    ...(spec.kinds === null ? {} : { kinds: [...spec.kinds] }),
  };
}

/**
 * The maintenance `session` offers, in Studio's form: where its calls offer `maintenance.run`, its maintenance's
 * operations in their order, `supportsMaintenance` true exactly where it lists any, and one spec in Studio's form per
 * spec it states (`studioSpec`); where they do not, none, since no control may be offered for a run its session cannot
 * make. `session` is a package session's declared calls and maintenance, or an opened one's narrowed maintenance.
 */
export function studioMaintenance(session: {
  readonly calls: Calls;
  readonly maintenance: EngineMaintenance;
}): StudioMaintenance {
  if (session.calls.maintenance.run !== "offered") {
    return Object.freeze({ supportsMaintenance: false, maintenanceOperations: [], maintenanceOperationSpecs: {} });
  }
  const { maintenance, maintenanceSpecs } = session.maintenance;
  const specs: Partial<Record<MaintenanceOperation, MaintenanceOperationSpec>> = {};
  for (const spec of maintenanceSpecs) specs[spec.operation] = studioSpec(spec);
  return Object.freeze({
    supportsMaintenance: maintenance.length > 0,
    maintenanceOperations: [...maintenance],
    maintenanceOperationSpecs: specs,
  });
}

/** The refusal of an operation the engine's record does not list, before any connection. */
export function maintenanceNotOfferedSentence(engine: string, operation: string, offered: readonly string[]): string {
  const offers = offered.length === 0 ? "none" : offered.join(", ");
  return `${operation} is not a maintenance operation LibreDB Studio offers on ${engine}, which offers ${offers}; no connection was opened and nothing was run.`;
}

/** The refusal of an operation the connected server does not accept, after connect. */
export function maintenanceNotAcceptedSentence(engine: string, operation: string, accepted: readonly string[]): string {
  const accepts = accepted.length === 0 ? "none" : accepted.join(", ");
  return `${operation} is not a maintenance operation the ${engine} server this connection reaches accepts, which accepts ${accepts}; nothing was run.`;
}

/**
 * Refuses an operation `engine` does not offer, read from its record's maintenance list before any session opens.
 * Membership is `Array.prototype.includes` on the list, so a prototype key is simply not offered.
 *
 * @throws {FacetNotOfferedError} Not-sent, when the record does not list `operation`.
 */
export function assertMaintenanceOffered(
  engine: EngineRecord,
  operation: string,
): asserts operation is MaintenanceOperation {
  const offered: readonly string[] = engine.maintenance;
  if (offered.includes(operation)) return;
  const error = new FacetNotOfferedError(
    maintenanceNotOfferedSentence(engine.displayName, quoteTypeId(operation), offered),
    legacyProviderType(engine),
    "maintenance",
    operation,
  );
  markNotSent(error);
  throw error;
}

/**
 * Refuses an operation the session's server does not accept: what the open session accepts, a legacy provider's
 * declaration after connect, which PostgreSQL narrows to what the server has (`narrowMaintenance`), or a
 * provider package's narrowed maintenance (MySQL's narrows to what the server has in its open's refinement). A session that reports `supportsMaintenance` false accepts none.
 *
 * @throws {FacetNotOfferedError} Not-sent, when the session does not accept `operation`.
 */
export function assertMaintenanceAccepted(
  engine: EngineRecord,
  operation: MaintenanceOperation,
  accepted: Pick<ProviderCapabilities, "supportsMaintenance" | "maintenanceOperations">,
): void {
  const operations = accepted.supportsMaintenance === true ? accepted.maintenanceOperations : [];
  if (operations.includes(operation)) return;
  const error = new FacetNotOfferedError(
    maintenanceNotAcceptedSentence(engine.displayName, quoteTypeId(operation), operations),
    legacyProviderType(engine),
    "maintenance",
    operation,
  );
  markNotSent(error);
  throw error;
}
