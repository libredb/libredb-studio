/**
 * Modbus's provider implementation: a Modbus TCP device or gateway, read only, through the register map the connection
 * keeps.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire lives in `client.ts`, `session.ts`, `framing.ts`, `pdu.ts` and `valve.ts`,
 * a read in `read.ts`, the map in `register-map.ts`, the tree in `tree.ts`, the agent's reads in `agent-statement.ts`,
 * `agent-read.ts` and `agent-pacing.ts`, the connection's reading in `connection-options.ts`, and the error kinds in
 * `errors.ts`. What stays here is which read each call makes and on which lane.
 *
 * READ ONLY IS STRUCTURAL, NOT A MODE: the request builders name four read function codes and device identification,
 * none takes a function code from its caller, and the valve re-reads every outbound frame before the socket's one
 * write.
 *
 * NOTHING IS HELD OPEN. Every read, the open's dial and health's read each open a socket of their own and destroy it
 * when they end. Issue #1723 section 4.7 measured why: a libmodbus server serving one client at a time left a second
 * client's read unanswered for 3003 ms while the first stayed open, so a connection held between reads locks out the
 * plant's own HMI or SCADA. A session holds the connection's facts and nothing of the device.
 *
 * EVERY DIAL GOES THROUGH THE CALL'S EGRESS SERVICE: the endpoint carries `ctx.socketEgress.lookup` of the call that
 * dials, and `client.ts` refuses a dial with none before any socket.
 *
 * A session opened under a read-only policy is an agent-mode session. Its open's dial and its health read take their
 * turn on the device's lane, as an agent read does, so no agent-mode surface reaches a device while another agent read
 * holds it; the console's plain execute is refused on it before anything is sent. One pacer serves the implementation,
 * built once by `modbusProviderImpl` and closed over by every call, so every session and connection of the process that
 * names one device shares its lane (`agent-pacing.ts`). Studio sends a read-only execute only to a session opened to be
 * sent statements: one request in the console's three shapes, read by `agent-statement.ts` and refused before anything
 * is sent when it is not one of them, then run by `agent-read.ts` within the row, byte, time and run request bounds.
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
  ReadOnlyExecute,
  ResultSource,
} from "@libredb/provider-sdk/calls";
import { CallRefusalError, rowsSource } from "@libredb/provider-sdk/calls";
import { deviceKey, ModbusDevicePacer, ModbusPacingTimeout } from "./agent-pacing";
import { modbusAgentResult, runModbusAgentRead } from "./agent-read";
import { readModbusAgentStatement } from "./agent-statement";
import { MODBUS_AGENT_SURFACE_WAIT_MS, MODBUS_AGENT_WITHHELD } from "./agent-surface";
import { dialModbus, type Dialer, type Endpoint, socketWire } from "./client";
import { type ModbusEndpoint, modbusEndpoint, registerMapOf } from "./connection-options";
import { UNIT_ID_MIN } from "./constants";
import { ModbusQueryError, ModbusRefusal, toThrown } from "./errors";
import { pagedRequest, pageRows, windowOf } from "./page";
import { FIELDS_OF_SHAPE, runRead } from "./read";
import { type ParsedMap, parseRegisterMap } from "./register-map";
import { parseReadRequest } from "./request";
import { ModbusSession } from "./session";
import { treeAnswer } from "./tree";

/** What a session holds: the device's address and TLS, the map's text, and whether it is an agent-mode session. */
export interface ModbusSessionHandle {
  readonly endpoint: ModbusEndpoint;
  readonly registerMap: string | undefined;
  /** Opened under a read-only policy: any agent-mode session, whether it is sent statements or not. */
  readonly agentMode: boolean;
}

/** The id of the caution an open answers for a connection that keeps no register map (the manifest's `cautions`). */
const EMPTY_REGISTER_MAP_CAUTION = "empty-register-map";

/** Studio's own refusal on the agent's statement path, made before anything is sent. */
const NO_ESTIMATE = "Modbus composes no estimating plan for the agent";

/** What the implementation is built over: the dial, and the pacer every agent-mode surface of it queues on. */
export interface ModbusSeams {
  readonly dial: Dialer;
  readonly pacer: ModbusDevicePacer;
}

/** The connection's map, parsed, its fault thrown as the configuration error it is. */
function readMap(registerMap: string | undefined): ParsedMap {
  try {
    return parseRegisterMap(registerMap);
  } catch (error) {
    throw toThrown(error);
  }
}

/** The dial target of one call: the session's endpoint with the call's egress service. */
function endpointOf(session: ModbusSessionHandle, ctx: CallContext): Endpoint {
  const egress = ctx.socketEgress;
  return { ...session.endpoint, ...(egress === undefined ? {} : { lookup: (host: string) => egress.lookup(host) }) };
}

