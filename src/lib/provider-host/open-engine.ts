/**
 * The one open function (issue #2537): every engine the server serves opens here through its record (`EngineRecord`
 * in src/lib/db/server-catalog.ts), a provider package's. `openEngine` runs the one ordered open check
 * (`assertOpenable` in src/lib/db/open-check.ts) on the connection and the execution context it opens with, then the
 * record's package's own `open` (`openContractSession` in ./core/contract-session.ts) with the context core builds
 * (`packageOpenContext` in ./open-context).
 *
 * What it answers is `OpenedPackageSession`: the package's connected session, with the package's declared environment
 * and the socket egress service its open was handed, which every later call is given. The open reads `within`, its
 * deadline and the signal that stops it, and its statement timeout, and refuses an open without either as a host
 * defect, before the package's `open` is called. The statement timeout a caller states
 * (`EngineOpen.statementTimeoutMs`: a one-shot run's own, `ONE_SHOT_STATEMENT_TIMEOUT_MS` in
 * src/lib/api/one-shot-session.ts, and the connection's on every other open) is handed to the package's open as its
 * context's `statementTimeoutMs`, by which the package bounds its connect's waits; Studio ends nothing at it. One that
 * is no whole number of milliseconds in the SDK's range (`isStatementTimeout`) is a host defect raised before the open
 * is called.
 *
 * Nothing here wraps an error: the provider factory (src/lib/db/factory.ts) runs it inside `buildPhase` for the
 * one-shot open (`openEngineOnce`), and inside `connectPhase` for the cached opens
 * (`getOrCreateEditorSession` and its siblings), which mark its errors not-sent.
 */
