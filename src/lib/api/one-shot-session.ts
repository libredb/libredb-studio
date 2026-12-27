import { callStudioVersion } from "@/lib/app-version";
import { isPackageFailure, packageFailureAnswer } from "@/lib/api/package-errors";
import { connectionFieldRefusal } from "@/lib/db/connection-field-rules";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { ConnectionError, DatabaseConfigError, markNotSent } from "@/lib/db/errors";
import { openEngineOnce, singleWriterFileHolder, withEngineOneShotTunnel } from "@/lib/db/factory";
import { connectionTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { EditorExecutionContext } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { callDeadline } from "@/lib/provider-host/core/call-deadline";
import { teardownContractSession } from "@/lib/provider-host/core/contract-session";
import type { OpenedPackageSession } from "@/lib/provider-host/open-engine";
import { packageConnectBudget } from "@/lib/provider-host/open-context";

/**
 * The statement timeout a session opened once runs under, in milliseconds (`EngineOpen.statementTimeoutMs` in
 * src/lib/provider-host/open-engine.ts): a package's open is handed it as `statementTimeoutMs`, by which the package
 * bounds its connect's waits. It is no deadline: the run still waits its engine's connect budget, and ends nothing at it.
 */
export const ONE_SHOT_STATEMENT_TIMEOUT_MS = 10_000;

/** What a caller of `withOneShotSession` states of its run: its words, its log label and how it opens. */
export interface OneShotRun {
  /** The label every log line carries. */
  readonly route: string;
  /**
   * Set true when a failure of the open this rejects with was logged here already, as a provider package's
   * (`isPackageFailure`), so a caller that logs the failures it answers writes no second line.
   */
  readonly failure: { logged: boolean };
  /** The caller's sentence for a run its engine's connect budget of `budgetMs` ended. */
  readonly deadlineSentence: (budgetMs: number) => string;
  /** The log line of a session that did not close. */
  readonly closeWarning: string;
  /** When the budget starts; the call's own time where it is left out. */
  readonly now?: number;
  /** Set to open the server's own session: the package is handed it as its open context's `serverLevel`. */
  readonly serverLevel?: true;
}

/** The run's one deadline, as `work` reads it. */
export interface OneShotWithin {
  readonly deadline: number;
  /** Aborts at `deadline`. */
  readonly signal: AbortSignal;
  /** The error the run rejects with once `signal` aborted, the same one on every call. */
  readonly expired: () => ConnectionError;
}

/**
 * Settles as `work` does, or rejects with `expired()` when `deadline` aborts first; `work` keeps its handlers, so a
 * late rejection is never a detached one.
 */
function untilDeadline<T>(work: Promise<T>, deadline: AbortSignal, expired: () => ConnectionError): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onDeadline = () => reject(expired());
    if (deadline.aborted) onDeadline();
    else deadline.addEventListener("abort", onDeadline, { once: true });
    void work.then(resolve, reject).finally(() => deadline.removeEventListener("abort", onDeadline));
  });
}

/**
 * Opens a session of `connection`, of the engine `engine` records, once, hands it to `work` and closes it, never caching
 * what it opened: one frame for every engine the server serves. It answers what `work` answers and rejects with what
 * `work` throws, by reference.
 *
 * First, before the budget starts, a tunnel opens or anything is opened, `connection` is read by its engine's field
 * rules (`connectionFieldRefusal` over `engine.fieldRules`, src/lib/db/connection-field-rules.ts), the module the
 * connection dialog refuses with before it posts: a refusal rejects with a `DatabaseConfigError` carrying the rule's
 * sentence, marked `not-sent`, so this path refuses exactly the connections the dialog refuses, with the same sentence,
 * and answers as a provider's own refusal does.
 *
 * `execution` is the editor file-access posture the caller derived (a non-admin role's file access): it opens the
 * session with the right posture.
 *
 * The whole run, the tunnel, the open, `work` and the close of the session, answers within its engine's connect budget
 * from `run.now` (`packageConnectBudget`, src/lib/provider-host/open-context.ts).
 * Every step that differs between engines reads the record:
 * - the SSH tunnel, where the record offers one (`offers.sshTunnel`), a granted package engine's: the session opens
 *   inside a one-shot tunnel scope (`withEngineOneShotTunnel` in src/lib/db/factory.ts), else on the connection itself;
 * - the open under the file-access posture of the provider package's session that already holds the connection's
 *   file, where the record grants a single-writer file (`grants.singleWriterFile`), since a package's session is never
 *   lent and the package serves a second open of the file only under the holder's configuration;
 * - the open, through the factory's one-shot open of any record (`openEngineOnce`), which runs the one ordered open
 *   check before the open, and, where the record offers an SSH tunnel, inside the one-shot tunnel scope after the
 *   tunnel opens: a provider package's connected session, its open handed `ONE_SHOT_STATEMENT_TIMEOUT_MS` as its
 *   context's `statementTimeoutMs`, which bounds the package's connect's waits in its own words while the run still
 *   waits the budget, and `run.serverLevel` where the caller states it;
 * - a failure of the open: answered by `packageFailureAnswer` (./package-errors), a package's as a not-sent error of
 *   the kind it raised or else a not-sent connection error, in its own words through core's scrub where its record
 *   grants them (`grants.ownWords` `"scrubbed"`) and in Studio's sentence naming its code where it does not, a refusal
 *   of what its open answered as the package's defect naming its rules, logged once as the package's on both grants,
 *   while Studio's own failure, a `DatabaseError` or a host defect of Studio's, is raised as itself.
 *
 * `work` is handed the session, the connection as it was opened, through its tunnel where it has one, and the run's
 * deadline. At that deadline the run rejects with a `ConnectionError` of `run.deadlineSentence`, whether or not `work`
 * has settled: a session the package answers after the stop is closed by the host core, and one `work` still reads is
 * closed, and then its tunnel, once `work` settles, so `work` ends its own waits at the signal. `work` sends no
 * statement of a person's: on a single-writer file the session opens under the posture of the session that holds the
 * file, whatever the caller's, so such a statement could reach what the caller's own posture denies. The session is
 * closed under a cleanup context, waited for at most the teardown's close deadline (`teardownContractSession` in
 * src/lib/provider-host/core/contract-session.ts), a close that fails or is cut logged as `run.closeWarning` by kind
 * and code and never changing the answer.
 *
 * @throws {DatabaseConfigError} When a field rule or an open check refuses the connection.
 * @throws {ConnectionError} When the open failed or the deadline ended the run.
 */
