import { NextResponse } from "next/server";
import type { DatabaseConnection } from "@/lib/types";
import { createErrorResponse } from "@/lib/api/errors";
import { EngineNotInUseError } from "@/lib/db/errors";
import { connectionTextScrub, type ProviderTextScrub, withheldProviderError } from "@/lib/db/operations/provider-text";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { buildConnectionPayload } from "@/hooks/use-connection-payload";
import { auditRoleDenial, guardRoute, adminRequiredResponse } from "@/lib/api/require-session";
import { metadataMonitoringTarget, openMetadataMonitoringTarget } from "@/lib/api/editor-provider";
import { packageAnswers } from "@/lib/api/package-errors";
import { providerMonitoring } from "@/lib/api/provider-monitoring";
import { recordResumesBilledCompute } from "@/lib/db/client-capabilities";

/**
 * The widest fan-out one request may ask for. guardRoute bounds how OFTEN this route is called,
 * not how WIDE a single call is: without this, one admin-authenticated POST opened as many
 * provider connections concurrently as its body named, and the rate limiter counted one request.
 * A fleet dashboard names tens of connections, so 100 is well clear of real use; the bound is
 * stated in the 400 so an operator who hits it can see what happened.
 */
const MAX_FLEET_CONNECTIONS = 100;

/**
 * How a request reads each connection (#3534). `open`, also what a request that names no mode reads as: the metadata
 * session is opened where it is not, and the read counts as use of it, as the dashboard's first load and its Refresh
 * button ask. `open-only`: only a session already open is read, and the read leaves its idle clock alone, as the
 * dashboard's 60 s auto-refresh asks, so a page left open never keeps a session from the idle sweep; a connection with
 * no open session answers `not-checked` with the reason `no-open-session`, since a read that opens nothing cannot
 * report a connection nobody opened.
 */
type FleetMode = "open" | "open-only";

export interface FleetHealthItem {
  connectionId: string;
  connectionName: string;
  type: string;
  environment?: string;
  /**
   * `not-checked` is a connection whose provider declares `resumesBilledCompute`, or whose provider package's record
   * states billed compute that names it (`recordResumesBilledCompute`): a check would resume compute the engine bills
   * for, so the route sends it nothing and `latencyMs` is 0. With `reason` `no-open-session`, it is instead a connection
   * an `open-only` request found no open session for (`FleetMode`), and with `not-in-use` one whose engine is on this
   * server and not in use: the deployment left it out, so that it does not open is no fault of the fleet.
   */
  status: "healthy" | "degraded" | "error" | "not-checked";
  /** Why a `not-checked` row was not checked, where it is not billed compute. */
  reason?: "no-open-session" | "not-in-use";
  latencyMs: number;
  activeConnections?: number;
  databaseSize?: string;
  /**
   * The provider's own byte figure from `getOverview()`, or absent when the provider publishes
   * none (same absence-vs-zero contract as `DatabaseOverview.databaseSizeBytes`). The dashboard
   * sums this directly instead of re-parsing `databaseSize`'s display string, which had no branch
   * for "1 TB" or larger and silently counted such a database as 1 byte.
   */
  databaseSizeBytes?: number;
  error?: string;
}

