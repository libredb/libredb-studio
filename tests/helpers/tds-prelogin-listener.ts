/**
 * A listener that speaks as much TDS as a SQL Server client needs to reach its TLS handshake and send its login over
 * it, for the SQL Server tunnel TLS identity tests (tests/security/tunnel-tls-identity-mssql.test.ts). It counts what
 * `TlsListener` (tests/helpers/tunnel-tls.ts) counts, so "accepted" means the same thing as for the other engines: the
 * handshake completed and the client then sent application data, its LOGIN7 packet.
 *
 * The exchange, as tedious 20.3.0 drives it with `encrypt: true` (lib/message-io.js `startTls`, TDS before 8.0):
 * - the client sends a PRELOGIN message whose ENCRYPTION option asks for TLS, and the listener answers with a PRELOGIN
 *   response offering it (ENCRYPT_ON); a client that asks for none is closed;
 * - the TLS handshake then travels inside PRELOGIN messages: the client wraps each of its flights in one, and waits for
 *   exactly one message back holding the server's whole next flight, so the listener collects its TLS output and sends
 *   it when the flight is complete, read from the TLS records themselves (ServerHelloDone ends the first flight, the
 *   Finished after ChangeCipherSpec ends the second, an alert ends any), never from a timer;
 * - once the handshake is done, TLS records travel bare on the socket in both directions.
 * tedious caps the handshake at TLS 1.2, so the listener does too; TLS 1.2's flights are the ones read above.
 */
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { TLSSocket } from "node:tls";
import type { Pair } from "./node-transport-fixtures";
import type { TlsListener } from "./tunnel-tls";

/** TDS packet types (MS-TDS 2.2.3.1.1). */
const TDS_TABULAR_RESULT = 0x04;
const TDS_PRELOGIN = 0x12;
/** The end-of-message bit of a TDS packet's status (MS-TDS 2.2.3.1.2). */
const TDS_END_OF_MESSAGE = 0x01;
const TDS_HEADER_BYTES = 8;

/** PRELOGIN option tokens and the encryption values (MS-TDS 2.2.6.5). */
const PRELOGIN_VERSION = 0x00;
const PRELOGIN_ENCRYPTION = 0x01;
const PRELOGIN_TERMINATOR = 0xff;
const ENCRYPT_ON = 0x01;
const ENCRYPT_REQ = 0x03;

/** TLS record content types and the handshake message that ends a TLS 1.2 server's first flight (RFC 5246). */
const TLS_CHANGE_CIPHER_SPEC = 20;
const TLS_ALERT = 21;
const TLS_HANDSHAKE = 22;
const TLS_SERVER_HELLO_DONE = 14;
const TLS_RECORD_HEADER_BYTES = 5;
const TLS_HANDSHAKE_HEADER_BYTES = 4;

/** One TDS message of `type` holding `payload`, in a single packet with the end-of-message bit set. */
function tdsMessage(type: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(TDS_HEADER_BYTES);
  header.writeUInt8(type, 0);
  header.writeUInt8(TDS_END_OF_MESSAGE, 1);
  header.writeUInt16BE(TDS_HEADER_BYTES + payload.length, 2);
  header.writeUInt8(1, 6);
  return Buffer.concat([header, payload]);
}

/** Whether a client's PRELOGIN payload asks for TLS: its ENCRYPTION option is ENCRYPT_ON or ENCRYPT_REQ. */
function preloginAsksForTls(payload: Buffer): boolean {
  let offset = 0;
  while (offset < payload.length && payload[offset] !== PRELOGIN_TERMINATOR) {
    if (payload[offset] === PRELOGIN_ENCRYPTION) {
      const value = payload[payload.readUInt16BE(offset + 1)];
      return value === ENCRYPT_ON || value === ENCRYPT_REQ;
    }
    offset += 5;
  }
  return false;
}

/** A PRELOGIN response naming a server version and offering TLS. */
function preloginResponse(): Buffer {
  const optionTable = 2 * 5 + 1;
  const version = Buffer.from([16, 0, 0x10, 0x00, 0, 0]);
  const table = Buffer.alloc(optionTable);
  table.writeUInt8(PRELOGIN_VERSION, 0);
  table.writeUInt16BE(optionTable, 1);
  table.writeUInt16BE(version.length, 3);
  table.writeUInt8(PRELOGIN_ENCRYPTION, 5);
  table.writeUInt16BE(optionTable + version.length, 6);
  table.writeUInt16BE(1, 8);
  table.writeUInt8(PRELOGIN_TERMINATOR, 10);
  return tdsMessage(TDS_TABULAR_RESULT, Buffer.concat([table, version, Buffer.from([ENCRYPT_ON])]));
}

