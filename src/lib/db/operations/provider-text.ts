/**
 * The one core scrub of a provider's text on the agent and MCP paths, every database route that resolves the
 * calling connection and reaches its provider, the object routes, the fleet health check, the query events those
 * routes record, the provider factory's log lines about a provider's or a tunnel's failure and the VS Code extension's
 * backend child.
 *
 * This is the pass core runs over every error, warning and notice text a provider hands core on those paths, and over
 * the sentences an object read answers in a provider's words (`scrubKindCounts`, `scrubObjectDetail` and `scrubSourceDocument`, which read
 * them under the record's grant of a package's own words, `providerSentence`) and a success answer writes in them (`scrubOverview`, `scrubMonitoringData`, `scrubMaintenanceResult`,
 * `scrubMaintenancePreview`, `scrubKeyScanPage`, and a provider package's object edit `readObjectEditRefusal`,
 * `readObjectEditPlan` and `readObjectEditOutcome`), before any fence, prompt, ledger row, response or log line.
 * A code a record keeps goes through `recordedProviderCode`. It reads the secret-class values
 * of the calling connection that its providers receive (`ScrubbedProviders`) through the central walk
 * (`secretFieldValues`) and expands them with `secretForms`. A text holding any form is replaced whole by
 * `PROVIDER_TEXT_WITHHELD`, matched by `holdsSecretForm`.
 *
 * What it does not catch, stated in docs/AGENT_DATA_FLOW.md: a secret that is part of a field's value rather than
 * the whole of it, an echo in a different case, and database content, which is never scrubbed.
 *
 * It also says who wrote a refusal: `engineAuthor` names the provider for a fence or a notice, and
 * `isStudioRefusal` tells Studio's own refusals apart by class, never by text or code. And it is the only builder of
 * an error's full record (`errorRecord`), whose string fields therefore never hold a form, and which keeps the
 * error's own kind, code and outcome when its text is withheld.
 */
import {
  type MaintenanceRunAnswer,
  SOURCE_CHARACTER_LIMIT,
  sourceBoundTruncationReason,
} from "@libredb/provider-sdk/calls";
import { type ErrorRecord, errorCode, errorKind, errorOutcome } from "@/lib/db/error-record";
import {
  AuthenticationError,
  DatabaseError,
  ProviderTextWithheldError,
  QueryError,
  ReadAllowanceExceededError,
  StudioByteBudgetRefusal,
  StudioObjectModelRefusal,
  StudioOffsetRefusal,
  StudioProfileRefusal,
  StudioRowBudgetRefusal,
  StudioTimeBudgetRefusal,
  StudioTimeoutRefusal,
} from "@/lib/db/errors";
import {
  isCountSampled,
  isCountUnavailable,
  isIndexesUnavailable,
  isSourcePartUnavailable,
} from "@/lib/db/object-kinds";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { holdsSecretForm, secretForms } from "@/lib/db/utils/server-text";
import { logger } from "@/lib/logger";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { type SecretFieldRecord, secretFieldValues } from "@/lib/storage/secret-fields";
import type {
  DatabaseOverview,
  KeyScanPage,
  KindCount,
  MaintenancePreview,
  MonitoringData,
  ObjectDetail,
  ObjectEditOutcome,
  ObjectEditPlan,
  ObjectEditRefusal,
  ObjectEditRevision,
  ObjectSourceDocument,
  ObjectSourcePart,
} from "@/lib/db/types";
import type { QueryResult, QueryWarning } from "@/lib/types";

/**
 * The fixed hint each withheld sentence ends with. A credential that is also a word the text holds anyway, as a
 * password equal to the user name, withholds the whole text like any other, never masked in place: masking a copy
 * keeps the rest of the text, which shows the secret where it is a word the server writes anyway, and keeps beside
 * the mark any copy no list finds. So the sentence tells the person what to change instead. It is kept short enough
 * that `PROVIDER_TEXT_WITHHELD` fits the 200 code points an agent's reason is cut at, so the hint is never cut.
 */
