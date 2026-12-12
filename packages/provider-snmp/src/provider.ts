/**
 * SNMP's provider implementation: one SNMPv2c agent, read only, over one UDP socket a session holds.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire lives in `client.ts`, `transport.ts`, `message.ts` and `valve.ts`, the
 * statement in `statement.ts`, a walk's stopping rules in `read.ts`, the rows in `rows.ts` and `values.ts`, the catalog
 * in `mib-tree.ts`, the connection's reading in `connection-options.ts`, the agent's address in `egress.ts`, the call's
 * time in `time.ts` and the error kinds in `kinds.ts`. What stays here is which read each call makes, within which
 * deadline, and how its refusals leave the record.
 *
 * READ ONLY IS STRUCTURAL, NOT A MODE: the statement grammar holds four read commands, and the valve re-reads every
 * outbound datagram and refuses any PDU outside GetRequest, GetNextRequest and GetBulkRequest before the socket's one
 * send.
 *
 * A SESSION IS ONE OPEN: the agent's address, answered once by the open's egress service, the community, and one
 * exchange over one socket connected to that address, closed by the session's close and by nothing else. UDP has no
 * handshake, so the open is only done once the agent has answered one Get of `sysUpTime.0`. The catalog surfaces send
 * nothing: they answer from the bundled MIB modules, so they cost the agent no request.
 *
 * AGENT MODE. A session opened under a read-only policy is an agent-mode session: its console is refused before
 * anything is sent, its overview answers its reason (`agent-surface.ts`), and its tree leaves out every object inside
 * a subtree the agent's reader withholds. One opened to be sent statements under it answers the read-only execute: one
 * command of the console's four, read by `agent-statement.ts` and refused before anything is sent when it is not one of
 * them or would walk inside a withheld subtree, then sent over an exchange opened for that read alone, through the
 * agent's client (`agent-client.ts`), and answered by `agent-read.ts` within the row, byte and time budgets.
 *
 * TIME IS THE CALL'S (`time.ts`): each request waits five seconds, or the operator's query timeout where one is set,
 * and never past what its call has left, the open's
 * wait for the egress service's answer ends with the open's signal, a walk ends between two requests when its call's
 * signal aborts, and a call with no time left sends nothing. The record reads the call's time on the clock it is built
 * with, `Date.now` unless a test hands its own.
 */