/**
 * Collects a TLS 1.2 server's output and answers each flight once it is complete: after ServerHelloDone, after the
 * Finished that follows ChangeCipherSpec, or after an alert. `last` is true for the flight that carries the server's
 * Finished: the handshake is over once it is sent, and every later record travels bare.
 */
function flightCollector(send: (flight: Buffer, last: boolean) => void): (output: Buffer) => void {
  let pending = Buffer.alloc(0);
  let complete = 0;
  let handshake = Buffer.alloc(0);
  let changedCipher = false;
  return (output) => {
    pending = Buffer.concat([pending, output]);
    let offset = complete;
    let flightEnds = false;
    let last = false;
    while (pending.length - offset >= TLS_RECORD_HEADER_BYTES) {
      const length = pending.readUInt16BE(offset + 3);
      const end = offset + TLS_RECORD_HEADER_BYTES + length;
      if (pending.length < end) break;
      const type = pending[offset];
      if (type === TLS_ALERT) flightEnds = true;
      if (type === TLS_CHANGE_CIPHER_SPEC) changedCipher = true;
      else if (type === TLS_HANDSHAKE && changedCipher) {
        flightEnds = true;
        last = true;
      } else if (type === TLS_HANDSHAKE) {
        handshake = Buffer.concat([handshake, pending.subarray(offset + TLS_RECORD_HEADER_BYTES, end)]);
        while (handshake.length >= TLS_HANDSHAKE_HEADER_BYTES) {
          const messageEnd = TLS_HANDSHAKE_HEADER_BYTES + handshake.readUIntBE(1, 3);
          if (handshake.length < messageEnd) break;
          if (handshake[0] === TLS_SERVER_HELLO_DONE) flightEnds = true;
          handshake = handshake.subarray(messageEnd);
        }
      }
      offset = end;
    }
    complete = offset;
    if (!flightEnds) return;
    send(pending.subarray(0, complete), last);
    pending = pending.subarray(complete);
    complete = 0;
  };
}

/** A SQL Server stand-in on 127.0.0.1 presenting `leaf` once a client's PRELOGIN asked for TLS. */
export function tdsPreloginListener(options: { readonly leaf: Pair }): Promise<TlsListener> {
  let accepted = 0;
  let tlsRequests = 0;
  let applicationData = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((raw) => {
    accepted += 1;
    sockets.add(raw);
    raw.on("close", () => sockets.delete(raw));
    raw.on("error", () => {});
    let phase: "prelogin" | "handshake" | "bare" = "prelogin";
    let received = Buffer.alloc(0);
    let message = Buffer.alloc(0);
    // The TLS socket's encrypted side: what the client sent is pushed in, what the server writes goes out by phase.
    const toClient = flightCollector((flight, last) => {
      raw.write(tdsMessage(TDS_PRELOGIN, flight));
      if (last) phase = "bare";
    });
    const encrypted = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        if (phase === "bare") raw.write(chunk);
        else toClient(chunk);
        done();
      },
    });
    const secure = new TLSSocket(encrypted as unknown as Socket, {
      isServer: true,
      cert: options.leaf.cert,
      key: options.leaf.key,
      maxVersion: "TLSv1.2",
    });
    secure.on("error", () => raw.destroy());
    secure.once("data", () => {
      applicationData += 1;
      secure.destroy();
      raw.destroy();
    });
    raw.on("data", (chunk: Buffer) => {
      if (phase === "bare") {
        encrypted.push(chunk);
        return;
      }
      received = Buffer.concat([received, chunk]);
      while (received.length >= TDS_HEADER_BYTES && received.length >= received.readUInt16BE(2)) {
        const length = received.readUInt16BE(2);
        if (length < TDS_HEADER_BYTES) {
          // A packet shorter than its own header is not TDS: closed, so the loop below always moves on.
          raw.destroy(
            new Error(`a TDS packet declared ${length} bytes, fewer than its ${TDS_HEADER_BYTES}-byte header`),
          );
          return;
        }
        const status = received[1];
        message = Buffer.concat([message, received.subarray(TDS_HEADER_BYTES, length)]);
        received = received.subarray(length);
        if ((status & TDS_END_OF_MESSAGE) === 0) continue;
        const payload = message;
        message = Buffer.alloc(0);
        if (phase === "prelogin") {
          if (!preloginAsksForTls(payload)) {
            raw.destroy();
            return;
          }
          tlsRequests += 1;
          phase = "handshake";
          raw.write(preloginResponse());
        } else {
          encrypted.push(payload);
        }
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        accepted: () => accepted,
        tlsRequests: () => tlsRequests,
        applicationData: () => applicationData,
        close: async () => {
          for (const socket of sockets) socket.destroy();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}