const WITHHELD_HINT =
  "A password that is also a word of the text, such as the user name, causes this too: choose one used nowhere else";

/**
 * Replaces a provider's text whole when it holds a credential of the calling connection; it echoes none of it and
 * ends with `WITHHELD_HINT`.
 */
export const PROVIDER_TEXT_WITHHELD = `(Studio withheld this text because it contained a credential of this connection. ${WITHHELD_HINT})`;

/**
 * The forms of one connection's secret-class values, computed once per call site, and the type the withheld error
 * names its provider by, where the caller names one.
 */
export interface ProviderTextScrub {
  readonly type: string | undefined;
  readonly forms: readonly string[];
}

/**
 * Which providers of a connection a scrub covers, so it holds only the values those providers receive: a value a
 * provider never received is no credential of its own text, and is left out.
 * - `"profiled"`: a provider `acquireExecutionProfileProvider` builds, the statement paths' (the agent's tools and
 *   MCP). Where the connection configures an agent password the factory hands that provider the agent
 *   password in place of the connection's own (`resolveAgentCredential`), so the connection's own is left out.
 * - `"any"`: every provider core builds for the connection, the editor's handle and a capability read included, so
 *   the connection's own password is kept beside the agent's.
 * Neither covers the SSH tunnel's secrets: core opens the tunnel, and a package's open context hands only its far end
 * (src/lib/provider-host/open-context.ts).
 */
export type ScrubbedProviders = "profiled" | "any";

/** Whether a secret path holds a value the providers `reach` names receive. */
function providerReceives(connection: SecretFieldRecord, path: string, reach: ScrubbedProviders): boolean {
  if (path.startsWith("sshTunnel.")) return false;
  if (reach === "profiled" && path === "password") return !connection.agentPassword;
  return true;
}

/** The scrub of one connection's providers: the secret-class values they receive and their forms. */
export function providerTextScrub(
  connection: SecretFieldRecord & { readonly type: string },
  reach: ScrubbedProviders,
): ProviderTextScrub {
  return connectionTextScrub(connection, connection.type, reach);
}

/**
 * The scrub of a connection of any engine the server serves, `providerTextScrub`'s reading of its fields: `type` is the
 * id the withheld error names its provider by, and undefined for a provider package's engine, whose withheld error
 * then names no provider.
 */
export function connectionTextScrub(
  connection: SecretFieldRecord,
  type: string | undefined,
  reach: ScrubbedProviders,
): ProviderTextScrub {
  const values: string[] = [];
  for (const [path, value] of Object.entries(
    secretFieldValues(connection, storedFieldClasses(connection.type)?.classes ?? null),
  )) {
    if (!providerReceives(connection, path, reach)) continue;
    values.push(value);
  }
  return { type, forms: secretForms(values) };
}

/** The scrub of secrets that belong to no connection, such as the key of the model's server. */
export function secretsTextScrub(secrets: readonly string[]): ProviderTextScrub {
  return { type: undefined, forms: secretForms(secrets) };
}

/** The text itself, or `PROVIDER_TEXT_WITHHELD` when it holds any form of the connection's credential. */
export function scrubProviderText(scrub: ProviderTextScrub, text: string): string {
  return holdsSecretForm(text, scrub.forms) ? PROVIDER_TEXT_WITHHELD : text;
}

