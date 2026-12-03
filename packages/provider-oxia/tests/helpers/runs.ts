/**
 * The run table of the package's captures and its player over the served record: what each capture under
 * tests/fixtures/oxia/ ran against a live compose fixture, as Studio's live harness (its
 * tests/live/oxia-live-support.ts, which stays in Studio until the live scripts move into the package) wrote it, so
 * the replay test plays the same run through the record and the real adapter over the recorded wire and compares what
 * it answers with what the server answered.
 *
 * A provider run opens the served record on the fixture's connection and runs its calls; an adapter run reads the
 * gRPC client alone (the auth, TLS and health families). A run the record cannot serve yet names why it is held
 * (`held`), and the replay leaves its capture out: the object-surface conformance run is Studio's own check, run
 * against the served package once Studio serves it.
 */
import type { KeyScanAnswer } from "@libredb/provider-sdk/calls";
import type { OxiaCallOptions, OxiaClient, OxiaSnapshot } from "../../src/client";
import { OXIA_KEY_SCAN_DEFAULT_COUNT } from "../../src/constants";
import { createGrpcOxiaClient, type OxiaWireTransport } from "../../src/grpc-client";
import * as realWire from "../../src/wire";
import { oxiaInput } from "./connection";
import { type Opening, type ServedProvider, served, servedProvider } from "./served";

export type OxiaCaptureSet = "0.16.10" | "0.17.1" | "0.16.10-natural" | "0.16.10-natural-blind" | "0.16.10-auth";

export interface OxiaFixture {
  readonly set: OxiaCaptureSet;
  /** "127.0.0.1:6648": the address the fixture publishes on the host. */
  readonly target: string;
}

export const OXIA_FIXTURES: readonly OxiaFixture[] = [
  { set: "0.16.10", target: "127.0.0.1:6648" },
  { set: "0.17.1", target: "127.0.0.1:6668" },
  { set: "0.16.10-natural", target: "127.0.0.1:6658" },
  { set: "0.16.10-natural-blind", target: "127.0.0.1:6659" },
  { set: "0.16.10-auth", target: "127.0.0.1:6678" },
];

/** The token files of the auth fixture's volume, by the name a run asks for. */
export const OXIA_TOKEN_FILES = [
  "token.jwt",
  "token-expired.jwt",
  "token-bad-signature.jwt",
  "token-bad-audience.jwt",
  "token-bad-issuer.jwt",
] as const;
type OxiaTokenFile = (typeof OXIA_TOKEN_FILES)[number];

/** What a run needs besides the fixture: the auth fixture's CAs and tokens. */
export interface OxiaRunMaterial {
  readonly ca: string;
  readonly otherCa: string;
  readonly tokens: Readonly<Record<string, string>>;
}

/** A connection as the connection helper reads one: its fields by name, `ssl` for the SSL / TLS panel. */
type Connection = Readonly<Record<string, unknown>>;

interface RunBase {
  /** The capture's file name without ".json". */
  readonly name: string;
  readonly sets: readonly OxiaCaptureSet[];
  connection(fixture: OxiaFixture, material: OxiaRunMaterial): Connection;
}

/** A run through the served record. */
export interface OxiaProviderRun extends RunBase {
  readonly kind: "provider";
  run(provider: ServedProvider): Promise<unknown>;
}

/** A run on the adapter alone. */
export interface OxiaAdapterRun extends RunBase {
  readonly kind: "adapter";
  run(client: OxiaClient, call: () => OxiaCallOptions): Promise<unknown>;
}

/** A run the record does not serve in this package yet, and why. */
export interface OxiaHeldRun extends RunBase {
  readonly kind: "held";
  readonly held: string;
}

export type OxiaRun = OxiaProviderRun | OxiaAdapterRun | OxiaHeldRun;

const H = "0.16.10";
const S = "0.17.1";
const N = "0.16.10-natural";
const B = "0.16.10-natural-blind";
const A = "0.16.10-auth";

const PLAY_TIMEOUT_MS = 30_000;
/** The length from which bytes of one repeated value are summarised as { $filled }, as tests/helpers/wire.ts writes them. */
const FILLED_FROM = 65_536;

const CONFORMANCE_HELD =
  "Studio's object-surface conformance check, which runs against the served package once Studio serves it";

