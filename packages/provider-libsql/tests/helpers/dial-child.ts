/**
 * The child a runtime test runs: it opens the package's own implementation on each case its argument lists, under the
 * runtime that runs it (a Bun child and one Node child per listed binary), and prints one JSON line of outcomes. The
 * test bundles this file with Bun.build, so the child needs no TypeScript loader and reads no workspace link.
 *
 * Each case names a stand-in egress service, in place of Studio's, whose rule Studio's own tests hold:
 * - `loopback`: every host is resolved by the runtime's own lookup;
 * - `pinned`: the literal 169.254.169.254 is refused by a throw, as Studio's service refuses a literal before any
 *   socket; `pinned.test` is answered with 127.0.0.1, a name no resolver knows, so a dial that reaches the listener by
 *   it dialled the lookup's answer; any other name is refused through the lookup's callback, as Studio's checked
 *   lookup refuses an answer; and a name under `.invalid`, which no resolver answers (RFC 6761), gets a lookup that
 *   fails at once as `dns.lookup` fails for such a name, so the case never waits on a resolver slow to say so.
 */
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { envReader, type OpenContext, type TlsSettings } from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { libsqlProviderImpl } from "../../src/provider";

/** One open a case makes. */
export interface DialCase {
  readonly name: string;
  readonly host?: string;
  readonly port?: number;
  /** A typed `libsql://` URL, dialled in place of the host and port fields. */
  readonly connectionString?: string;
  readonly egress: "loopback" | "pinned";
  readonly tls?: TlsSettings["mode"];
  readonly tunnelFarEnd?: { readonly host: string; readonly port: number };
}

/** What one open came to: admitted, or refused with the record's kind, the error's name and its message. */
export interface DialOutcome {
  readonly ok: boolean;
  readonly kind?: string;
  readonly errorName?: string;
  readonly message?: string;
}

function standInRefusal(message: string): Error {
  return Object.assign(new Error(message), { name: "StandInRefusal" });
}

const loopback = (): LookupFunction => dnsLookup as unknown as LookupFunction;

/**
 * As `dns.lookup` fails for a name no resolver knows: `getaddrinfo ENOTFOUND <name>`, with the `code`, `syscall` and
 * `hostname` Node sets on it (its `errno` is the platform's number, which nothing here reads).
 */
const notFound = ((hostname: string, _options: unknown, callback: (...args: unknown[]) => void) =>
  callback(
    Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
      hostname,
    }),
    "",
    0,
  )) as unknown as LookupFunction;

function pinned(host: string): LookupFunction {
  if (host === "169.254.169.254") throw standInRefusal(`refused the literal ${host}`);
  if (host.endsWith(".invalid")) return notFound;
  return ((hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (hostname !== "pinned.test") callback(standInRefusal(`refused the answer for ${hostname}`), "", 0);
    else if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
    else callback(null, "127.0.0.1", 4);
  }) as unknown as LookupFunction;
}

async function run(one: DialCase): Promise<DialOutcome> {
  const impl = libsqlProviderImpl();
  const ctx: OpenContext = {
    deadline: Date.now() + 10_000,
    signal: AbortSignal.timeout(10_000),
    env: envReader([], () => undefined),
    socketEgress: { lookup: one.egress === "loopback" ? loopback : pinned },
    engine: "libsql",
    connectionId: `dial-${one.name}`,
    connection: {
      ...(one.host === undefined ? {} : { host: one.host }),
      ...(one.port === undefined ? {} : { port: one.port }),
      ...(one.connectionString === undefined ? {} : { connectionString: one.connectionString }),
    },
    ...(one.tls === undefined ? {} : { tls: { mode: one.tls } }),
    ...(one.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: one.tunnelFarEnd }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: {
      readOnly: false,
      sendsStatements: true,
      allowExternalFileAccess: false,
      refuseWrites: false,
      managed: false,
      literalSeedFile: false,
    },
  };
  try {
    const { handle } = await impl.open(ctx);
    await impl.close(handle, ctx);
    return { ok: true };
  } catch (error) {
    const failure = error as Error;
    const record = Object.getOwnPropertyDescriptor(failure, PROVIDER_ERROR_KEY)?.value as { kind?: string } | undefined;
    return {
      ok: false,
      ...(record?.kind === undefined ? {} : { kind: record.kind }),
      errorName: failure.name,
      message: failure.message,
    };
  }
}

const cases = JSON.parse(process.argv[2] ?? "[]") as DialCase[];
const outcomes: Record<string, DialOutcome> = {};
for (const one of cases) {
  // oxlint-disable-next-line no-await-in-loop -- one open at a time, so each outcome is its own.
  outcomes[one.name] = await run(one);
}
const runtime = typeof Bun === "undefined" ? process.version : `bun ${Bun.version}`;
process.stdout.write(`${JSON.stringify({ runtime, outcomes })}\n`);
process.exit(0);
