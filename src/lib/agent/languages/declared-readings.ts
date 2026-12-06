/**
 * The curated readings the installed catalog's statement languages declared as data state
 * (`statementLanguageData.agent.readings`), read back by the run's language: the one resolver of what a stored spelling
 * of a reading is, and of the words a resumed run is told it in.
 *
 * Server only: it reads the installed server catalog (`servedLanguageData` and `servedLanguageByPackage` in
 * src/lib/db/operations/served-language-data.ts), composing once per installed catalog. Its readers are the declared
 * goal rules (`./declared-verifiers.ts`), the run loop's account of what a run already did (`describePriorProgress`
 * in src/lib/agent/investigation.ts, through the shared entry `./server.ts`) and the notice it answers a held report
 * with (`declaredShortfallNotice`, the same way), the run store's read of a flat evidence line
 * (`readFlatDeclaredEvidence`, read by src/lib/agent/run-store.ts the same way), and the run loop's tool of each reading
 * a language offers (`./declared-execution.ts`), which writes the events these spellings name.
 *
 * Each reading's stored spellings are branded here and nowhere else: its evidence event's kind, the kinds of the events
 * its refusals write, its goal rule's verifier and its shortfall ids, each the package's spelling byte-equal; and, for
 * the reading the language's recommendation card names, the card's change word, which the goal rule reads. A reading
 * is stated only by a language a provider package serves, since the package's call alone answers it; a language whose
 * granted record no package serves and that states a reading is refused by name, a host defect.
 *
 * A stored `declared-evidence` event is resolved by the run's language: the reading's evidence where its spelling is
 * the reading's evidence event and it holds an artifact, a refusal's event where its spelling is the event a refusal
 * of a reading writes and it holds none, and otherwise nothing, which is a stated state rather than a malformed
 * ledger: the run is told in Studio's own sentence naming the stored spelling. A text is filled with the input fields
 * the reading states, each by the value the run stored for it, and a field the model left out as the empty string.
 */
import type {
  AgentCuratedReading,
  AgentReadingRefusalEvent,
  AgentRecommendationCard,
} from "@libredb/provider-sdk/manifest";
import { servedLanguageByPackage, servedLanguageData } from "@/lib/db/operations/served-language-data";
import type { AgentDeclaredLanguageId } from "../agent-manifest";
import type { AgentDeclaredShortfall, AgentDeclaredVerifierId } from "../goal-verifier";
import type { AgentDeclaredCardChange, AgentDeclaredEvidenceKind, AgentRunEvent } from "../types";
import { nameForPrompt } from "../untrusted-content";
import type { DeclaredAgentLanguage } from "./declared-client";
import { fillAgentText } from "./declared-words";
import { composeDeclaredLanguages } from "./declared-registry";

/** A `declared-evidence` event of a run's ledger. */
type DeclaredEvidenceEvent = Extract<AgentRunEvent, { kind: "declared-evidence" }>;

/** One curated reading a served language states, with its stored spellings branded. */
export interface DeclaredReading {
  readonly language: AgentDeclaredLanguageId;
  readonly reading: AgentCuratedReading;
  /** The kind of the event a reading that answered rows writes (`evidence.event`). */
  readonly evidence: AgentDeclaredEvidenceKind;
  /** The events its refusals write, by kind (`refusals[].event`); a refusal that writes none is not here. */
  readonly refusalEvents: ReadonlyMap<AgentDeclaredEvidenceKind, AgentReadingRefusalEvent>;
  /** Its goal rule's id (`goal.verifier`). */
  readonly verifier: AgentDeclaredVerifierId;
  /**
   * The change word of the language's recommendation card (`agent.card.change`), present exactly where the card names
   * this reading: the cited bar then counts a recorded card of that word (`./declared-verifiers.ts`).
   */
  readonly cardChange?: AgentDeclaredCardChange;
  /**
   * What a run is told the moment it holds the reading's evidence (`evidence.heldNotice`, filled with no value), absent
   * where the reading states none.
   */
  readonly heldNotice?: string;
  /** Its goal rule's shortfall ids (`goal.shortfalls`), each stated exactly where the reading states it. */
  readonly shortfalls: {
    readonly none: AgentDeclaredShortfall;
    readonly uncited?: AgentDeclaredShortfall;
    readonly unavailable?: AgentDeclaredShortfall;
  };
}

