/**
 * The TCP port of a named SQL Server instance, read from the server's SQL Server Browser before the session dials.
 *
 * tedious resolves a named instance itself when it is handed `instanceName` and no port, but its request resolves the
 * host with `dns.lookup`, outside the egress service every other socket of the session dials through. So the package
 * asks the Browser itself and hands tedious the port it answered, never the instance name.
 *
 * THE REQUEST. One CLNT_UCAST_INST message of the SQL Server Resolution Protocol ([MS-SQLR] 2.2.4): the byte `0x04`,
 * the instance name and a terminating zero byte, sent to UDP port 1434 of the host. The Browser answers with one
 * SVR_RESP message ([MS-SQLR] 2.2.5): the byte `0x05`, the length of the data as two little-endian bytes, and the data,
 * `;`-separated name and value pairs per instance, `;;` between instances (`ServerName;S;InstanceName;I;...;tcp;1433;;`).
 * The port is the `tcp` value of the instance whose `InstanceName` equals the one asked for, compared without case,
 * as SQL Server compares instance names. A request with no answer is sent again, `INSTANCE_LOOKUP_ATTEMPTS` times in
 * all, each attempt waiting `INSTANCE_LOOKUP_ATTEMPT_MS`, the counts tedious's own lookup uses; the caller's signal ends
 * every wait at once.
 *
 * THE ADDRESS COMES FROM THE SERVICE. The host is resolved once through the lookup the open's egress service answers,
 * in the single-answer form a socket calls a lookup in (`lookup(host, {}, callback)`), and the datagram goes to the
 * literal it answered from a socket with no lookup of its own: a UDP socket handed a lookup calls it for its implicit
 * bind address as well (the SNMP package measured `0.0.0.0` asked first on Node 24 and Bun 1.4), which core's rule
 * refuses with the private block on. A refusal of the service reaches the caller as the very object it raised.
 *
 * The failures keep tedious's own words, which the legacy provider's connect reported: no answer is "Failed to get
 * response from SQL Server Browser on <host>", and an answer that names no port for the instance is "Port for
 * <instance> not found in <host>".
 */
import { createSocket } from "node:dgram";
import { isIP, type LookupFunction } from "node:net";
import { ConnectionError } from "./errors";

/** The SQL Server Browser's UDP port. */
export const SQL_BROWSER_PORT = 1434;

/** The SSRP message that asks one instance's endpoints ([MS-SQLR] 2.2.4, CLNT_UCAST_INST). */
const CLNT_UCAST_INST = 0x04;

/** The first byte of the Browser's answer ([MS-SQLR] 2.2.5, SVR_RESP). */
const SVR_RESP = 0x05;

/** The answer's header: the message byte and the data's two-byte little-endian length. */
const SVR_RESP_HEADER_BYTES = 3;

/** How long one attempt waits for the Browser's answer, as tedious's own lookup waits. */
const INSTANCE_LOOKUP_ATTEMPT_MS = 2_000;

/** How many times the request is sent before the lookup gives up, as tedious's own lookup sends it. */
export const INSTANCE_LOOKUP_ATTEMPTS = 4;

/** What one lookup is given. */
export interface InstancePortRequest {
  /** The host the session dials, as the connection names it. */
  readonly host: string;
  readonly instanceName: string;
  /** The lookup source of the open's egress service, its refusals recorded by the caller. */
  readonly lookupOf: (host: string) => LookupFunction;
  /** Ends every wait of the lookup. */
  readonly signal: AbortSignal;
  /** The Browser's port: `SQL_BROWSER_PORT` but for a test's local responder. */
  readonly browserPort?: number;
  /** How long one attempt waits: `INSTANCE_LOOKUP_ATTEMPT_MS` but for a test. */
  readonly attemptMs?: number;
}

/** The CLNT_UCAST_INST request for `instanceName`. */
export function instanceRequest(instanceName: string): Buffer {
  return Buffer.concat([Buffer.from([CLNT_UCAST_INST]), Buffer.from(instanceName, "latin1"), Buffer.from([0])]);
}

/**
 * The TCP port an SVR_RESP message names for `instanceName`, or undefined where it names none.
 *
 * @throws {ConnectionError} When the message is not an SVR_RESP message of the length it states.
 */