/** An escape and what may belong to it at any level, or a control character the logger drops: what may read as less. */
const MAY_READ_SHORTER = /\\[\\"/0-9A-Za-z\x00-\x1f]*|[\x00-\x08\x0b\x0c\x0e-\x1f]+/g;

/**
 * How many characters of a text that is still being written can be shown: no form of the connection's credential that
 * a later character completes begins before that length.
 *
 * Such a form can only begin in the tail, the last characters, as many as the longest form has. The count leaves out
 * what a reading of `holdsSecretForm` may drop or shorten, because a form written with escapes or control characters
 * takes more of them. Where the tail holds none of those it reads as it is written, so the text ends at the first place
 * from which all the rest is the beginning of a form, or is free to its end. Where it holds one, the whole tail is held.
 */
export function secretFreeLength(scrub: ProviderTextScrub, text: string): number {
  const longest = scrub.forms.reduce((length, form) => Math.max(length, form.length), 0);
  const kept = text.replace(MAY_READ_SHORTER, (match) => "\0".repeat(match.length));
  let tail = text.length;
  for (let counted = 0; counted < longest && tail > 0; tail -= 1) if (kept[tail - 1] !== "\0") counted += 1;
  if (kept.includes("\0", tail)) return tail;
  for (let from = tail; from < text.length; from += 1) {
    const rest = text.slice(from);
    if (scrub.forms.some((form) => form.startsWith(rest))) return from;
  }
  return text.length;
}

/** Each warning with its message, a string code and its severity scrubbed; a numeric code is kept. */
export function scrubProviderWarnings(scrub: ProviderTextScrub, warnings: readonly QueryWarning[]): QueryWarning[] {
  return warnings.map((warning) => {
    const scrubbed: QueryWarning = { ...warning, message: scrubProviderText(scrub, warning.message) };
    if (typeof warning.code === "string") scrubbed.code = scrubProviderText(scrub, warning.code);
    if (warning.severity !== undefined) scrubbed.severity = scrubProviderText(scrub, warning.severity);
    return scrubbed;
  });
}

/** The same result when it carries no warnings, otherwise a copy whose warnings are scrubbed. */
export function withScrubbedWarnings<Result extends Pick<QueryResult, "warnings">>(
  scrub: ProviderTextScrub,
  result: Result,
): Result {
  if (result.warnings === undefined) return result;
  return { ...result, warnings: scrubProviderWarnings(scrub, result.warnings) };
}

/**
 * How a provider's sentences in a success answer reach the client: core's
 * scrub of the connection, how the engine's record grants its own words (`grants.ownWords`, the register row's grant;
 * and the route a sentence Studio withholds is logged under.
 */
export interface ProviderWords {
  readonly scrub: ProviderTextScrub;
  readonly ownWords: EngineRecord["grants"]["ownWords"];
  readonly route: string;
}

/** Studio's sentence in place of a provider package's own sentence in an answer, where its record grants no words. */
export const PACKAGE_SENTENCE_WITHHELD = "The provider package gave a reason; the server's log holds its words.";

/**
 * A sentence a provider wrote in an answer, as the client receives it under `words`: through core's scrub where the
 * record grants the engine its own words (`"scrubbed"`), and otherwise Studio's sentence, `PACKAGE_SENTENCE_WITHHELD`,
 * the words logged once under the route through core's scrub. A name, a path, a kind and a flag of an answer are data,
 * never read here.
 */
export function providerSentence(words: ProviderWords, text: string): string {
  if (words.ownWords === "scrubbed") return scrubProviderText(words.scrub, text);
  logger.warn("A provider package's answer gave a reason", {
    route: words.route,
    reason: scrubProviderText(words.scrub, text),
  });
  return PACKAGE_SENTENCE_WITHHELD;
}

/**
 * The counts of an object count read with each `unavailable` and `sampledFrom` sentence read under `words`
 * (`providerSentence`): a provider writes them in its own words. Every count is kept, and the value given is not
 * changed. Each count's arm is read by its member's value (`isCountUnavailable`, `isCountSampled`): a member present
 * with no value reads as absent.
 */
export function scrubKindCounts(
  words: ProviderWords,
  counts: Readonly<Record<string, KindCount>>,
): Record<string, KindCount> {
  return Object.fromEntries(
    Object.entries(counts).map(([kind, count]): [string, KindCount] => {
      if (isCountUnavailable(count)) return [kind, { unavailable: providerSentence(words, count.unavailable) }];
      if (isCountSampled(count)) {
        return [kind, { count: count.count, sampledFrom: providerSentence(words, count.sampledFrom) }];
      }
      return [kind, count];
    }),
  );
}

/**
 * An object's description with its `indexes.unavailable` sentence read under `words` (`providerSentence`), the
 * provider's own words; a description whose indexes are a list is answered as given. Columns, keys and the path are
 * database content, never scrubbed.
 */
export function scrubObjectDetail(words: ProviderWords, detail: ObjectDetail): ObjectDetail {
  if (!isIndexesUnavailable(detail.indexes)) return detail;
  return { ...detail, indexes: { unavailable: providerSentence(words, detail.indexes.unavailable) } };
}

/**
 * Studio's own sentence on a source text the host core cut at `SOURCE_CHARACTER_LIMIT` (`boundSourceAnswer` in
 * libredb-studio-plugins/sdk/src/calls/source.ts): no provider's words, so a source document keeps it on every grant.
 */
const STUDIO_SOURCE_BOUND_REASON = sourceBoundTruncationReason(SOURCE_CHARACTER_LIMIT);

/**
 * A part's truncation sentence as the client receives it under `words`: Studio's own bound sentence kept where the
 * record grants no words, and every other sentence read as a provider's (`providerSentence`). A sentence the core joined
 * to a provider's own after it is the provider's too, read whole, so a provider's words never pass where no words are
 * granted; where they are, the sentence goes through core's scrub, Studio's own among them.
 */
function sourceTruncationReason(words: ProviderWords, reason: string): string {
  if (words.ownWords !== "scrubbed" && reason === STUDIO_SOURCE_BOUND_REASON) return reason;
  return providerSentence(words, reason);
}

/**
 * One source part with its refusal, truncation and refused edit sentences read under `words` (`providerSentence`,
 * `sourceTruncationReason`); its text, id and label are data. Its form is read by the value of its `unavailable`, as the
 * host core's check read it (`isSourcePartUnavailable`).
 */
function scrubSourcePart(words: ProviderWords, part: ObjectSourcePart): ObjectSourcePart {
  if (isSourcePartUnavailable(part)) return { ...part, unavailable: providerSentence(words, part.unavailable) };
  return {
    ...part,
    ...(part.truncated === undefined
      ? {}
      : { truncated: { limit: part.truncated.limit, reason: sourceTruncationReason(words, part.truncated.reason) } }),
    ...(part.edit === undefined || part.edit.offered
      ? {}
      : { edit: { offered: false, reason: providerSentence(words, part.edit.reason) } }),
  };
}

/**
 * A source document with each part's `unavailable`, `truncated.reason` and refused `edit.reason` read under `words`
 * (`scrubSourcePart`): through core's scrub where the engine's record grants its own words,
 * and as Studio's sentence where it does not, Studio's own bound sentence kept. A part's text, label and statement flag
 * and an offered edit are kept, and `parts` stays a non-empty tuple in the same order.
 *
 * The source route reads the document the host core's source call checked and cut (`sourceCall` in
 * src/lib/provider-host/core/objects.ts), which holds at least one part, each in the form the check read it.
 */
export function scrubSourceDocument(words: ProviderWords, document: ObjectSourceDocument): ObjectSourceDocument {
  // Destructured rather than mapped, because `parts` is a non-empty tuple and `Array.prototype.map` answers a plain
  // array that no longer satisfies it.
  const [first, ...rest] = document.parts;
  return {
    ...document,
    parts: [scrubSourcePart(words, first), ...rest.map((part) => scrubSourcePart(words, part))],
  };
}

/**
 * An overview with the sentences a provider writes in it, `tableCountSampledFrom` and the `detail` of each of its
 * `metrics`, read under `words` (`providerSentence`). A metric's id, label, value, unit and status are data, kept as
 * given, and an overview holding neither member is answered as given.
 */
export function scrubOverview(words: ProviderWords, overview: DatabaseOverview): DatabaseOverview {
  const { tableCountSampledFrom: sampled, metrics } = overview;
  if (sampled === undefined && metrics === undefined) return overview;
  return {
    ...overview,
    ...(sampled === undefined ? {} : { tableCountSampledFrom: providerSentence(words, sampled) }),
    ...(metrics === undefined
      ? {}
      : {
          metrics: metrics.map((metric) =>
            metric.detail === undefined ? metric : { ...metric, detail: providerSentence(words, metric.detail) },
          ),
        }),
  };
}

/**
 * Monitoring data with the sentences a provider writes in a panel's answer, the overview's (`scrubOverview`) and the
 * performance panel's `cacheHitAdvice`, read under `words` (`providerSentence`), and each panel's `errors` entry
 * through core's scrub, since a failed panel's sentence is already the request's answer of that failure (a package's
 * through its `PackageAnswers`). Every panel key the provider answered is kept, no key is added, and data holding none
 * of them is answered as given; the data given is never changed. The panels' figures and statement texts are database
 * content, never scrubbed.
 */
export function scrubMonitoringData(words: ProviderWords, data: MonitoringData): MonitoringData {
  const { overview, performance, errors } = data;
  const read = overview === undefined ? undefined : scrubOverview(words, overview);
  const advice = performance?.cacheHitAdvice;
  if (errors === undefined && read === overview && advice === undefined) return data;
  return {
    ...data,
    ...(read === undefined ? {} : { overview: read }),
    ...(performance === undefined || advice === undefined
      ? {}
      : { performance: { ...performance, cacheHitAdvice: providerSentence(words, advice) } }),
    ...(errors === undefined
      ? {}
      : {
          // `Object.entries` widens a panel key to `string`; every key here is one the provider answered in `errors`.
          errors: Object.fromEntries(
            Object.entries(errors).map(([panel, sentence]) => [panel, scrubProviderText(words.scrub, sentence)]),
          ) as MonitoringData["errors"],
        }),
  };
}

/**
 * A maintenance answer with its `message`, the engine's sentence, read under `words` (`providerSentence`): through
 * core's scrub where the record grants its words, Studio's sentence where it does not, logged once. Its verdict, time,
 * `rows` and `fields` are kept as given. It takes the run answer's readonly lists, so the answer the maintenance facade
 * passes by reference reaches it as it is.
 */
export function scrubMaintenanceResult(words: ProviderWords, result: MaintenanceRunAnswer): MaintenanceRunAnswer {
  return { ...result, message: providerSentence(words, result.message) };
}

/**
 * A maintenance preview with its `summary`, and its `refusal` and `note` when present, the engine's sentences, each
 * read under `words` (`providerSentence`): through core's scrub where the record grants its words, Studio's sentence
 * where it does not, logged once. Its `facts` are field names and figures, kept as given.
 */
export function scrubMaintenancePreview(words: ProviderWords, preview: MaintenancePreview): MaintenancePreview {
  return {
    ...preview,
    summary: providerSentence(words, preview.summary),
    ...(preview.refusal === undefined ? {} : { refusal: providerSentence(words, preview.refusal) }),
    ...(preview.note === undefined ? {} : { note: providerSentence(words, preview.note) }),
  };
}

/**
 * A key page with its `skipped.reason`, `readOutcome.endReason` and each `readOutcome.provenLoss` entry read under
 * `words` (`providerSentence`), the provider's own words: through core's scrub where the record grants the engine its
 * words, and as Studio's sentence, each logged once, where it does not. Keys, types,
 * prefixes, the cursor, the total, the skipped count and the scope are data and kept, and a page with neither
 * `skipped` nor `readOutcome` is answered as given.
 */
export function scrubKeyScanPage(words: ProviderWords, page: KeyScanPage): KeyScanPage {
  const { skipped, readOutcome } = page;
  if (skipped === undefined && readOutcome === undefined) return page;
  return {
    ...page,
    ...(skipped === undefined
      ? {}
      : { skipped: { count: skipped.count, reason: providerSentence(words, skipped.reason) } }),
    ...(readOutcome === undefined
      ? {}
      : {
          readOutcome: {
            scope: readOutcome.scope,
            endReason: providerSentence(words, readOutcome.endReason),
            ...(readOutcome.provenLoss === undefined
              ? {}
              : { provenLoss: readOutcome.provenLoss.map((loss) => providerSentence(words, loss)) }),
          },
        }),
  };
}

/**
 * How an object edit's provider text reaches the client: each sentence, and each engine code, which the client shows
 * apart from the sentences, or undefined where the code is left out, under the record's words grant for a provider
 * package (`readObjectEdit*`).
 */
interface EditTextReading {
  sentence(text: string): string;
  code(text: string): string | undefined;
}

/**
 * A provider package's reading under `words` (`providerSentence`): where the record grants the engine its own words,
 * each sentence and code through core's scrub; otherwise each sentence is Studio's,
 * `PACKAGE_SENTENCE_WITHHELD`, and each code is left out, since a code shows as a code and Studio's sentence is not
 * one, each logged once under the route through core's scrub.
 */
function wordsReading(words: ProviderWords): EditTextReading {
  return {
    sentence: (text) => providerSentence(words, text),
    code: (text) => {
      if (words.ownWords === "scrubbed") return scrubProviderText(words.scrub, text);
      logger.warn("A provider package's answer gave a code", {
        route: words.route,
        code: scrubProviderText(words.scrub, text),
      });
      return undefined;
    },
  };
}

/** A refusal with its sentence, code and hint as `reading` answers them; the class and the position are kept. */
function readRefusal(reading: EditTextReading, refusal: ObjectEditRefusal): ObjectEditRefusal {
  const { code: given, hint, ...rest } = refusal;
  const sentence = reading.sentence(refusal.sentence);
  const code = given === undefined ? undefined : reading.code(given);
  return {
    ...rest,
    sentence,
    ...(code === undefined ? {} : { code }),
    ...(hint === undefined ? {} : { hint: reading.sentence(hint) }),
  };
}

/** A revision of check `"unavailable"` with its `reason` as `reading` answers it; a token, its basis and scope kept. */
function readRevision(reading: EditTextReading, revision: ObjectEditRevision): ObjectEditRevision {
  if (revision.check !== "unavailable") return revision;
  return { check: "unavailable", reason: reading.sentence(revision.reason) };
}

/** A text with its `truncated.reason` as `reading` answers it; the text, its language and the limit are kept. */
function readTruncation<T extends { readonly truncated?: { readonly limit: number; readonly reason: string } }>(
  reading: EditTextReading,
  text: T,
): T {
  if (text.truncated === undefined) return text;
  return { ...text, truncated: { limit: text.truncated.limit, reason: reading.sentence(text.truncated.reason) } };
}

/** A plan with an unavailable revision's reason as `reading` answers it; any other plan is answered as given. */
function readPlan(reading: EditTextReading, plan: ObjectEditPlan): ObjectEditPlan {
  const revision = readRevision(reading, plan.revision);
  return revision === plan.revision ? plan : { ...plan, revision };
}

/** An outcome with each sentence and engine code the provider wrote as `reading` answers it. */
function readOutcome(reading: EditTextReading, outcome: ObjectEditOutcome): ObjectEditOutcome {
  switch (outcome.outcome) {
    case "refused":
      return { ...outcome, refusal: readRefusal(reading, outcome.refusal) };
    case "conflict": {
      if (outcome.conflict === "object-changed") {
        const current = readTruncation(reading, outcome.current);
        return current === outcome.current ? outcome : { ...outcome, current };
      }
      const { code: given, ...rest } = outcome;
      const sentence = reading.sentence(outcome.sentence);
      const code = given === undefined ? undefined : reading.code(given);
      return { ...rest, sentence, ...(code === undefined ? {} : { code }) };
    }
    case "interrupted":
      return { ...outcome, sentence: reading.sentence(outcome.sentence) };
    case "applied":
    case "applied-with-collateral": {
      const revision = readRevision(reading, outcome.revision);
      return revision === outcome.revision ? outcome : { ...outcome, revision };
    }
    case "applied-elsewhere":
      return outcome;
  }
}

/**
 * A provider package's object edit refusal as the client receives it under `words`, the record's grant of the engine's
 * own words: its sentence and hint through `providerSentence`, its code through core's scrub where the words are
 * granted and left out where they are not; the class and the position are kept.
 */
export function readObjectEditRefusal(words: ProviderWords, refusal: ObjectEditRefusal): ObjectEditRefusal {
  return readRefusal(wordsReading(words), refusal);
}

/**
 * A provider package's plan as the client receives it under `words`: an unavailable revision's reason through
 * `providerSentence`; its unit, session pins, revision token and basis and its consequences are data, kept.
 */
export function readObjectEditPlan(words: ProviderWords, plan: ObjectEditPlan): ObjectEditPlan {
  return readPlan(wordsReading(words), plan);
}

/**
 * A provider package's apply outcome as the client receives it under `words`: each sentence through `providerSentence`
 * and each engine code as `readObjectEditRefusal` reads one; what was written and lost, the current text, the commit
 * disposition and the duration are kept.
 */
export function readObjectEditOutcome(words: ProviderWords, outcome: ObjectEditOutcome): ObjectEditOutcome {
  return readOutcome(wordsReading(words), outcome);
}

/**
 * A provider's code for a record's code column, or `undefined` when it holds a form: that column holds a code and never
 * a sentence, so a code that holds a credential of the connection is recorded as none.
 */
export function recordedProviderCode(scrub: ProviderTextScrub, code: string | undefined): string | undefined {
  if (code === undefined) return undefined;
  return holdsSecretForm(code, scrub.forms) ? undefined : code;
}

/**
 * The lines of a stack before its first frame line: the name and the message as the stack was built, which still
 * shows a message changed after construction. The frame lines are code locations no provider writes (a deployment
 * path, a chunk name, a line and column), so a credential that happens to occur in one is not the error's text.
 */
function stackHeader(stack: string): string {
  const lines = stack.split("\n");
  const firstFrame = lines.findIndex((line) => /^\s+at /.test(line));
  return (firstFrame === -1 ? lines : lines.slice(0, firstFrame)).join("\n");
}

/**
 * Every text a renderer reads from a thrown value: an error's name, message and stack header, a QueryError's detail,
 * a fix statement, and a database error's SQLSTATE and engine code, which its error record carries; anything else as
 * `String(value)`, which is how the logger renders it.
 */
function renderedTexts(error: unknown): string[] {
  if (!(error instanceof Error)) return [String(error)];
  const texts = [error.name, error.message, stackHeader(error.stack ?? "")];
  if (error instanceof DatabaseError && error.sqlstate !== undefined) texts.push(error.sqlstate);
  if (error instanceof DatabaseError && error.engineCode !== undefined) texts.push(error.engineCode);
  if (error instanceof QueryError && error.detail !== undefined) texts.push(error.detail);
  if (error instanceof AuthenticationError && error.fixStatement !== undefined) texts.push(error.fixStatement);
  return texts;
}

/**
 * The message of the error `withholdProviderError` answers in place of one of class `replaced`, ending with
 * `WITHHELD_HINT`.
 */
export function withheldErrorMessage(replaced: string): string {
  return `(Studio withheld the text of this ${replaced} because it contained a credential of this connection. ${WITHHELD_HINT})`;
}

/**
 * Whether a thrown value is a withheld error exactly as `withheldProviderError` built it: core's
 * `ProviderTextWithheldError` with the class it replaced recorded, its message the sentence naming that class, no
 * SQLSTATE or engine code, and a recorded class holding no form of this scrub's credential. The hint holds ordinary
 * words, so a password such as `password` occurs in that sentence; reading the recorded class instead of the sentence
 * keeps a second pass from withholding the withheld error again and losing the class it names.
 */
function isWithheldError(scrub: ProviderTextScrub, error: unknown): boolean {
  return (
    error instanceof ProviderTextWithheldError &&
    error.replaced !== undefined &&
    error.message === withheldErrorMessage(error.replaced) &&
    error.sqlstate === undefined &&
    error.engineCode === undefined &&
    !holdsSecretForm(error.replaced, scrub.forms)
  );
}

/**
 * The class of the error `withholdProviderError` replaced, for its message: code identity, not provider text, so an
 * operator still reads what failed. A name that itself holds a form is not named.
 */
function replacedClass(scrub: ProviderTextScrub, error: unknown): string {
  if (!(error instanceof Error)) return `thrown ${typeof error}`;
  return holdsSecretForm(error.name, scrub.forms) ? "error" : error.name;
}

/**
 * The one detection over a thrown value leaving core: `null` when none of the texts a renderer reads holds a form, or
 * when the value is already a withheld error (`isWithheldError`), so a second pass keeps the class it names; otherwise
 * a `ProviderTextWithheldError` naming the connection's type, whose message names the class it replaced and
 * says its text was withheld, and which keeps the replaced error's `outcome`: whether a statement reached the database
 * is no text of the error. The value given is never changed, because providers throw shared instances.
 */
export function withheldProviderError(scrub: ProviderTextScrub, error: unknown): ProviderTextWithheldError | null {
  if (isWithheldError(scrub, error)) return null;
  if (!renderedTexts(error).some((text) => holdsSecretForm(text, scrub.forms))) return null;
  const replaced = replacedClass(scrub, error);
  const withheld = new ProviderTextWithheldError(withheldErrorMessage(replaced), scrub.type, replaced);
  if (errorOutcome(error) === "not-sent") withheld.outcome = "not-sent";
  return withheld;
}

/**
 * For a thrown value leaving core to a renderer that does not hold the connection (the agent paths' error response, a
 * log line): the withheld error `withheldProviderError` answers, or the same value when it answers `null`.
 */
export function withholdProviderError(scrub: ProviderTextScrub, error: unknown): unknown {
  return withheldProviderError(scrub, error) ?? error;
}

/**
 * The error record of a thrown value (src/lib/db/error-record.ts). `kind`, `code` and `outcome` are closed
 * vocabularies and always the error's own, so a reader branches on what failed whether or not its text was withheld.
 * `sqlState` and `engineCode` are the string fields an error carries, the engine code only on the answer of a provider
 * package's raised kind (`packageFailureAnswer` in src/lib/api/package-errors.ts); `renderedTexts` reads both, and the
 * record carries them only when `withheldProviderError` answers `null`, so a credential in any text the error holds
 * leaves them out.
 */
export function errorRecord(scrub: ProviderTextScrub, error: unknown): ErrorRecord {
  const carried = error instanceof DatabaseError && withheldProviderError(scrub, error) === null ? error : undefined;
  const sqlState = carried?.sqlstate;
  const engineCode = carried?.engineCode;
  return {
    kind: errorKind(error),
    code: errorCode(error),
    ...(sqlState === undefined ? {} : { sqlState }),
    ...(engineCode === undefined ? {} : { engineCode }),
    outcome: errorOutcome(error),
  };
}

/**
 * The author a fence or a notice names for the text a provider of any engine the server serves relayed: the engine by
 * its declared display name and the package's name and version, which serve it.
 */
export function engineAuthor(engine: EngineRecord): string {
  const { name, version } = engine.source;
  return `${engine.displayName} provider, from the provider package ${name} ${version}`;
}

/**
 * Whether a refusal is Studio's own: the eight classes only core constructs. `ReadAllowanceExceededError` (the run's
 * read allowance, before sending), `StudioProfileRefusal` (an execution profile refusal), `StudioOffsetRefusal` (an
 * offset the provider's prepare did not apply, before sending) and `StudioObjectModelRefusal` (a tree request naming a
 * level or a kind the object model does not state, before any call) come before a statement is sent;
 * `StudioRowBudgetRefusal`, `StudioByteBudgetRefusal` and `StudioTimeBudgetRefusal` (core's row, byte and time
 * refusals of an answer) and `StudioTimeoutRefusal` (the agent's statistics read outlasting its time) come after.
 */
export function isStudioRefusal(error: unknown): boolean {
  return (
    error instanceof ReadAllowanceExceededError ||
    error instanceof StudioProfileRefusal ||
    error instanceof StudioOffsetRefusal ||
    error instanceof StudioObjectModelRefusal ||
    error instanceof StudioRowBudgetRefusal ||
    error instanceof StudioByteBudgetRefusal ||
    error instanceof StudioTimeBudgetRefusal ||
    error instanceof StudioTimeoutRefusal
  );
}