function endpoint(target: string): { readonly host: string; readonly port: number } {
  const colon = target.lastIndexOf(":");
  return { host: target.slice(0, colon), port: Number(target.slice(colon + 1)) };
}

/** A plaintext connection to the fixture's own address. */
function plain(fixture: OxiaFixture): Connection {
  return endpoint(fixture.target);
}

function token(material: OxiaRunMaterial, file: OxiaTokenFile): string {
  const value = material.tokens[file];
  if (value === undefined) throw new Error(`runs: the material holds no ${file}`);
  return value;
}

/**
 * The auth fixture over TLS: `host` (localhost unless named), `verify-full` against `ca`, the token file if any, and
 * `dataServers` when the run dials another name than the one the fixture advertises (R27).
 */
function secured(
  fixture: OxiaFixture,
  material: OxiaRunMaterial,
  options: {
    readonly host?: string;
    readonly ca?: "ca" | "otherCa";
    readonly tokenFile?: OxiaTokenFile;
    readonly dataServers?: string;
  },
): Connection {
  return {
    host: options.host ?? "localhost",
    port: endpoint(fixture.target).port,
    ssl: { mode: "verify-full", caCert: material[options.ca ?? "ca"] },
    ...(options.tokenFile === undefined ? {} : { password: token(material, options.tokenFile) }),
    ...(options.dataServers === undefined ? {} : { dataServers: options.dataServers }),
  };
}

/** The default connection of a set: plaintext, or for the auth fixture TLS with the good token. */
function fixtureConnection(fixture: OxiaFixture, material: OxiaRunMaterial): Connection {
  return fixture.set === A ? secured(fixture, material, { tokenFile: "token.jwt" }) : plain(fixture);
}

/** The snapshot without its read time, which differs between two plays. */
function snapshotFacts(snapshot: OxiaSnapshot): unknown {
  return {
    namespace: snapshot.namespace,
    shards: snapshot.shards.map((shard) => ({
      id: shard.id,
      minHash: shard.minHash,
      maxHash: shard.maxHash,
      leader: shard.leader.address,
      bootstrap: shard.leader.bootstrap,
    })),
  };
}

/** The most pages one walk of a run reads before it is a defect of the walk. */
const MAX_PAGES = 1_000;

/** Pages of the Keys panel from the start until the walk ends, or `limit` pages. */
async function keyPages(
  provider: ServedProvider,
  options: { readonly count: number; readonly pattern?: string; readonly limit?: number },
): Promise<KeyScanAnswer[]> {
  const pages: KeyScanAnswer[] = [];
  let cursor = "0";
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page resumes from the previous page's cursor.
    const page = await provider.scanKeysPage({
      cursor,
      count: options.count,
      ...(options.pattern === undefined ? {} : { pattern: options.pattern }),
    });
    pages.push(page);
    cursor = page.cursor;
    if (pages.length >= MAX_PAGES) throw new Error("runs: a walk did not end within its page bound");
  } while (cursor !== "0" && (options.limit === undefined || pages.length < options.limit));
  return pages;
}

function providerRun(
  name: string,
  sets: readonly OxiaCaptureSet[],
  run: (provider: ServedProvider) => Promise<unknown>,
  connection: (fixture: OxiaFixture, material: OxiaRunMaterial) => Connection = fixtureConnection,
): OxiaProviderRun {
  return { kind: "provider", name, sets, connection, run };
}

function adapterRun(
  name: string,
  sets: readonly OxiaCaptureSet[],
  connection: (fixture: OxiaFixture, material: OxiaRunMaterial) => Connection,
  run: (client: OxiaClient, call: () => OxiaCallOptions) => Promise<unknown>,
): OxiaAdapterRun {
  return { kind: "adapter", name, sets, connection, run };
}

function heldRun(name: string, sets: readonly OxiaCaptureSet[], held: string): OxiaHeldRun {
  return { kind: "held", name, sets, connection: fixtureConnection, held };
}