function readInstancePort(message: Buffer, instanceName: string, host: string): number | undefined {
  const size = message.length >= SVR_RESP_HEADER_BYTES ? message.readUInt16LE(1) : -1;
  if (message[0] !== SVR_RESP || message.length !== SVR_RESP_HEADER_BYTES + size) {
    throw new ConnectionError(`SQL Server Browser on ${host} answered something that is not a server response`);
  }
  const data = message.toString("latin1", SVR_RESP_HEADER_BYTES);
  for (const instance of data.split(";;")) {
    const parts = instance.split(";");
    const pairs = new Map<string, string>();
    for (let index = 0; index + 1 < parts.length; index += 2) pairs.set(parts[index], parts[index + 1]);
    if (pairs.get("InstanceName")?.toUpperCase() !== instanceName.toUpperCase()) continue;
    const tcp = pairs.get("tcp");
    if (tcp === undefined || !/^\d{1,5}$/.test(tcp)) return undefined;
    const port = Number(tcp);
    return port >= 1 && port <= 65_535 ? port : undefined;
  }
  return undefined;
}

/**
 * The one address the egress service answers for `host`, its brackets stripped.
 *
 * @throws The service's own refusal, as the very object, whether `lookupOf` throws it or its lookup hands it back, and
 *   the resolver's own error for a name it cannot answer.
 * @throws {Error} When the service answers something that is not an address literal of the family it names, a defect
 *   of the service, never guessed at.
 */
async function serviceAddress(
  host: string,
  lookupOf: (host: string) => LookupFunction,
): Promise<{ address: string; family: 4 | 6 }> {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const lookup = lookupOf(bare);
  const { address, family } = await new Promise<{ address: unknown; family: unknown }>((resolve, reject) => {
    lookup(bare, {}, (error, answered, answeredFamily) => {
      if (error) {
        reject(error);
        return;
      }
      resolve({ address: answered, family: answeredFamily });
    });
  });
  if (typeof address !== "string" || (family !== 4 && family !== 6) || isIP(address) !== family) {
    throw new Error(
      "The call's egress service answered a lookup with something that is not an IPv4 or IPv6 address literal of the family it named, which is a defect of the service: nothing was sent.",
    );
  }
  return { address, family };
}

/** The first datagram `socket` receives within `ms`, or undefined when none arrives; the signal rejects. */
function nextMessage(
  socket: ReturnType<typeof createSocket>,
  ms: number,
  signal: AbortSignal,
): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      socket.removeListener("message", onMessage);
      socket.removeListener("error", onError);
    };
    const onMessage = (message: Buffer) => {
      finish();
      resolve(message);
    };
    const onError = (error: Error) => {
      finish();
      reject(error);
    };
    const onAbort = () => {
      finish();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      finish();
      resolve(undefined);
    }, ms);
    socket.on("message", onMessage);
    socket.on("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The TCP port the SQL Browser on `request.host` answers for `request.instanceName`.
 *
 * @throws {ConnectionError} In tedious's words, when no answer arrives or the answer names no port for the instance.
 * @throws The egress service's refusal, as the very object, and the resolver's own error for a name it cannot answer.
 */
export async function resolveInstancePort(request: InstancePortRequest): Promise<number> {
  const { host, instanceName, signal } = request;
  signal.throwIfAborted();
  const { address, family } = await serviceAddress(host, request.lookupOf);
  const socket = createSocket(family === 6 ? "udp6" : "udp4");
  try {
    const message = instanceRequest(instanceName);
    const port = request.browserPort ?? SQL_BROWSER_PORT;
    for (let attempt = 0; attempt < INSTANCE_LOOKUP_ATTEMPTS; attempt++) {
      const answer = nextMessage(socket, request.attemptMs ?? INSTANCE_LOOKUP_ATTEMPT_MS, signal);
      socket.send(message, port, address);
      // oxlint-disable-next-line no-await-in-loop -- one request at a time: the next is sent only when this one went unanswered.
      const received = await answer;
      if (received === undefined) continue;
      const found = readInstancePort(received, instanceName, host);
      if (found === undefined) throw new ConnectionError(`Port for ${instanceName} not found in ${host}`);
      return found;
    }
    throw new ConnectionError(`Failed to get response from SQL Server Browser on ${host}`);
  } finally {
    socket.close();
  }
}