/** The unit a shape that names none runs at: the map's first, which is the one the tree shows. */
function unitIdOf(map: ParsedMap): number {
  return map.points[0]?.unitId ?? UNIT_ID_MIN;
}

/** One result over `rows`, keyed by `fields`, positional as the contract carries a row. */
function resultOf(fields: readonly string[], rows: readonly Record<string, unknown>[]): ResultSource {
  return rowsSource(
    fields.map((name) => ({ name })),
    rows.map((row) => fields.map((field) => row[field])),
    rows.length,
  );
}

/**
 * The device part of the open and of health. On an agent-mode session it takes its turn on the device's lane, as an
 * agent read does, refused before anything is sent past the surface's wait; on an editor session it runs as it is.
 */
async function onDevice(seams: ModbusSeams, session: ModbusSessionHandle, work: () => Promise<void>): Promise<void> {
  if (!session.agentMode) return await work();
  try {
    await seams.pacer.run(
      deviceKey(session.endpoint.host, session.endpoint.port),
      performance.now() + MODBUS_AGENT_SURFACE_WAIT_MS,
      work,
    );
  } catch (error) {
    if (error instanceof ModbusPacingTimeout) throw toThrown(new ModbusQueryError(MODBUS_AGENT_WITHHELD.waited));
    throw error;
  }
}

/**
 * The open: the map read first, a present and malformed one refused as configuration while the user can still fix it,
 * then one bare dial destroyed at once. A dial and not a read: 43/14 is not mandatory in Modbus, so a device that
 * refuses it does not know the function rather than not being there. With no map the open answers the empty map's
 * caution, since all it measured is that the address answered a TCP connection.
 */
async function open(seams: ModbusSeams, ctx: OpenContext): Promise<OpenAnswer<ModbusSessionHandle>> {
  let session: ModbusSessionHandle;
  let map: ParsedMap;
  try {
    const registerMap = registerMapOf(ctx.connection);
    map = parseRegisterMap(registerMap);
    session = {
      endpoint: modbusEndpoint({
        connection: ctx.connection,
        ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
        ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      }),
      registerMap,
      agentMode: ctx.policy.readOnly,
    };
  } catch (error) {
    throw toThrown(error);
  }
  await onDevice(seams, session, async () => {
    try {
      (await seams.dial(endpointOf(session, ctx))).destroy();
    } catch (error) {
      throw toThrown(error);
    }
  });
  return { handle: session, ...(map.isEmpty ? { cautions: [{ id: EMPTY_REGISTER_MAP_CAUTION }] } : {}) };
}

/**
 * A one-point read at the point the map names first, at that point's unit, or with no map a bare dial. A connect alone
 * is not health (issue #1723 section 4.10: a TCP connect succeeded against an absent unit behind a gateway), and the
 * socket's state is not health either (section 5.1: ESTABLISHED for 144 seconds while no answer was coming). With no
 * map a dial and deliberately not an identification read, which a device may not know.
 */
async function health(seams: ModbusSeams, session: ModbusSessionHandle, ctx: CallContext): Promise<HealthInfo> {
  const map = readMap(session.registerMap);
  const point = map.points[0];
  const endpoint = endpointOf(session, ctx);
  await onDevice(seams, session, async () => {
    try {
      const socket = await seams.dial(endpoint);
      try {
        if (point !== undefined) {
          await runRead(
            { kind: "points", names: [point.name] },
            map,
            new ModbusSession(socketWire(socket, endpoint)),
            point.unitId,
          );
        }
      } finally {
        socket.destroy();
      }
    } catch (error) {
      throw toThrown(error);
    }
  });
  return {
    databaseSize: map.isEmpty ? "unknown" : `${map.points.length} ${map.points.length === 1 ? "point" : "points"}`,
    // A device has no cache and no connection count a reader can ask for: "unknown", and `activeConnections` left out
    // rather than sent as 0.
    cacheHitRatio: "unknown",
    slowQueries: [],
    activeSessions: [],
  };
}

/**
 * The overview panel, the one panel the manifest offers, answered from the connection's map with nothing sent, as 1.3's
 * `ModbusProvider.getOverview` answered it: a device publishes no version, uptime or size, serves the one connection
 * this package opens per read, and the map's points are what the package can address, not a count of what the device
 * holds. On an agent-mode session these figures would read as the device's own, so the reason is answered instead.
 */