/** The console text of every console run, so a test can hold that each one parses. */
export const OXIA_RUN_COMMANDS: Readonly<Record<string, string>> = {
  "list-prefix-admin": "list --prefix /admin/",
  "list-root-level": "list -s / -e //",
  "list-children-a-b": "list -s /a/b/ -e /a/b//",
  "list-children-trail": "list -s /trail/ -e /trail//",
  "get-json": "get /values/json",
  "get-json-int64": "get /values/json-int64",
  "get-text-utf8": "get /values/text-utf8",
  "get-text-c0": "get /values/text-c0",
  "get-binary": "get /values/binary-non-utf8",
  "get-protobuf-like": "get /values/protobuf-like",
  "get-empty": "get /values/empty",
  "get-text-100KiB": "get /values/text-100KiB",
  "get-binary-hex": "get --hex /values/binary-non-utf8",
  "get-floor": "get -t floor /a/b",
  "get-ceiling": "get -t ceiling /a/b",
  "get-lower": "get -t lower /a/b",
  "get-higher": "get -t higher /a/b",
  "get-miss": "get /no/such/key",
  "get-partition-key": "get -p tenant-a /pk/tenant-a/1",
  "get-over-cap": "get /values/over-cap",
  "range-scan-budget": "range-scan -s /values/p -e /values/q",
  "range-scan-over-cap": "range-scan -s /values/o -e /values/p",
};

const command = (name: string): string => OXIA_RUN_COMMANDS[name] as string;

/** A console run: the one command, as the editor takes it. */
function consoleRun(name: string, sets: readonly OxiaCaptureSet[]): OxiaProviderRun {
  return providerRun(name, sets, (provider) => provider.query(command(name)));
}

/** The auth table's runs: health, then the snapshot, each outcome kept. */
function authRun(name: string, file?: OxiaTokenFile): OxiaAdapterRun {
  return adapterRun(
    name,
    [A],
    (fixture, material) => secured(fixture, material, file === undefined ? {} : { tokenFile: file }),
    async (client, call) => ({
      health: await outcome(client.health(call())),
      snapshot: await outcome(client.getSnapshot(call()).then(snapshotFacts)),
    }),
  );
}

/** A TLS run: one snapshot read over the connection. */
function tlsRun(
  name: string,
  options: { readonly host?: string; readonly ca: "ca" | "otherCa"; readonly dataServers?: string },
): OxiaAdapterRun {
  return adapterRun(
    name,
    [A],
    (fixture, material) => secured(fixture, material, { ...options, tokenFile: "token.jwt" }),
    async (client, call) => snapshotFacts(await client.getSnapshot(call())),
  );
}

export const OXIA_RUNS: readonly OxiaRun[] = [
  providerRun("assignments-default", [H, S, N, B], async () => "connected"),
  providerRun(
    "assignments-unknown-namespace",
    [H, S],
    async () => "connected",
    (fixture) => ({ ...endpoint(fixture.target), database: "no-such-namespace" }),
  ),
  providerRun("probe-order", [H, S, N, B], (provider) => provider.readObjectSource(["0"], "shard")),
  providerRun("probe-empty-namespace", [A], (provider) => provider.readObjectSource(["0"], "shard")),
  adapterRun("health-serving", [H, S, N, B, A], fixtureConnection, (client, call) => client.health(call())),
  heldRun("conformance", [H], CONFORMANCE_HELD),
  providerRun("list-first-pages", [H], (provider) => keyPages(provider, { count: 500, limit: 3 })),
  providerRun("list-full-walk", [S, N, B], (provider) => keyPages(provider, { count: 50 })),
  providerRun("list-prefix-admin", [H, S], async (provider) => ({
    pages: await keyPages(provider, { count: OXIA_KEY_SCAN_DEFAULT_COUNT, pattern: "/admin/" }),
    query: await provider.query(command("list-prefix-admin")),
  })),
  consoleRun("list-root-level", [H, N]),
  consoleRun("list-children-a-b", [H, N]),
  consoleRun("list-children-trail", [H, N]),
  providerRun("list-nul-keys", [H, N], (provider) =>
    keyPages(provider, { count: OXIA_KEY_SCAN_DEFAULT_COUNT, pattern: "/nul/" }),
  ),
  ...[
    "get-json",
    "get-json-int64",
    "get-text-utf8",
    "get-text-c0",
    "get-binary",
    "get-protobuf-like",
    "get-empty",
    "get-text-100KiB",
  ].map((name) => consoleRun(name, [H, S])),
  consoleRun("get-binary-hex", [H]),
  ...["get-floor", "get-ceiling", "get-lower", "get-higher"].map((name) => consoleRun(name, [H, N])),
  consoleRun("get-miss", [H]),
  consoleRun("get-partition-key", [H]),
  consoleRun("get-over-cap", [H, S]),
  consoleRun("range-scan-budget", [H, S]),
  consoleRun("range-scan-over-cap", [H, S]),
  authRun("auth-no-token"),
  authRun("auth-good-token", "token.jwt"),
  authRun("auth-bad-signature", "token-bad-signature.jwt"),
  authRun("auth-bad-audience", "token-bad-audience.jwt"),
  authRun("auth-bad-issuer", "token-bad-issuer.jwt"),
  authRun("auth-expired", "token-expired.jwt"),
  tlsRun("tls-right-ca", { ca: "ca" }),
  tlsRun("tls-unrelated-ca", { ca: "otherCa" }),
  // Dialled by IP, the cluster advertising localhost:6678: a user dialling a cluster by IP lists it (R27).
  tlsRun("tls-ip-target", { host: "127.0.0.1", ca: "ca", dataServers: "localhost:6678" }),
];

