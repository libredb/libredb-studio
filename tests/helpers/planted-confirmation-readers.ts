/**
 * The confirmation readers of a planted package engine (`acme<case>`, whose statement language data names the
 * `package-function` reader and `PLANTED_CONFIRMATION_FUNCTION` at `confirmation.function`), as a package's function
 * table would export them, the edit that names one, and the engine record the server's catalog composes for such a
 * package with the browser's catalog entry of it.
 *
 * - `namingDrop` names `drop` for a text that starts with `drop` and nothing for any other.
 * - `fromLegacyRow` serves a legacy row of Studio's (`DestructiveVocabulary`) as a package's reader would: the names its
 *   reader answers, filtered to the operations its language declares, `unreadable` where it answers none, its typed ask
 *   beside a named operation, and its refusal first, so a ported reader answers what the legacy row answers.
 *
 * `answering` (tests/helpers/planted-redaction-readers.ts) answers the value it is given, `throwing`
 * (tests/helpers/planted-seed-checks.ts) throws it, and `counting` (tests/helpers/planted-request-readers.ts) wraps a
 * reader so a case reads every call's `this` and arguments.
 *
 * `confirmationCatalog` composes the planted engine's record from one admitted package stating the minimal manifest's
 * SQL text as text that is not SQL beside the language data, the shape of every engine a package serves today, and,
 * unless a case says otherwise, one register row keyed by that package's name, version and digest that reviews both the
 * grammar and the language data and grants the language and text-not-SQL, decides-alone as the case says, every other
 * member at its claim's restrictive value.
 */
