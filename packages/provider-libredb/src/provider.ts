/**
 * LibreDB's provider implementation: an embedded LibreDB store file on the Studio server, opened in this process
 * through the driver the package bundles (./session.ts).
 *
 * COMPOSITION AND DELEGATION ONLY. The session lives in ./session.ts, the one-writer-per-file registry in ./handles.ts,
 * the command reader in ./command.ts, the agent's read-only file system in ./read-only-file.ts, the file checks in
 * ./files.ts and the error kinds in ./errors.ts. What stays here is each call's request read into the session's
 * method and its answer written in the contract's form, every failure thrown as the contract's error (`toThrown`).
 *
 * WHICH FILE. The package opens the file Studio admitted (`ctx.admittedFile`, an absolute path) and nothing else:
 * Studio read it from `database`, resolved it against its working directory, and refused there a reserved path and a
 * NUL byte. An open handed no admitted file is refused by name.
 *
 * WHAT IS OFFERED. Console execute honours `readOnly` and nothing else: the command grammar binds no parameter, and the
 * session applies no page (`supportsResultPagination` was false on the legacy provider, which echoed an offset while
 * applying nothing), so every statement is answered whole and `pageApplied` is false. No cancel, since a command runs
 * synchronously on the host's thread inside this process and cannot be stopped midway; no end of a scope and no
 * transaction, since the grammar has no transaction verb. The tree is offered, with no source (no kind declares one)
 * and no key scan; no maintenance, since LibreDB has none to run; the overview, tables and storage panels.
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { LibreDBQueryError, toThrown } from "./errors";
import { type LibreDBRows, LibreDBSession } from "./session";

/**
 * The whole milliseconds left until the call's deadline, at least one: the contract promises the deadline in epoch
 * milliseconds and no whole number, and the session's budget check takes a positive integer.
 */
function remainingMs(ctx: CallContext): number {
  return Math.max(1, Math.floor(ctx.deadline - Date.now()));
}

/** A command's rows as the contract's one result. */
function executeAnswer(rows: LibreDBRows, executionTimeMs: number): ExecuteAnswer {
  return {
    results: [
      rowsSource(
        rows.fields.map((name) => ({ name })),
        rows.values,
        rows.rowCount,
      ),
    ],
    warnings: [],
    executionTimeMs,
    pageApplied: false,
  };
}

async function open(ctx: OpenContext): Promise<OpenAnswer<LibreDBSession>> {
  try {
    return { handle: LibreDBSession.open(ctx) };
  } catch (error) {
    throw toThrown(error);
  }
}

async function close(session: LibreDBSession): Promise<void> {
  session.close();
}

async function execute(session: LibreDBSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  try {
    const started = performance.now();
    const rows =
      request.readOnly === undefined
        ? session.query(request.statement)
        : session.queryReadOnly(
            request.statement,
            { ...request.readOnly.budget, timeoutMs: remainingMs(ctx) },
            request.readOnly.mode !== undefined && request.readOnly.mode !== "execute",
          );
    return executeAnswer(rows, Math.round(performance.now() - started));
  } catch (error) {
    throw toThrown(error);
  }
}

async function tree(session: LibreDBSession, request: TreeRequest): Promise<TreeAnswer> {
  try {
    switch (request.action) {
      case "containers":
        return { containers: session.listContainers() };
      case "count":
        return { counts: session.countObjects(request.container) };
      case "list":
        return { objects: session.listObjects(request.container, request.kind) };
      case "describe":
        return { detail: session.describeObject(request.path, request.kind) };
      case "describeMany":
        return session.describeObjects(request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One panel's answer: the overview, tables and storage panels, the three the manifest offers. Studio never asks for a
 * panel the manifest declares not offered (`facets.monitoring`); the sessions and indexes panels keep the legacy
 * provider's own refusals of them, and the performance and slow query panels, which the legacy provider answered empty
 * without reading anything, are refused by name.
 */
async function panel(session: LibreDBSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  try {
    switch (request.panel) {
      case "overview":
        return { overview: session.getOverview() };
      case "tables":
        return { tables: session.getTableStats() };
      case "storage":
        return { storage: session.getStorageStats() };
      case "activeSessions":
        return session.getActiveSessions();
      case "indexes":
        return session.getIndexStats();
      default:
        throw new LibreDBQueryError(`LibreDB offers no ${request.panel} panel`);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

async function health(session: LibreDBSession): Promise<HealthInfo> {
  try {
    return session.getHealth();
  } catch (error) {
    throw toThrown(error);
  }
}

/** The implementation the package's record serves. */
export function libredbProviderImpl(): ProviderImpl<LibreDBSession> {
  return {
    open,
    close,
    health,
    console: { execute },
    objects: { tree },
    monitoring: { panel },
  };
}