/** The members of a failure a summary keeps: its class, its sentence and the Oxia classification when it has one. */
interface FailureFacts {
  readonly name?: unknown;
  readonly message?: unknown;
  readonly category?: unknown;
  readonly authCause?: unknown;
  readonly tlsFailure?: unknown;
}

/** Bytes as tests/helpers/wire.ts writes them, object keys sorted, and every `executionTime` member dropped. */
function stable(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    const first = value[0] as number;
    return value.length >= FILLED_FROM && value.every((byte) => byte === first)
      ? { $filled: { byte: first, length: value.length } }
      : { $bytes: Buffer.from(value).toString("base64") };
  }
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(fields)
        .filter((key) => key !== "executionTime" && fields[key] !== undefined)
        .sort()
        .map((key) => [key, stable(fields[key])]),
    );
  }
  return value;
}

function failure(error: unknown): unknown {
  const facts = (error ?? {}) as FailureFacts;
  const fields: Record<string, unknown> = {
    name: error instanceof Error ? error.name : typeof error,
    message: error instanceof Error ? error.message : String(error),
  };
  for (const key of ["category", "authCause", "tlsFailure"] as const)
    if (facts[key] !== undefined) fields[key] = facts[key];
  return stable(fields);
}

/** `{ ok: value }` or `{ error: { name, message, category?, authCause?, tlsFailure? } }`. */
async function outcome(work: Promise<unknown>): Promise<unknown> {
  try {
    return { ok: stable(await work) };
  } catch (error) {
    return { error: failure(error) };
  }
}

function freshCall(): OxiaCallOptions {
  return { signal: new AbortController().signal, deadline: Date.now() + PLAY_TIMEOUT_MS };
}

/** The open of `connection`, each call 30 s long. */
function openingOf(connection: Connection): Opening {
  const { ssl, ...fields } = connection as Connection & { readonly ssl?: Opening["tls"] };
  return {
    connection: fields as Record<string, string | number | boolean>,
    ...(ssl === undefined ? {} : { tls: ssl }),
    queryTimeout: PLAY_TIMEOUT_MS,
  };
}

/**
 * Plays one run over a transport and answers its summary: the value or the failure, with nothing that changes between
 * two plays. A held run is refused: the replay leaves its capture out.
 */
export async function playOxiaRun(
  run: OxiaRun,
  fixture: OxiaFixture,
  material: OxiaRunMaterial,
  transport: OxiaWireTransport,
): Promise<unknown> {
  if (run.kind === "held") throw new Error(`runs: ${run.name} is held: ${run.held}`);
  const connection = run.connection(fixture, material);
  let summary: unknown;
  if (run.kind === "provider") {
    const provider = servedProvider(openingOf(connection), served({ transport }));
    summary = await outcome(provider.connect().then(() => run.run(provider)));
    await provider.disconnect();
  } else {
    const client = createGrpcOxiaClient(realWire.buildOxiaConnectionOptions(oxiaInput(connection)), transport);
    try {
      summary = await outcome(run.run(client, freshCall));
    } finally {
      client.close();
    }
  }
  const text = JSON.stringify(summary);
  for (const value of Object.values(material.tokens))
    if (text.includes(value)) throw new Error(`runs: the summary of ${run.name} holds a token`);
  return summary;
}