import { parseGrantRegister, type RegisterGrants } from "@libredb/grant-register";
import type { ConfirmationReading, ProviderFunction } from "@libredb/provider-sdk/calls";
import type { GrammarFacts, ProviderManifest, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import type { EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { agentRailOfRecords } from "./bundled-agent-registry";
import {
  admittedFor,
  admittedManifest,
  declaredLanguageSha256,
  type EditableEngine,
  generatedDigest,
  packageRow,
} from "./package-catalog";

/** The name the planted engine's statement language data states as its confirmation reader. */
export const PLANTED_CONFIRMATION_FUNCTION = "confirmationReader";

/** The confirmation part a planted engine states, the reader and the function aside. */
export interface PlantedConfirmation {
  readonly operations: readonly string[];
  readonly decidesAlone: boolean;
  readonly safetyAnalysis: boolean;
  readonly maxTextBytes: number | null;
}

/** The planted confirmation part of a case that names `drop` alone. */
export const DROP_CONFIRMATION: PlantedConfirmation = Object.freeze({
  operations: Object.freeze(["drop"]),
  decidesAlone: true,
  safetyAnalysis: false,
  maxTextBytes: null,
});

/** The statement language the planted engine declares and its register row grants. */
export const PLANTED_CONFIRMATION_LANGUAGE = "acmeconfirm";

/** Statement language data naming `PLANTED_CONFIRMATION_FUNCTION` as its confirmation reader, with `confirmation`. */
export function confirmationLanguageData(
  confirmation: PlantedConfirmation = DROP_CONFIRMATION,
): NonNullable<StatementLanguageData> {
  return {
    name: PLANTED_CONFIRMATION_LANGUAGE,
    confirmation: {
      operations: [...confirmation.operations],
      reader: "package-function",
      function: PLANTED_CONFIRMATION_FUNCTION,
      ...(confirmation.decidesAlone ? { decidesAlone: true } : {}),
      ...(confirmation.safetyAnalysis ? { safetyAnalysis: true } : {}),
      maxTextBytes: confirmation.maxTextBytes,
    },
    agent: null,
  };
}

/** `engine` stating its SQL text as text that is not SQL, beside language data naming the planted reader. */
export function namingConfirmationReader(
  engine: EditableEngine,
  confirmation: PlantedConfirmation = DROP_CONFIRMATION,
): void {
  (engine.sqlText as Record<string, unknown>).readsSqlText = false;
  (engine as Record<string, unknown>).statementLanguageData = confirmationLanguageData(confirmation);
}

/** A reader that names `drop` for a text that starts with `drop`, and nothing for any other. */
export function namingDrop(text: string): ConfirmationReading {
  return { kind: "operations", operations: text.startsWith("drop") ? ["drop"] : [] };
}

/**
 * The legacy row `row` served as a package's confirmation reader of a language declaring `declared`: its refusal first,
 * then `unreadable` where its reader answers none, else the names it answers that `declared` lists, in its order, once
 * each, with its typed ask beside a named one.
 */
export function fromLegacyRow(row: DestructiveVocabulary, declared: readonly string[]): (text: string) => unknown {
  return (text: string): ConfirmationReading => {
    const sentence = row.refuse?.(text);
    if (sentence !== undefined) return { kind: "refusal", sentence };
    const named = row.read(text);
    if (named === undefined) return { kind: "unreadable" };
    const operations = [...new Set(named.filter((name) => declared.includes(name)))];
    const typed = operations.length === 0 ? undefined : row.typedConfirmation?.(text);
    return typed === undefined ? { kind: "operations", operations } : { kind: "operations", operations, typed };
  };
}

/**
 * Which register row the planted package is composed with: `granted`, the row that reviews its grammar and language
 * data; `absent`, none; `other-digest`, the granted row keyed by another package digest than the package's;
 * `other-language`, the granted row reviewing another language digest.
 */
export type PlantedConfirmationRow = "granted" | "absent" | "other-digest" | "other-language";

/**
 * The planted engine's record on the server, the server's catalog that composed it (a case installs it with
 * `withCatalog`, tests/helpers/package-catalog.ts, to read it through a published entry) and its entry in the browser's
 * catalog.
 */
export interface PlantedConfirmationEngine {
  readonly server: ServerCatalog;
  readonly record: EngineRecord;
  readonly entry: ClientEngine;
}

/**
 * The planted engine `id`, whose package exports `reader` under `PLANTED_CONFIRMATION_FUNCTION` and whose language data
 * names it with `options.confirmation` (`DROP_CONFIRMATION` by default), its engine changed further by `options.edit`,
 * composed with the row `options.row` says (`granted` by default), granting decides-alone as the confirmation part
 * claims it, its grants changed by `options.grants`: the server's catalog, its record and the browser's entry of it.
 */
export function confirmationCatalog(
  id: string,
  reader: ProviderFunction,
  options: {
    readonly confirmation?: PlantedConfirmation;
    readonly edit?: (engine: EditableEngine) => void;
    readonly row?: PlantedConfirmationRow;
    readonly grants?: Partial<RegisterGrants>;
  } = {},
): PlantedConfirmationEngine {
  const confirmation = options.confirmation ?? DROP_CONFIRMATION;
  const manifest = admittedManifest(id, (engine) => {
    namingConfirmationReader(engine, confirmation);
    options.edit?.(engine);
  });
  const pkg = admittedFor(`acme-${id}`, manifest, {
    functions: { [id]: { [PLANTED_CONFIRMATION_FUNCTION]: reader } },
  });
  const row = options.row ?? "granted";
  const rows =
    row === "absent"
      ? []
      : [
          packageRow(row === "other-digest" ? { ...pkg, digest: generatedDigest() } : pkg, id, {
            grammarSha256: grammarSha256(declaredGrammar(manifest)),
            statementLanguage: PLANTED_CONFIRMATION_LANGUAGE,
            languageSha256:
              row === "other-language" ? generatedDigest().slice("sha256:".length) : declaredLanguageSha256(manifest),
            decidesAlone: confirmation.decidesAlone,
            readsSqlText: false,
            ...options.grants,
          }),
        ];
  const server = composeServerCatalog([pkg], [], parseGrantRegister(rows, []));
  const record = server.engines.get(id);
  if (record === undefined) throw new Error(`the planted catalog composed no record of ${id}`);
  const client = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted confirmation catalog",
    ),
  ) as { engines: ClientEngine[] };
  const entry = client.engines.find((engine) => engine.id === id);
  if (entry === undefined) throw new Error(`the planted client catalog serves no ${id}`);
  return { server, record, entry };
}

/** The SQL grammar `manifest`'s first engine declares. */
function declaredGrammar(manifest: ProviderManifest): GrammarFacts {
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the fixture manifest states no SQL text");
  return sqlText.grammar;
}