import { randomInt } from "node:crypto";
import type {
  CallContext,
  DatabaseOverview,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  KindCount,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectDetailBatch,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { createSnmpAgentClient } from "./agent-client";
import { runSnmpAgentReadWithin, snmpAgentResult } from "./agent-read";
import { readSnmpAgentStatement, withheldReason, withheldSubtreeOf } from "./agent-statement";
import { SNMP_AGENT_WITHHELD } from "./agent-surface";
import { type Exchange, openExchange, type ResolvedTarget, resolveTarget } from "./client";
import { checkConnection, snmpConnectionInput } from "./connection-options";
import { failureFromStatus } from "./errors";
import { DatabaseConfigError, QueryError, RefusedBeforeSendError, toThrown } from "./kinds";
import { SNMP_NO_COUNT } from "./labels";
import type { ResponseVarbind } from "./message";
import { allNotices } from "./mib";
import { MIB_NAMES } from "./mib-names";
import { catalogObjects, describeCatalogObject } from "./mib-tree";
import { isWithinSubtree, SNMP_KINDS, type SnmpKind } from "./objects";
import { describeEnd, firstRequest, resolveName, startWalk, stepWalk, type WalkState } from "./read";
import type { SnmpAgentBudget } from "./read-only-budget";
import { EXCEPTION_TAGS, syntaxFromTag, tableRows, toWalkVarbind } from "./rows";
import { DEFAULT_WALK_BUDGET, parseStatement, type Statement } from "./statement";
import { type Clock, requestDeadlineMs, SILENCE_DEADLINE_MS, stoppedError, timeLeftMs, untilStopped } from "./time";
import { PDU_GET, PDU_GET_BULK, PDU_GET_NEXT } from "./valve";
import { renderValue } from "./values";

/** What one open holds. */
export interface SnmpSession {
  readonly target: ResolvedTarget;
  readonly community: string;
  readonly exchange: Exchange;
  /** Opened under a read-only policy: the console is refused, the overview withheld, the tree's withheld objects left out. */
  readonly agentMode: boolean;
  /**
   * What the connection check warned about without refusing, plus the notices the bundled MIB modules carry. Every
   * console result carries them, as 1.3's did: Studio's host keeps one session open across requests, so a notice shown
   * on the first result alone would reach the first request after an open and no later one.
   */
  readonly notices: readonly string[];
  /** How long one request of the session waits for the agent: the operator's query timeout, or five seconds. */
  readonly silenceMs: number;
}

/** Studio's own refusal on the agent's statement path, made before anything is sent. */
export const SNMP_PROVIDER_SENTENCES = Object.freeze({
  noEstimate: "SNMP composes no estimating plan for the agent",
});

/** What the implementation is built over: the clock it reads every call's time on. */
export interface SnmpSeams {
  readonly now: Clock;
}

/**
 * The refusal of an open handed a tunnel's far end, the manifest's own sentence: SNMP is declared with no SSH tunnel,
 * since the tunnel forwards TCP and SNMP reads travel as UDP, and Studio's host refuses a tunnel before any open. A
 * far end handed to the open anyway is refused before any lookup, so a community never travels to a local forward.
 */
const TUNNEL_REFUSAL = manifest.engines[0].connection.sshTunnel.refusal;

/** Why the two shared health figures are not numbers. */
const NO_DATABASE_SIZE = "An SNMP agent reports no database size: it serves managed objects, not stored data.";
const NO_CACHE_RATIO = "An SNMP agent reports no cache hit ratio: no standard object publishes one.";

/** RFC 3418: the two objects every agent answers about itself. */
const SYS_DESCR = [1, 3, 6, 1, 2, 1, 1, 1, 0] as const;
const SYS_UPTIME = [1, 3, 6, 1, 2, 1, 1, 3, 0] as const;

const PDU_TAGS: Readonly<Record<string, number>> = { get: PDU_GET, getNext: PDU_GET_NEXT, getBulk: PDU_GET_BULK };

/**
 * Request ids, from `node:crypto` rather than from a counter.
 *
 * An agent answers whatever asked, and over UDP anything on the path can answer too. A counter
 * that starts at one on every connection makes a guessable id, and a guessed id is an answer
 * this provider would match to a question it did not answer. The valve and the connected socket
 * both narrow that; this narrows it further and costs nothing.
 */
function nextRequestId(): number {
  return randomInt(1, 0x7fffffff);
}

/** The subtree a run is bounded by. A `get` and a `next` have none, and are not bounded. */
function subtreeOf(parsed: Statement): readonly number[] {
  // Resolved through the same function the request uses, never with a second rule. The empty array
  // this used to return for a written name is the WIDEST possible subtree, so a resolvable name
  // walked the entire agent silently.
  if (parsed.command === "walk") return resolveName(parsed.subtree);
  if (parsed.command === "table") return resolveName(parsed.table);
  return [];
}

/** The kind a caller named, or the sentence that lists the two this provider has. */
function requireKind(kind: string): SnmpKind {
  if (!(SNMP_KINDS as readonly string[]).includes(kind)) {
    throw new DatabaseConfigError(`\`${kind}\` is not a kind this provider has: it has ${SNMP_KINDS.join(" and ")}`);
  }
  return kind as SnmpKind;
}

/**
 * The truncation sentence of a bulk column read the caller bounded: a copy of Studio's own sentence for a caller's
 * bound, which a package imports nothing of Studio to reach.
 */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

/** One result over keyed `rows`, read by `fields`, positional as the contract carries a row. */
function resultOf(fields: readonly string[], rows: readonly Readonly<Record<string, unknown>>[]) {
  return rowsSource(
    fields.map((name) => ({ name })),
    rows.map((row) => fields.map((field) => row[field])),
    rows.length,
  );
}

/** The lookup source of one call: its egress service's `lookup`, or none, which the client refuses by name. */
function lookupOf(ctx: CallContext) {
  const egress = ctx.socketEgress;
  return egress === undefined ? undefined : (host: string) => egress.lookup(host);
}

/**
 * The open: the connection read and checked before anything is asked, the agent's address answered by the open's
 * egress service within the open's time, one exchange over one socket connected to it, and one Get of `sysUpTime.0`.
 *
 * UDP HAS NO HANDSHAKE, so opening the socket proves nothing: it succeeded in 2 ms against a loopback port with nothing
 * behind it. A connection that reports success for a device that is not there is worse than one that fails, because
 * everything after it reads as an empty device rather than as an absent one. The sentence of an unanswered probe names
 * BOTH possibilities on purpose: over SNMPv2c a wrong community is answered with silence, exactly like an absent agent.
 * The exchange is closed on every way out of the open but its answer.
 */
async function open(seams: SnmpSeams, ctx: OpenContext): Promise<OpenAnswer<SnmpSession>> {
  const now = seams.now;
  try {
    if (ctx.tunnelFarEnd !== undefined) throw new DatabaseConfigError(TUNNEL_REFUSAL);
    // Checked before a socket exists. A refusal here is about the connection the operator configured, so it must not
    // arrive wearing the clothes of a failed read.
    const input = snmpConnectionInput(ctx.connection);
    const checked = checkConnection(input);
    const community = input.community ?? "";
    const target = await untilStopped(resolveTarget(input.host, input.port, lookupOf(ctx)), ctx, now);
    const silenceMs = ctx.operatorQueryTimeoutMs ?? SILENCE_DEADLINE_MS;
    const exchange = await openExchange({ target, community, deadlineMs: requestDeadlineMs(ctx, now, silenceMs), now });
    try {
      const probe = await exchange.send(
        PDU_GET,
        nextRequestId(),
        [SYS_UPTIME],
        undefined,
        requestDeadlineMs(ctx, now, silenceMs),
      );
      if (!("varbinds" in probe)) {
        throw new DatabaseConfigError(
          `No SNMP agent answered at ${input.host}:${input.port}. ${probe.reason} ` +
            "Over SNMPv2c an agent that rejects the community answers exactly as one that is not there, " +
            "so this is either no agent at that address or the wrong community for it.",
        );
      }
    } catch (error) {
      exchange.close();
      throw error;
    }
    return {
      handle: {
        target,
        community,
        exchange,
        agentMode: ctx.policy.readOnly,
        silenceMs,
        notices: [...checked.cautions.map((caution) => caution.text), ...allNotices()],
      },
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * Drives one statement to its end: ask, read, decide whether to ask again.
 *
 * A `get` and a `next` are one exchange each. A `walk` keeps going while `stepWalk` says to,
 * and `stepWalk` owns every reason to stop: the end of the subtree, a budget, an OID that
 * did not move forward, or silence. None of those decisions is taken here, because a second
 * place that decides when a walk is over is a second place that can disagree. The call's own
 * end is the one stop outside it: each request is sent only while the call goes on, so a walk
 * ends between two requests when its caller goes or its deadline passes.
 */
async function run(
  session: SnmpSession,
  parsed: Statement,
  ctx: CallContext,
  now: Clock,
): Promise<{ rows: Array<Record<string, string>>; note?: string }> {
  const rows: Array<Record<string, string>> = [];
  const collected: ResponseVarbind[] = [];
  const budget = parsed.command === "walk" ? parsed.budget : DEFAULT_WALK_BUDGET;
  const subtree = subtreeOf(parsed);
  let request = firstRequest(parsed);
  let state: WalkState = startWalk(now());
  let note: string | undefined;

  for (;;) {
    // THE BULK PARAMETERS TRAVEL WITH THE REQUEST. They used to be dropped here: `firstRequest`
    // computed `maxRepetitions` and this call passed `undefined`, so every GetBulk went out with
    // max-repetitions zero and the agent answered with an empty varbind list - correctly, by
    // RFC 3416. MEASURED against a real net-snmp agent on 14 October 2026: `snmpbulkget -Cr0`
    // returns nothing from the same subtree that `-Cr10` returns sixteen objects from.
    const bulk =
      request.maxRepetitions === undefined ? undefined : { nonRepeaters: 0, maxRepetitions: request.maxRepetitions };
    const deadlineMs = requestDeadlineMs(ctx, now, session.silenceMs);
    // oxlint-disable-next-line no-await-in-loop -- each step asks from where the one before it ended.
    const answer = await session.exchange.send(PDU_TAGS[request.pdu], nextRequestId(), request.oids, bulk, deadlineMs);
    if (!("varbinds" in answer)) {
      // A reading, not a throw: "the agent said no" and "nothing came back" are things the
      // caller decides about, and the sentence already says which one happened.
      return { rows, note: answer.reason };
    }
    // A GetBulk OVER-READS on purpose: it returns up to max-repetitions objects and the last of
    // them are past the subtree, because the agent does not know where the caller meant to stop.
    // The walk and the table therefore read the prefix that is inside the subtree; `get` and
    // `next` have no subtree and keep every varbind they were answered with.
    const walking = parsed.command === "walk" || parsed.command === "table";
    const scoped: ResponseVarbind[] = [];
    for (const varbind of answer.varbinds) {
      if (walking && !isWithinSubtree(subtree, varbind.oid)) break;
      scoped.push(varbind);
    }
    for (const varbind of scoped) {
      if (EXCEPTION_TAGS[varbind.tag] !== undefined) continue;
      const rendered = renderValue(syntaxFromTag(varbind.tag, varbind.value), varbind.value);
      rows.push({ object: varbind.oid.join("."), value: rendered.display, type: rendered.as });
    }
    // Collected as plain rows above; the shape comes after the walk, because a column is only short once the walk has
    // ended and `buildTable` is what decides what short means.
    if (parsed.command === "table") collected.push(...scoped);
    if (!walking) return { rows };

    const step = stepWalk(subtree, budget, state, answer.varbinds.map(toWalkVarbind), now());
    state = step.state;
    if (step.kind === "stop") {
      note = describeEnd(step.end, state.rows);
      break;
    }
    request = step.request;
  }
  if (parsed.command === "table") return { rows: tableRows(subtree, collected), note };
  return { rows, note };
}

/**
 * The console's run of one statement.
 *
 * THE STATEMENT IS PARSED BEFORE THE SOCKET IS TOUCHED. A user who typed something this provider would never accept
 * hears about THAT, not about a connection, and a refused statement sends no datagram at all. Field names come from
 * the rows: a table's columns are whatever the agent had. The connection's cautions and the MIB notices ride with every
 * result as its warnings, ahead of the read's own note. The manifest honours no page and no params, so neither is read.
 */
async function editorRead(
  session: SnmpSession,
  request: ExecuteRequest,
  ctx: CallContext,
  now: Clock,
): Promise<ExecuteAnswer> {
  const parsed = parseStatement(
    request.statement
      .trim()
      .split(/\s+/)
      .filter((word) => word !== ""),
  );
  // On an agent-mode session the agent reads through the read-only execute; the console, which reads any subtree, is
  // refused before anything is sent.
  if (session.agentMode) throw new RefusedBeforeSendError(SNMP_AGENT_WITHHELD.query);
  const started = now();
  const { rows, note } = await run(session, parsed, ctx, now);
  const fields = rows.length === 0 ? ["object", "value", "type"] : Object.keys(rows[0] as Record<string, string>);
  const warnings = [...session.notices, ...(note === undefined ? [] : [note])].map((message) => ({
    message,
    severity: "NOTICE",
  }));
  return {
    results: [resultOf(fields, rows)],
    warnings,
    executionTimeMs: now() - started,
    pageApplied: false,
  };
}

async function execute(
  seams: SnmpSeams,
  session: SnmpSession,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined)
      return await agentRead(seams.now, session, request.statement, request.readOnly, ctx);
    return await editorRead(session, request, ctx, seams.now);
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One agent read, in the legacy provider's order: an estimating plan and a statement the reader refuses are refused
 * before anything is sent, and a call with no time left sends nothing; then the read runs over an exchange opened for
 * it alone and closed when it ends, so nothing of one read reaches the next, with what the call has left as every
 * request's wait and as the read's own time budget. The console's notices are not carried. Its answer is
 * refused past the row, byte or time budget rather than cut, and a failure is worded by its category.
 */
async function agentRead(
  now: Clock,
  session: SnmpSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw new RefusedBeforeSendError(SNMP_PROVIDER_SENTENCES.noEstimate);
  }
  const reading = readSnmpAgentStatement(statement);
  if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
  const ms = timeLeftMs(ctx, now);
  if (ms <= 0) throw stoppedError(ctx, now);
  const budget: SnmpAgentBudget = {
    statementTimeoutMs: ms,
    maxResultRows: readOnly.budget.maxRows,
    maxResultBytes: readOnly.budget.maxBytes,
  };
  const exchange = await openExchange({ target: session.target, community: session.community, deadlineMs: ms, now });
  const started = now();
  try {
    const answer = await runSnmpAgentReadWithin(createSnmpAgentClient(exchange), reading.plan, budget, now);
    const result = snmpAgentResult(answer, budget, now() - started);
    return {
      results: [resultOf(result.fields, result.rows)],
      warnings: result.warnings ?? [],
      executionTimeMs: result.executionTime,
      pageApplied: false,
    };
  } finally {
    exchange.close();
  }
}

/**
 * One Get of `sysDescr.0` and `sysUpTime.0`, through the same exchange and valve as every read, timed: the shared health
 * shape plus the three things an agent does report, `uptime` (`sysUpTime.0` as rendered, in hundredths of a second),
 * `description` (`sysDescr.0`) and `roundTripMs`, from sending the read to its answer.
 *
 * An agent that does not answer, or answers with a non-zero error-status, fails the read: a health answer built from
 * nothing would tell the connection test and the fleet view that a silent device is fine. An object the agent answers
 * with an exception, or leaves out, is named in place of its value. Every figure of the shared shape an agent has no
 * notion of is a sentence saying so, and `activeConnections` is left out.
 */
async function health(seams: SnmpSeams, session: SnmpSession, ctx: CallContext): Promise<HealthInfo> {
  try {
    const sent = seams.now();
    const answer = await session.exchange.send(
      PDU_GET,
      nextRequestId(),
      [SYS_DESCR, SYS_UPTIME],
      undefined,
      requestDeadlineMs(ctx, seams.now, session.silenceMs),
    );
    const roundTripMs = Math.max(0, Math.round(seams.now() - sent));
    if (!("varbinds" in answer)) throw new QueryError(`The agent did not answer the health read. ${answer.reason}`);
    // A non-zero error-status sends the request's own varbinds back with NULL values, a healthy-looking nothing: the
    // status is the answer.
    const refused = failureFromStatus(answer.errorStatus);
    if (refused !== undefined) throw new QueryError(`The agent refused the health read: ${refused.reason}`);
    const read = (oid: readonly number[], name: string): string => {
      const varbind = answer.varbinds.find((candidate) => candidate.oid.join(".") === oid.join("."));
      const exception = varbind === undefined ? "nothing" : EXCEPTION_TAGS[varbind.tag];
      if (varbind === undefined || exception !== undefined)
        return `unavailable: the agent answered ${exception} for ${name}`;
      return renderValue(syntaxFromTag(varbind.tag, varbind.value), varbind.value).display;
    };
    return {
      uptime: read(SYS_UPTIME, "sysUpTime.0"),
      description: read(SYS_DESCR, "sysDescr.0"),
      roundTripMs,
      databaseSize: NO_DATABASE_SIZE,
      cacheHitRatio: NO_CACHE_RATIO,
      slowQueries: [],
      activeSessions: [],
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The agent's own description and uptime, read from it.
 *
 * The table and index counts are the object tree's, from the bundled modules (one INDEX clause per table), so the
 * overview and the tree agree about the same connection. Every other figure is `0` or a sentence: an agent is not a
 * database server and has no size and no connections of its own. An answer that carries no value for one of the two
 * objects, or no answer at all, shows the sentence that there is no figure rather than failing the card.
 */
async function overview(seams: SnmpSeams, session: SnmpSession, ctx: CallContext): Promise<DatabaseOverview> {
  const answer = await session.exchange.send(
    PDU_GET,
    nextRequestId(),
    [SYS_DESCR, SYS_UPTIME],
    undefined,
    requestDeadlineMs(ctx, seams.now, session.silenceMs),
  );
  // An exception (noSuchObject and the rest) carries no value, so it is read as no answer rather than rendered as an
  // empty one.
  const read = (oid: readonly number[]) =>
    "varbinds" in answer
      ? answer.varbinds.find(
          (varbind) => varbind.oid.join(".") === oid.join(".") && EXCEPTION_TAGS[varbind.tag] === undefined,
        )
      : undefined;
  const descr = read(SYS_DESCR);
  const uptime = read(SYS_UPTIME);
  const tables = catalogObjects("table").length;
  return {
    version:
      descr === undefined ? SNMP_NO_COUNT : renderValue(syntaxFromTag(descr.tag, descr.value), descr.value).display,
    uptime:
      uptime === undefined ? SNMP_NO_COUNT : renderValue(syntaxFromTag(uptime.tag, uptime.value), uptime.value).display,
    maxConnections: 0,
    databaseSize: SNMP_NO_COUNT,
    tableCount: tables,
    indexCount: tables,
  };
}

async function panel(
  seams: SnmpSeams,
  session: SnmpSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  // The host sends only a panel the manifest offers, so another one is a defect of the caller.
  if (request.panel !== "overview") throw new Error(`The SNMP package offers no ${request.panel} panel.`);
  try {
    // On an agent-mode session the zeros of the overview would read as the agent's own figures; the reason is answered.
    if (session.agentMode) throw new QueryError(SNMP_AGENT_WITHHELD.overview);
    return { overview: await overview(seams, session, ctx) };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The bundled tree's objects of one kind, in agent order, with no request sent. On an agent-mode session an object
 * inside a withheld subtree is left out, so the grounding walk and MCP's inspect_schema never offer a read the agent's
 * reader withholds; the editor's sessions list every object the modules define.
 */
function catalog(session: SnmpSession, kind: SnmpKind): ReturnType<typeof catalogObjects> {
  const objects = catalogObjects(kind);
  return session.agentMode ? objects.filter((object) => withheldSubtreeOf(object.oid) === undefined) : objects;
}

/** One object's detail, refused with its reason on an agent-mode session when the object lies in a withheld subtree. */
function describeObject(session: SnmpSession, name: string, kind: SnmpKind) {
  const oid = MIB_NAMES.get(name);
  const withheld = session.agentMode && oid !== undefined ? withheldSubtreeOf(oid) : undefined;
  if (withheld !== undefined) throw new QueryError(withheldReason(withheld));
  return describeCatalogObject(name, kind);
}

/**
 * One tree request, answered from the bundled modules with no request sent. One connection is one agent, and an agent
 * has no level above its objects, so a path is the descriptor alone and there is no container. A kind's count is the
 * number of objects its folder lists, never a number of instances on the agent.
 */
function treeAnswer(session: SnmpSession, request: TreeRequest): TreeAnswer {
  switch (request.action) {
    case "containers":
      return { containers: [] };
    case "count":
      return {
        counts: Object.fromEntries(
          SNMP_KINDS.map((kind): [string, KindCount] => [kind, { count: catalog(session, kind).length }]),
        ),
      };
    case "list":
      return {
        objects: catalog(session, requireKind(request.kind)).map((object) => ({
          path: [object.name],
          name: object.name,
          kind: object.kind,
          ...(object.status === undefined ? {} : { status: object.status }),
        })),
      };
    case "describe":
      return { detail: describeObject(session, request.path.at(-1) ?? "", requireKind(request.kind)) };
    case "describeMany": {
      const objects = catalog(session, requireKind(request.kind));
      const taken = request.limit === undefined ? objects : objects.slice(0, request.limit);
      const details = taken.map((object) => describeCatalogObject(object.name, object.kind));
      const batch: ObjectDetailBatch =
        taken.length === objects.length
          ? { details }
          : { details, truncated: { limit: taken.length, reason: callerBoundTruncationReason(taken.length) } };
      return batch;
    }
  }
}

/**
 * The implementation over `seams`, the wall clock unless a test hands its own. Studio's host calls this once, through
 * the package's entry; nothing is shared between sessions but the clock.
 */
export function snmpProviderImpl(seams: Partial<SnmpSeams> = {}): ProviderImpl<SnmpSession> {
  const built: SnmpSeams = { now: seams.now ?? Date.now };
  return {
    open: (ctx) => open(built, ctx),
    close: async (session) => {
      session.exchange.close();
    },
    health: (session, ctx) => health(built, session, ctx),
    console: { execute: (session, request, ctx) => execute(built, session, request, ctx) },
    objects: {
      tree: async (session, request) => {
        try {
          return treeAnswer(session, request);
        } catch (error) {
          throw toThrown(error);
        }
      },
    },
    monitoring: { panel: (session, request, ctx) => panel(built, session, request, ctx) },
  };
}