/** `reading` of `language`, its stored spellings branded, and `card`, the language's card, where it names the reading. */
function declaredReading(
  language: AgentDeclaredLanguageId,
  reading: AgentCuratedReading,
  card: AgentRecommendationCard | undefined,
): DeclaredReading {
  const { none, uncited, unavailable } = reading.goal.shortfalls;
  const { heldNotice } = reading.evidence;
  return Object.freeze({
    language,
    reading,
    ...(card?.reading === reading.id ? { cardChange: card.change as AgentDeclaredCardChange } : {}),
    ...(heldNotice === undefined ? {} : { heldNotice: fillAgentText(heldNotice, {}) }),
    evidence: reading.evidence.event as AgentDeclaredEvidenceKind,
    refusalEvents: new Map(
      reading.refusals.flatMap(({ event }) =>
        event === undefined ? [] : [[event.kind as AgentDeclaredEvidenceKind, event] as const],
      ),
    ),
    verifier: reading.goal.verifier as AgentDeclaredVerifierId,
    shortfalls: Object.freeze({
      none: none.id as AgentDeclaredShortfall,
      ...(uncited === undefined ? {} : { uncited: uncited.id as AgentDeclaredShortfall }),
      ...(unavailable === undefined ? {} : { unavailable: unavailable.id as AgentDeclaredShortfall }),
    }),
  });
}

/**
 * The curated readings `languages` state, in their order, each with its stored spellings branded.
 *
 * @throws {Error} Naming the language, where a language that states readings is one `servedByPackage` answers no
 *   provider package serves: a reading is answered by its package's call alone, so this is a host defect.
 */
export function composeDeclaredReadings(
  languages: readonly DeclaredAgentLanguage[],
  servedByPackage: (language: string) => boolean,
): readonly DeclaredReading[] {
  const readings: DeclaredReading[] = [];
  for (const { id, agent } of languages) {
    if (agent.readings === undefined) continue;
    if (!servedByPackage(id)) {
      throw new Error(
        `The statement language ${JSON.stringify(id)} states curated readings, and no provider package serves its engine: a curated reading is read through its package's call.`,
      );
    }
    for (const reading of agent.readings) readings.push(declaredReading(id, reading, agent.card));
  }
  return Object.freeze(readings);
}

/** Each composition of the served readings, by the branded list of declared languages it was composed from. */
const SERVED = new WeakMap<readonly DeclaredAgentLanguage[], readonly DeclaredReading[]>();

/**
 * The curated readings of the languages the installed catalog serves (`composeDeclaredReadings`), composed once per
 * installed catalog.
 *
 * @throws {Error} The installed catalog's named errors while boot composes it or after a boot that ended by an error
 *   (`servedLanguageData`), and the composition's errors.
 */
export function servedDeclaredReadings(): readonly DeclaredReading[] {
  const languages = composeDeclaredLanguages(servedLanguageData());
  let readings = SERVED.get(languages);
  if (readings === undefined) {
    readings = composeDeclaredReadings(languages, servedLanguageByPackage);
    SERVED.set(languages, readings);
  }
  return readings;
}

/**
 * The input values `stored` holds for `reading`'s texts: every field the reading states by its name, the value the run
 * stored for it, and the empty string for a field the model left out.
 */
function inputValues(reading: AgentCuratedReading, stored: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    reading.input.map(({ name }) => [name, Object.hasOwn(stored, name) ? (stored[name] as string) : ""]),
  );
}

/**
 * What a resumed run is told of a `declared-evidence` event of its ledger, its language `language`: a reading's
 * evidence in the reading's `evidence.priorProgress`, filled with the input values and the artifact id; a refusal's
 * event in its `priorProgress`, filled with the input values; and a spelling `language` no longer states in Studio's
 * own sentence naming it, as a plain name or quoted (`nameForPrompt`), and its artifact where one is stored.
 *
 * @throws {Error} The errors of `servedDeclaredReadings`.
 */