export async function withOneShotSession<T>(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  run: OneShotRun,
  work: (opened: OpenedPackageSession, effective: EngineConnection, within: OneShotWithin) => Promise<T>,
): Promise<T> {
  const { route, now = Date.now() } = run;
  const scrub = connectionTextScrub(connection, undefined, "any");
  const refusal = connectionFieldRefusal(engine.fieldRules, connection);
  if (refusal !== undefined) {
    const refused = new DatabaseConfigError(refusal);
    markNotSent(refused);
    throw refused;
  }
  const budget = packageConnectBudget(engine);
  const runDeadline = callDeadline(now + budget);
  const deadline = runDeadline.signal;
  let late: ConnectionError | undefined;
  const expired = (): ConnectionError => {
    late ??= new ConnectionError(run.deadlineSentence(budget));
    return late;
  };
  const within: OneShotWithin = { deadline: now + budget, signal: deadline, expired };
  const session = async (effective: EngineConnection): Promise<T> => {
    // A deadline that passed while the tunnel opened gets nothing opened.
    if (deadline.aborted) throw expired();
    /*
      The file may already be open, on an engine whose record grants a single-writer file (`grants.singleWriterFile`;
      #498): a provider package's editor session holds it, under either posture, since a package's session is never
      lent. The run then opens its own session under the posture of the session that holds the file
      (`singleWriterFileHolder`, the server's record of that session's open), whatever the caller's: the package of a
      single-writer file serves a second open under the holder's configuration from the holder's database (through
      the package's instance cache), refuses one under another configuration while the file is held, and a
      read-only open beside the writer is refused on some platforms (Windows, for one shipped package). The posture
      gives the run no reach as long as `work` sends no statement of a person's, and the session is closed at once,
      dropping only its own reference.
    */
    const holder = engine.grants.singleWriterFile ? singleWriterFileHolder(effective) : null;
    /**
     * What this run opened and has not closed yet: declared inside the scope so it is always closed before the
     * tunnel it runs over, on the success and the failure path alike.
     */
    let own: OpenedPackageSession | null = null;
    try {
      let held: OpenedPackageSession;
      try {
        held = await openEngineOnce(
          effective,
          engine,
          holder === null ? execution : { ...execution, allowExternalFileAccess: holder.allowExternalFileAccess },
          within,
          ONE_SHOT_STATEMENT_TIMEOUT_MS,
          run.serverLevel,
        );
      } catch (error) {
        // The deadline is the run's answer; a stop it caused is no failure of the engine's.
        if (deadline.aborted) throw expired();
        run.failure.logged = isPackageFailure(error);
        throw packageFailureAnswer(engine, "open", error, scrub, route);
      }
      own = held;
      // A deadline that passed meanwhile gets nothing more, and what was opened is closed below.
      if (deadline.aborted) throw expired();
      return await work(held, effective, within);
    } finally {
      // The session this run opened is closed here on every path.
      const opened = own;
      if (opened !== null) {
        const outcome = await teardownContractSession(
          opened.session,
          opened.env,
          opened.socketEgress,
          callStudioVersion(),
        );
        if (outcome.close !== "done") {
          logger.warn(run.closeWarning, {
            route,
            close: outcome.close,
            ...(outcome.close === "failed" && {
              kind: errorKind(outcome.closeError),
              code: errorCode(outcome.closeError),
            }),
          });
        }
      }
    }
  };
  // Through the tunnel, never around it (#457), where the record offers one, a granted package engine's:
  // `withEngineOneShotTunnel` owns the tunnel's whole lifetime because nothing here is cached, so no eviction would
  // ever close a pooled one - and every failed click would strand it.
  // The tunnel's own open is inside the deadline too: the answer does not wait for a tunnel still opening. The deadline
  // is released once the run settled, or after it aborted, so a finished run holds no timer (#3531).
  try {
    return await untilDeadline(
      engine.offers.sshTunnel ? withEngineOneShotTunnel(connection, engine, scrub, session) : session(connection),
      deadline,
      expired,
    );
  } finally {
    runDeadline.release();
  }
}