async function panel(session: ModbusSessionHandle, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`); another
  // one is refused as they refuse it.
  if (request.panel !== "overview")
    throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  if (session.agentMode) throw toThrown(new ModbusRefusal(MODBUS_AGENT_WITHHELD.overview));
  const map = readMap(session.registerMap);
  return {
    overview: {
      version: "Modbus TCP",
      uptime: "unknown",
      maxConnections: 1,
      databaseSize: map.isEmpty ? "unknown" : `${map.points.length} points`,
      tableCount: map.points.length,
      indexCount: 0,
    },
  };
}

/**
 * The console's read: the request settled against the map before the socket, so a refusal the caller can fix costs no
 * connection; then a socket for this read alone, destroyed when it ends. The host's page is applied to the read
 * (`page.ts`), so the answer says it applied a bounded page, and a page that holds no row sends nothing. The execution
 * time is the device's, from the dial to the last frame, and the read's warnings are the answer's.
 */
async function editorRead(seams: ModbusSeams, session: ModbusSessionHandle, request: ExecuteRequest, ctx: CallContext) {
  try {
    const map = parseRegisterMap(session.registerMap);
    const parsed = parseReadRequest(request.statement, new Set(map.points.map((point) => point.name)));
    const window = windowOf(request.page);
    const paged = pagedRequest(parsed, window);
    const pageApplied = window !== null;
    if (paged === null) {
      return {
        results: [resultOf(FIELDS_OF_SHAPE[parsed.kind], [])],
        // A points read answers the map's warnings with every page, as `runRead` does; no other shape answers any here.
        warnings: parsed.kind === "points" ? map.warnings.map((message) => ({ message })) : [],
        executionTimeMs: 0,
        pageApplied,
      } satisfies ExecuteAnswer;
    }
    const endpoint = endpointOf(session, ctx);
    const startedAt = performance.now();
    const socket = await seams.dial(endpoint);
    try {
      const read = await runRead(paged, map, new ModbusSession(socketWire(socket, endpoint)), unitIdOf(map));
      return {
        results: [resultOf(read.fields, pageRows(paged, read.rows, window))],
        warnings: read.warnings.map((message) => ({ message })),
        executionTimeMs: Math.round(performance.now() - startedAt),
        pageApplied,
      } satisfies ExecuteAnswer;
    } finally {
      socket.destroy();
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One agent read, in the legacy provider's order: an estimating plan and a request the reader refuses are refused
 * before anything is sent, then the read runs within its budget, its time the call's deadline less its start, its
 * device requests charged to the run's read allowance the call context hands (`ctx.readAllowance`). A context that
 * hands none is refused before anything is sent by the read's own no-ledger rule, after the row bound.
 */
async function readOnlyExecute(
  seams: ModbusSeams,
  session: ModbusSessionHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  const startedAt = performance.now();
  const statementTimeoutMs = ctx.deadline - Date.now();
  try {
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new ModbusRefusal(NO_ESTIMATE);
    const map = parseRegisterMap(session.registerMap);
    const reading = readModbusAgentStatement(statement, new Set(map.points.map((point) => point.name)));
    if (!reading.ok) throw new ModbusRefusal(reading.message);
    const budget = {
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
      statementTimeoutMs,
      ...(ctx.readAllowance === undefined ? {} : { readAllowance: ctx.readAllowance }),
    };
    const read = await runModbusAgentRead(
      { plan: reading.plan, map, endpoint: endpointOf(session, ctx), unitId: unitIdOf(map), budget, startedAt },
      seams,
    );
    const answer = modbusAgentResult(read, budget);
    return {
      results: [resultOf(answer.fields, answer.rows)],
      warnings: answer.warnings.map((message) => ({ message })),
      executionTimeMs: answer.executionTimeMs,
      pageApplied: false,
    };
  } catch (error) {
    throw toThrown(error);
  }
}

async function execute(
  seams: ModbusSeams,
  session: ModbusSessionHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) {
    return readOnlyExecute(seams, session, request.statement, request.readOnly, ctx);
  }
  // On an agent-mode session a read goes through the read-only execute, paced and counted; the console is neither.
  if (session.agentMode) throw toThrown(new ModbusRefusal(MODBUS_AGENT_WITHHELD.query));
  return editorRead(seams, session, request, ctx);
}

/**
 * The implementation over `seams`, the real dial and one pacer of its own unless a test hands either. Studio's host
 * calls this once, through the package's entry, so the pacer is one per process.
 */
export function modbusProviderImpl(seams: Partial<ModbusSeams> = {}): ProviderImpl<ModbusSessionHandle> {
  const built: ModbusSeams = { dial: seams.dial ?? dialModbus, pacer: seams.pacer ?? new ModbusDevicePacer() };
  return {
    open: (ctx) => open(built, ctx),
    // Nothing is held, so there is nothing to close.
    close: async () => {},
    health: (session, ctx) => health(built, session, ctx),
    console: { execute: (session, request, ctx) => execute(built, session, request, ctx) },
    monitoring: { panel: (session, request) => panel(session, request) },
    objects: {
      tree: async (session, request) => {
        try {
          return treeAnswer(session.registerMap, request);
        } catch (error) {
          throw toThrown(error);
        }
      },
    },
  };
}
