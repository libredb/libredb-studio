/**
 * How the provider install screen, Admin, Engines and Admin, Settings read an answer of their routes: the one place a
 * status, a reason code and a sentence are read. Studio's refusals carry an `error` sentence and, from the screen's
 * routes, a `reason` code (src/lib/provider-install/screen.ts); the screen shows that sentence as written and adds only
 * what to do next.
 *
 * An answer that is not Studio's JSON, such as a proxy's timeout page, is said to come from in front of Studio: a plan
 * request waits up to four minutes (docs/API_DOCS.md), longer than many proxies wait.
 */
import type { NewestVersion } from "@/lib/provider-install/engines-answer-types";
import type { CatalogRowReason } from "@/lib/provider-install/report";

/** One refusal a failure carries: a rule, the subject when the installer named one, and its sentence. */
export interface ScreenRefusal {
  readonly rule: string;
  readonly subject?: string;
  readonly sentence: string;
}

/** A request the screen made that did not succeed, as shown. */
export interface ScreenFailure {
  /** Null when the request never reached Studio. */
  readonly status: number | null;
  /** The screen route's reason code, null where the answer has none. */
  readonly reason: string | null;
  readonly sentence: string;
  readonly refusals: readonly ScreenRefusal[];
  /** Why a catalog row is not installable here, on a `not-installable` refusal. */
  readonly reasons: readonly CatalogRowReason[];
  /** The packages a `downgrade-unconfirmed` refusal names. */
  readonly packages: readonly string[];
  /** The installer's last stderr lines, server paths named, on a `trial-no-report` refusal. */
  readonly installerOutput: readonly string[];
  /** What is wrong with single settings, by name, on a `settings-invalid` refusal. */
  readonly problems?: Readonly<Record<string, string>>;
  /** Whether the refusal of a store that did not answer is certain that nothing was saved. */
  readonly nothingSaved?: boolean;
  /** The version of the stored settings the refusal names. */
  readonly version?: number;
  /** The version somebody saved first, on a `choice-moved` refusal. */
  readonly newest?: NewestVersion;
}

export type ScreenRead<T> =
  | { readonly ok: true; readonly status: number; readonly body: T }
  | { readonly ok: false; readonly failure: ScreenFailure };

function failure(status: number | null, sentence: string, extra: Partial<ScreenFailure> = {}): ScreenFailure {
  return { status, reason: null, sentence, refusals: [], reasons: [], packages: [], installerOutput: [], ...extra };
}

function notStudios(status: number): ScreenFailure {
  return failure(
    status,
    `HTTP ${status} came from something in front of Studio, not from Studio: a proxy that stops waiting before Studio answers ends the request while Studio goes on.`,
  );
}

/** The JSON body of `response`, or undefined when it holds none. */
async function jsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Reads one answer; see the module's docblock. */
export async function readScreenAnswer<T>(response: Response): Promise<ScreenRead<T>> {
  const body = await jsonBody(response);
  if (typeof body !== "object" || body === null) return { ok: false, failure: notStudios(response.status) };
  if (response.ok) return { ok: true, status: response.status, body: body as T };
  const answer = body as {
    error?: unknown;
    reason?: unknown;
    refusals?: ScreenRefusal[];
    reasons?: CatalogRowReason[];
    packages?: string[];
    installerOutput?: string[];
    problems?: Record<string, string>;
    nothingSaved?: boolean;
    version?: number;
    newest?: NewestVersion;
  };
  if (typeof answer.error !== "string") return { ok: false, failure: notStudios(response.status) };
  return {
    ok: false,
    failure: failure(response.status, answer.error, {
      reason: typeof answer.reason === "string" ? answer.reason : null,
      refusals: answer.refusals ?? [],
      reasons: answer.reasons ?? [],
      packages: answer.packages ?? [],
      installerOutput: answer.installerOutput ?? [],
      problems: answer.problems,
      nothingSaved: answer.nothingSaved,
      version: answer.version,
      newest: answer.newest,
    }),
  };
}

/** The failure of an answer that is JSON and yet not one of the route. */
export function unexpected(status: number): ScreenFailure {
  return failure(status, "Studio's server did not answer as expected.");
}

/** The failure of a request that never reached Studio. */
export function unreachable(error: unknown): ScreenFailure {
  return failure(null, `Studio could not be reached (${error instanceof Error ? error.message : String(error)}).`);
}