import {
  type EnvReader,
  isStatementTimeout,
  type OpenCautionsCheck,
  type SocketEgress,
} from "@libredb/provider-sdk/calls";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { assertOpenable, type OpenPurpose } from "@/lib/db/open-check";
import { type EngineConnection, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import type { ProviderExecutionContext } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { HostDefectError } from "./access";
import { type ContractSession, openContractSession } from "./core/contract-session";
import { type PackageOpenRequest, packageEnvironment, packageOpenContext } from "./open-context";

/** What `openEngine` opens an engine with. */
export interface EngineOpen {
  readonly connection: EngineConnection;
  /** The caller's execution context, which the open check reads and the package's open is handed. */
  readonly execution: ProviderExecutionContext;
  /** `"connect"` for every open Studio makes, the open check's purpose. */
  readonly purpose: OpenPurpose;
  /**
   * The statement timeout the open's caller runs under, in whole milliseconds, handed to the package's open as its
   * context's `statementTimeoutMs`, which every open of a package states: a one-shot run's own
   * (`ONE_SHOT_STATEMENT_TIMEOUT_MS` in src/lib/api/one-shot-session.ts), and the connection's query timeout or
   * Studio's default on every other (`connectionStatementTimeout` in src/lib/db/statement-timeout.ts).
   * No deadline: the open still ends at `within`'s.
   */
  readonly statementTimeoutMs?: number;
  /** The open's deadline and the signal that stops it, which a provider package's open needs both of. */
  readonly within?: { readonly deadline: number; readonly signal: AbortSignal };
  /**
   * The pool core chose for a provider package's session, when it chose one (`PackageOpenRequest.pool` in
   * ./open-context): the metadata session's.
   */
  readonly pool?: PackageOpenRequest["pool"];
  /**
   * Set only on the open of a server-level connection's server session (`PackageOpenRequest.serverLevel` in
   * ./open-context), which the package is handed as its open context's `serverLevel`.
   */
  readonly serverLevel?: true;
}

/**
 * An opened session of a package's engine, the package's declared environment and the socket egress service its calls
 * are given, and the engine user and the cautions its open answered.
 */
export interface OpenedPackageSession {
  readonly session: ContractSession;
  readonly env: EnvReader;
  /** The socket egress service the session's open was handed, the very object, which every later call is given. */
  readonly socketEgress: SocketEgress;
  /**
   * The engine principal the package's open answered, a user name, never any part of a secret, read once at open;
   * absent where the open answered none. The maintenance audit names it.
   */
  readonly engineUser?: string;
  /**
   * The cautions the package's open answered, checked against the engine's declared ones at open:
   * named, or the refusals; absent where the open answered none. Only Test Connection reads
   * them.
   */
  readonly cautions?: OpenCautionsCheck;
}

/**
 * Opens a session of `engine`'s package for `connection` through the package's `open`, with the context core builds
 * the pool core chose for it, if any, and the server level of a server session; see `packageOpenContext`. A stop answers the signal's reason. An open the
 * host refused is a `HostDefectError` carrying the refusals, the class the accessor builds for a refusal no row of it reads (./access.ts): a refinement the open
 * answered is refused by rules whose author is the package, so every route answers it as the package's defect, naming
 * each rule (`packageFailureAnswer` in src/lib/api/package-errors.ts), and a refusal of the call's start, its deadline
 * passed or its signal aborted before `open` was called, by rules whose author is Studio. A failure the package
 * answers after the caller stopped waiting is logged by the connection, its kind and its code, never its text.
 */
async function openPackageEngine(
  engine: EngineRecord,
  connection: EngineConnection,
  execution: ProviderExecutionContext,
  within: { readonly deadline: number; readonly signal: AbortSignal },
  pool: PackageOpenRequest["pool"],
  statementTimeoutMs: number,
  serverLevel: true | undefined,
): Promise<OpenedPackageSession> {
  const served = servedPackage(engine);
  const env = packageEnvironment(served.manifest);
  const ctx = packageOpenContext({
    connection,
    engine,
    execution,
    deadline: within.deadline,
    signal: within.signal,
    ...(pool !== undefined && { pool }),
    ...(serverLevel === true && { serverLevel }),
    statementTimeoutMs,
  });
  const late = (error: unknown): void => {
    logger.warn("[DB] A provider package's open Studio stopped waiting for failed afterwards.", {
      connectionId: connection.id,
      kind: errorKind(error),
      code: errorCode(error),
    });
  };
  const record = await openContractSession(served.record.impl, ctx, served.session, late);
  if (record.kind === "stopped") throw record.reason;
  if (record.kind === "refused") throw new HostDefectError(record.refusals);
  return {
    session: record.session,
    env,
    socketEgress: ctx.socketEgress,
    ...(record.engineUser !== undefined && { engineUser: record.engineUser }),
    ...(record.cautions !== undefined && { cautions: record.cautions }),
  };
}

/**
 * Opens `engine` for `open.connection`: the one ordered open check, then the package's open; see the module's
 * docblock.
 *
 * @throws {DatabaseConfigError} Not-sent, when the open check refuses the connection.
 * @throws {HostDefectError} When the host refused a package's open, carrying the refusals (`openPackageEngine`).
 * @throws {Error} A host defect, raised before the open is called: an open without `within` or without a statement
 * timeout, a statement timeout that is no whole number of milliseconds in the SDK's range, or a record no package
 * serves (`servedPackage`).
 * @throws The package's error, by reference.
 */
export async function openEngine(engine: EngineRecord, open: EngineOpen): Promise<OpenedPackageSession> {
  const { statementTimeoutMs } = open;
  if (statementTimeoutMs !== undefined && !isStatementTimeout(statementTimeoutMs)) {
    throw new Error(
      "An engine was opened with a statement timeout that is no whole number of milliseconds from 1 to 2147483647: a host defect.",
    );
  }
  assertOpenable(engine, open.connection, open.execution, open.purpose);
  if (open.within === undefined) {
    throw new Error(
      "A provider package's engine was opened without a deadline and a signal: its open connects, so a caller that gives neither is a host defect.",
    );
  }
  if (statementTimeoutMs === undefined) {
    throw new Error(
      "A provider package's engine was opened without a statement timeout: every Studio open of a package states the one its connection runs under, so a caller that states none is a host defect.",
    );
  }
  return openPackageEngine(
    engine,
    open.connection,
    open.execution,
    open.within,
    open.pool,
    statementTimeoutMs,
    open.serverLevel,
  );
}