export async function POST(request: Request) {
  // Shares the "query" bucket with every other database-reaching route, same as
  // db/maintenance: an admin session (or a stolen one) fanning this out repeatedly is the same
  // resource-exhaustion threat as hammering /api/db/query, just through an admin-only door.
  // Authentication now yields 401 (was folded into a blanket 403 before); role is checked
  // separately below so "no session" and "wrong role" stay distinguishable.
  const guard = await guardRoute({ route: "POST /api/admin/fleet-health", bucket: "query", request });
  if ("response" in guard) return guard.response;

  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: "POST /api/admin/fleet-health", session: guard.session, request });
    return adminRequiredResponse();
  }

  try {
    const { connections, mode = "open" } = (await request.json()) as {
      connections: DatabaseConnection[];
      mode?: unknown;
    };

    if (!connections || !Array.isArray(connections)) {
      return NextResponse.json({ error: "connections array is required" }, { status: 400 });
    }

    if (mode !== "open" && mode !== "open-only") {
      return NextResponse.json({ error: 'mode must be "open" or "open-only"' }, { status: 400 });
    }
    const fleetMode: FleetMode = mode;

    if (connections.length > MAX_FLEET_CONNECTIONS) {
      return NextResponse.json(
        { error: `Too many connections: at most ${MAX_FLEET_CONNECTIONS} may be health-checked per request` },
        { status: 400 },
      );
    }

    const results: FleetHealthItem[] = await Promise.all(
      connections.map(async (conn): Promise<FleetHealthItem> => {
        const start = Date.now();
        // Core's scrub of this item's resolved connection, held out here for the `catch` below: before the connection
        // resolves no provider ran.
        let scrub: ProviderTextScrub | undefined;
        try {
          /*
           * Every item goes through `resolveServedConnection`, the caller's own connections included: a
           * managed seed by its id, which injects the operator's credentials on the server, and
           * anything else as the inline record it is, which the resolve refuses while
           * ALLOW_CUSTOM_CONNECTIONS is off and resolves from the seed file when its id claims the
           * `seed:` namespace. This line used to hand an inline record straight to the factory, the
           * one path in the product that opened a caller's connection without passing that gate. A
           * refused item is reported as that item's error, beside the health of the rest. The resolve
           * answers the record of the connection's engine too, so any engine the server serves is
           * health-checked, a provider package's through its package.
           */
          const { connection: resolved, engine } = await resolveServedConnection(
            buildConnectionPayload(conn),
            guard.session,
          );
          scrub = connectionTextScrub(resolved, undefined, "any");
          const answers = packageAnswers(engine, scrub, "api/admin/fleet-health");
          /*
           * A connection that resumes billed compute (a suspended cloud warehouse wakes on any
           * statement) is answered without a session or a statement, since a check on every dashboard
           * refresh would keep it awake and billed. Its record's billed compute is read
           * (`recordResumesBilledCompute`), from the connection's own fields and host, before its
           * metadata session is opened, each time, because an edit of the connection can change it.
           */
          if (recordResumesBilledCompute(engine, resolved)) {
            return {
              connectionId: conn.id,
              connectionName: conn.name,
              type: conn.type,
              environment: conn.environment,
              status: "not-checked",
              latencyMs: 0,
            };
          }
          // Health and the overview are read on the record's metadata session,
          // so a row never waits for a connection the
          // editor's statements hold; each read goes through the monitoring facade and the host core
          // under its own deadline, the statement timeout plus 10 s, and the request's signal. A package's failure, of
          // its open or of a read, is answered and logged once through the item's `PackageAnswers`.
          const target =
            fleetMode === "open-only"
              ? await openMetadataMonitoringTarget(guard.session, resolved, engine)
              : await metadataMonitoringTarget(guard.session, resolved, engine, undefined).catch((error: unknown) => {
                  throw answers.answer("open", error);
                });
          if (target === null) {
            return {
              connectionId: conn.id,
              connectionName: conn.name,
              type: conn.type,
              environment: conn.environment,
              status: "not-checked",
              reason: "no-open-session",
              latencyMs: 0,
            };
          }
          const monitoring = providerMonitoring(target, answers, request.signal);
          const health = await monitoring.readHealth();
          const latencyMs = Date.now() - start;

          // Best-effort and outside the latency measurement above: the overview read is a second
          // round-trip this route did not previously make, and a provider that cannot answer it
          // (or has none of this data) must not turn a working connection into an error result.
          // It is read only where the session's engine offers the overview panel (FND-4): elsewhere
          // the overview is not a reading of the engine, so it is never asked for and no byte figure
          // is carried. An overview read stopped at its deadline or by the request is dropped the same way.
          const databaseSizeBytes = await monitoring
            .readOverview()
            .then((overview) => overview?.databaseSizeBytes)
            .catch(() => undefined);

          return {
            connectionId: conn.id,
            connectionName: conn.name,
            type: conn.type,
            environment: conn.environment,
            status: latencyMs > 5000 ? "degraded" : "healthy",
            latencyMs,
            activeConnections: health.activeConnections,
            databaseSize: health.databaseSize,
            databaseSizeBytes,
          };
        } catch (err) {
          if (err instanceof EngineNotInUseError) {
            return {
              connectionId: conn.id,
              connectionName: conn.name,
              type: conn.type,
              environment: conn.environment,
              status: "not-checked",
              reason: "not-in-use",
              latencyMs: 0,
            };
          }
          return {
            connectionId: conn.id,
            connectionName: conn.name,
            type: conn.type,
            environment: conn.environment,
            status: "error",
            latencyMs: Date.now() - start,
            // A failure whose text holds a credential of the item's connection answers Studio's sentence naming its
            // class.
            error:
              err instanceof Error
                ? scrub === undefined
                  ? err.message
                  : (withheldProviderError(scrub, err)?.message ?? err.message)
                : "Connection failed",
          };
        }
      }),
    );

    return NextResponse.json({ results });
  } catch (error) {
    return createErrorResponse(error, { route: "POST /api/admin/fleet-health" });
  }
}