export function declaredPriorProgress(language: string | undefined, event: DeclaredEvidenceEvent): string {
  for (const declared of servedDeclaredReadings()) {
    if (declared.language !== language) continue;
    const values = inputValues(declared.reading, event.values);
    if (event.artifact !== undefined && declared.evidence === event.event) {
      return fillAgentText(declared.reading.evidence.priorProgress, {
        ...values,
        artifact: event.artifact.correlationId,
      });
    }
    const refused = event.artifact === undefined ? declared.refusalEvents.get(event.event) : undefined;
    if (refused !== undefined) return fillAgentText(refused.priorProgress, values);
  }
  const artifact = event.artifact === undefined ? "" : `, artifact ${event.artifact.correlationId}`;
  return `A reading this run took is recorded as ${nameForPrompt(event.event)}${artifact}, and its provider package no longer declares it; it is recorded, so do not take it again.`;
}

/**
 * The notice a run of language `language` is told when its report is held for `shortfall`: the declared notice of the
 * shortfall a curated reading of the language states under that id (`goal.shortfalls.none` or `uncited`), filled with
 * no value; undefined where no reading of the language states it with a notice (the `unavailable` shortfall, which the
 * model cannot act on, states none), and for a module language and a run recorded before languages.
 *
 * @throws {Error} The errors of `servedDeclaredReadings`.
 */
export function declaredShortfallNotice(language: string | undefined, shortfall: string): string | undefined {
  if (language === undefined) return undefined;
  for (const { language: stating, reading } of servedDeclaredReadings()) {
    if (stating !== language) continue;
    for (const stated of [reading.goal.shortfalls.none, reading.goal.shortfalls.uncited]) {
      if (stated !== undefined && stated.id === shortfall) return fillAgentText(stated.notice, {});
    }
  }
  return undefined;
}

/** A stored line's members a flat evidence line holds beside the reading's input values. */
const FLAT_LINE_MEMBERS: ReadonlySet<string> = new Set(["kind", "atMs", "artifact"]);

/** What `readFlatDeclaredEvidence` reads of a line: the event it is, or why it cannot be one. */
export type FlatDeclaredEvidence = { readonly event: DeclaredEvidenceEvent } | { readonly problem: string };

/**
 * A stored event in the flat form a module language wrote before its language moved into a provider package, read as
 * the core's `declared-evidence` event, or null where no served declared language states its kind: `line` is the
 * event's own object, its spelling its `kind` and the reading's input values its members beside `kind`, `atMs` and
 * `artifact`. A line holding `artifact` is read as the evidence of each served reading whose evidence event it names,
 * one holding none as the event of each served refusal whose event it names, and every other member must be an input
 * field one of those readings states, holding text; the event is the line's spelling, its artifact where it holds one,
 * and those members as its values by field name.
 *
 * Read by the run store (src/lib/agent/run-store.ts) for a line whose kind no other reading admits, whichever language
 * the run's header names, since the store reads a streamed line without its header; the run's language then resolves
 * the event as any other `declared-evidence` event.
 *
 * @throws {Error} The errors of `servedDeclaredReadings`.
 */
export function readFlatDeclaredEvidence(line: Readonly<Record<string, unknown>>): FlatDeclaredEvidence | null {
  const spelling = String(line.kind);
  const holdsArtifact = Object.hasOwn(line, "artifact");
  const stating = servedDeclaredReadings().filter((declared) =>
    holdsArtifact ? declared.evidence === spelling : declared.refusalEvents.has(spelling as AgentDeclaredEvidenceKind),
  );
  if (stating.length === 0) return null;
  const fields = new Set(stating.flatMap(({ reading }) => reading.input.map(({ name }) => name)));
  const values: Record<string, string> = {};
  for (const [member, value] of Object.entries(line)) {
    if (FLAT_LINE_MEMBERS.has(member)) continue;
    const named = JSON.stringify(member);
    if (!fields.has(member)) {
      return {
        problem: `its event ${JSON.stringify(spelling)} holds the member ${named}, which no curated reading that states it names`,
      };
    }
    if (typeof value !== "string") {
      return { problem: `its event ${JSON.stringify(spelling)} holds the member ${named}, which is not text` };
    }
    values[member] = value;
  }
  return {
    event: {
      kind: "declared-evidence",
      atMs: line.atMs as number,
      event: spelling as AgentDeclaredEvidenceKind,
      ...(holdsArtifact ? { artifact: line.artifact as NonNullable<DeclaredEvidenceEvent["artifact"]> } : {}),
      values,
    },
  };
}
