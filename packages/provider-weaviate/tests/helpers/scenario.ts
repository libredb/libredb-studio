/**
 * What the integration replay needs (#1566 spec 7.3): the connection a scenario of scenarios.ts opens, the record's
 * calls it makes, how an outcome is written down, and a transport that answers from what a live server answered.
 *
 * An outcome keeps what the user is shown: a result's fields, rows, count and warnings, a surface call's value, or a
 * failure's contract kind and message. The captures were written by the legacy provider, which named each failure by
 * its Studio class; `LEGACY_ERROR_KINDS` maps each such name to the kind the package raises it as, so a recorded
 * outcome is compared as the host now reads it. The run time is dropped, since it differs on every run.
 */
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import { RequestRefusal } from "@libredb/provider-sdk/console";
import type { TextRequest, TextResponse, TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import type { TransportFailureKind } from "@libredb/provider-sdk/net";
import { WeaviateFailure } from "../../src/errors";
import { WeaviateTransportFailure } from "../../src/transport-failures";
import { WEAVIATE_SERVICES, type WeaviateCredential, type WeaviateScenario, type WeaviateStep } from "./scenarios";
import { refusalOf, type ServedProvider } from "./served";

/** The credential values a scenario's connection carries: stand-ins made at run time, since the record holds no key. */
export interface WeaviateSecrets {
  readonly root: string;
  readonly reader: string;
  readonly wrong: string;
  /** A PEM stand-in for the CA weaviate-tls's certificate chains to; a replay never verifies it. */
  readonly ca: string;
}

export function replaySecrets(): WeaviateSecrets {
  return {
    root: crypto.randomUUID(),
    reader: crypto.randomUUID(),
    wrong: crypto.randomUUID(),
    ca: `-----BEGIN CERTIFICATE-----\n${crypto.randomUUID()}\n-----END CERTIFICATE-----\n`,
  };
}

function keyOf(credential: WeaviateCredential, secrets: WeaviateSecrets): string | undefined {
  return credential === "none" ? undefined : secrets[credential];
}

/** The connection a scenario opens, as the record's open is handed it: its fields, its TLS and its seed. */
export function scenarioOpening(
  scenario: WeaviateScenario,
  secrets: WeaviateSecrets,
): {
  readonly connection: Readonly<Record<string, string | number>>;
  readonly tls?: TlsSettings;
  readonly seed: boolean;
} {
  const service = WEAVIATE_SERVICES[scenario.service];
  const password = keyOf(scenario.credential, secrets);
  const tls: TlsSettings | undefined =
    scenario.ssl === "verify-ca"
      ? { mode: "verify-ca", caCert: secrets.ca }
      : scenario.ssl === "disable"
        ? { mode: "disable" }
        : undefined;
  return {
    connection: { host: "127.0.0.1", port: service.port, ...(password === undefined ? {} : { password }) },
    ...(tls === undefined ? {} : { tls }),
    seed: scenario.readOnly === true,
  };
}

/** One request as the provider put it on the wire, and what came back: an answer, or the error the transport threw. */
export interface WeaviateExchange {
  readonly method: "GET" | "POST";
  /** The path and query, without the origin. */
  readonly path: string;
  readonly body: string | null;
  readonly answer: TextResponse | null;
  readonly thrown: { readonly kind: TransportFailureKind; readonly message: string } | null;
}

export type WeaviateOutcome =
  | { readonly step: string; readonly value: unknown }
  | { readonly step: string; readonly error: { readonly name: string; readonly message: string } };

/** A failure as the host reads it: its contract kind and its message. */
export type ReplayedOutcome =
  | { readonly step: string; readonly value: unknown }
  | { readonly step: string; readonly error: { readonly kind: string; readonly message: string } };

/**
 * The contract kind the package raises each legacy class the captures name as: D4 of the move's plan. A console
 * refusal and a request refusal are the query kind, as their Studio classes extended Studio's query error.
 */
const LEGACY_ERROR_KINDS: Readonly<Record<string, string>> = Object.freeze({
  AuthenticationError: "authentication",
  ConnectionError: "connection",
  ConsoleRefusal: "query",
  DatabaseConfigError: "config",
  QueryError: "query",
  RequestRefusal: "query",
  TimeoutError: "timeout",
});

/** A recorded outcome as the host now reads it: a failure's class name read as its contract kind. */
export function asReplayed(outcome: WeaviateOutcome): ReplayedOutcome {
  if (!("error" in outcome)) return outcome;
  const kind = LEGACY_ERROR_KINDS[outcome.error.name];
  if (kind === undefined) throw new Error(`no kind is recorded for the legacy class ${outcome.error.name}`);
  return { step: outcome.step, error: { kind, message: outcome.error.message } };
}

function pathOf(request: TextRequest): string {
  const url = new URL(request.url);
  return `${url.pathname}${url.search}`;
}

/**
 * A transport that answers from a record: each request must equal, method, path and body, an exchange not yet used,
 * and gets that exchange's answer or error. Requests sent at once may arrive in any order, so the match is by value,
 * never by position. A request the record does not hold throws by name, and `unused()` lists what was never asked.
 */
export function replayTransport(record: readonly WeaviateExchange[]): {
  readonly factory: (options: TextTransportOptions) => TextTransport;
  readonly sent: WeaviateExchange[];
  readonly built: TextTransportOptions[];
  unused(): readonly WeaviateExchange[];
} {
  const pending = [...record];
  const sent: WeaviateExchange[] = [];
  const built: TextTransportOptions[] = [];
  const factory = (options: TextTransportOptions): TextTransport => {
    built.push(options);
    return {
      async request(request) {
        const path = pathOf(request);
        const body = request.body ?? null;
        const index = pending.findIndex(
          (exchange) => exchange.method === request.method && exchange.path === path && exchange.body === body,
        );
        if (index < 0) throw new Error(`no recorded exchange answers ${request.method} ${path} ${body ?? ""}`);
        const [exchange] = pending.splice(index, 1) as [WeaviateExchange];
        sent.push(exchange);
        if (exchange.thrown !== null) throw new WeaviateTransportFailure(exchange.thrown.kind, exchange.thrown.message);
        return exchange.answer as TextResponse;
      },
      close() {},
    };
  };
  return { factory, sent, built, unused: () => pending };
}

function stepName(step: WeaviateStep): string {
  if (step.call === "query") return `query ${step.text}`;
  if (step.call === "describeObject" || step.call === "readObjectSource") return `${step.call} ${step.name}`;
  if (step.call === "describeObjects" && step.limit !== undefined) return `describeObjects limit ${step.limit}`;
  return step.call;
}

async function callOf(provider: ServedProvider, step: WeaviateStep): Promise<unknown> {
  switch (step.call) {
    case "query": {
      const { executionTime: _executionTime, ...result } = await provider.query(step.text);
      return result;
    }
    case "listContainers":
      return provider.listContainers();
    case "countObjects":
      return provider.countObjects([]);
    case "listObjects":
      return provider.listObjects([], "collection");
    case "describeObject":
      return provider.describeObject([step.name], "collection");
    case "describeObjects":
      return provider.describeObjects([], "collection", step.limit);
    case "readObjectSource":
      return provider.readObjectSource([step.name], "collection");
    case "getHealth":
      return provider.getHealth();
    case "getOverview":
      return provider.getOverview();
    case "getTableStats":
      return provider.getTableStats();
    case "getIndexStats":
      return provider.getIndexStats();
    case "connectWarnings":
      return provider.connectWarnings();
  }
}

/**
 * A failure's kind and words: the own failure's kind, which `ownError` matched to the record's, the query kind of the
 * SDK's console refusal, which `ownError` matched to it the same way, or the record's.
 */
function errorOf(step: string, error: unknown): ReplayedOutcome {
  if (error instanceof WeaviateFailure) return { step, error: { kind: error.kind, message: error.message } };
  if (error instanceof RequestRefusal) return { step, error: { kind: "query", message: error.message } };
  const { kind, message } = refusalOf(error);
  return { step, error: { kind: String(kind), message } };
}

/**
 * Opens, makes every call in order and closes, writing down each outcome; a failed open is the only outcome, since
 * nothing else can run. JSON round-trips each value so a replay compares with the record as text does.
 */
export async function runScenario(
  provider: ServedProvider,
  steps: readonly WeaviateStep[],
): Promise<ReplayedOutcome[]> {
  const outcomes: ReplayedOutcome[] = [];
  try {
    await provider.connect();
  } catch (error) {
    return [errorOf("connect", error)];
  }
  outcomes.push({ step: "connect", value: null });
  for (const step of steps) {
    const name = stepName(step);
    try {
      // oxlint-disable-next-line no-await-in-loop -- the calls run in the recorded order, one after another.
      outcomes.push({ step: name, value: JSON.parse(JSON.stringify((await callOf(provider, step)) ?? null)) });
    } catch (error) {
      outcomes.push(errorOf(name, error));
    }
  }
  await provider.disconnect();
  return outcomes;
}
