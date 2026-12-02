/**
 * The command redaction readers of a planted package engine (`acme<case>`, whose manifest names
 * `PLANTED_REDACTION_READER` at `sqlText.redaction.reader`), as a package's function table would export them, the edit
 * that names one, and the engine record the server's catalog composes for such a package.
 *
 * - `echoing` answers the statement it was handed, as it is.
 * - `answering` answers the value it is given, whatever the statement: a text, or a value of another form.
 *
 * `throwing` (tests/helpers/planted-seed-checks.ts) throws the value it is given, and `counting`
 * (tests/helpers/planted-request-readers.ts) wraps a reader so a case reads every call's `this` and arguments.
 *
 * `commandRedactionRecord` composes the planted engine's record from one admitted package and, unless a case says
 * otherwise, one register row keyed by that package's name, version and digest that reviews the grammar the manifest
 * declares and grants the command redaction it names, every other member at its claim's restrictive value.
 */
import { type RegisterGrants, parseGrantRegister } from "@libredb/grant-register";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { admittedFor, admittedManifest, type EditableEngine, generatedDigest, packageRow } from "./package-catalog";

/** The name the planted engine's manifest states as its command redaction's reader. */
export const PLANTED_REDACTION_READER = "redactionReader";

/** Names `PLANTED_REDACTION_READER` as the reader of the engine's command redaction. */
export function namingRedactionReader(engine: EditableEngine): void {
  (engine.sqlText as Record<string, unknown>).redaction = { kind: "command", reader: PLANTED_REDACTION_READER };
}

/** A reader that keeps the statement as it was handed. */
export function echoing(text: string): string {
  return text;
}

/** A reader that answers `value` for every statement. */
export function answering(value: unknown): () => unknown {
  return () => value;
}

/**
 * Which register row the planted package is composed with: `granted`, the row that reviews its grammar and grants the
 * command redaction; `absent`, none; `other-digest`, the granted row keyed by another package digest than the
 * package's; `other-grammar`, the granted row reviewing another grammar digest.
 */
export type PlantedRedactionRow = "granted" | "absent" | "other-digest" | "other-grammar";

/**
 * The record of the planted engine `id`, whose package exports `reader` under `PLANTED_REDACTION_READER` and whose
 * manifest names it, its engine changed further by `options.edit`, composed with the row `options.row` says
 * (`granted` by default), its grants changed by `options.grants`, or by what `options.grants` answers for the admitted
 * manifest where a grant reads it (a language digest).
 */
export function commandRedactionRecord(
  id: string,
  reader: ProviderFunction,
  options: {
    readonly edit?: (engine: EditableEngine) => void;
    readonly row?: PlantedRedactionRow;
    readonly grants?: Partial<RegisterGrants> | ((manifest: ProviderManifest) => Partial<RegisterGrants>);
  } = {},
): EngineRecord {
  const manifest = admittedManifest(id, (engine) => {
    namingRedactionReader(engine);
    options.edit?.(engine);
  });
  const pkg = admittedFor(`acme-${id}`, manifest, { functions: { [id]: { [PLANTED_REDACTION_READER]: reader } } });
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the fixture manifest states no SQL text");
  const row = options.row ?? "granted";
  const rows =
    row === "absent"
      ? []
      : [
          packageRow(row === "other-digest" ? { ...pkg, digest: generatedDigest() } : pkg, id, {
            redaction: { kind: "command", reader: PLANTED_REDACTION_READER },
            grammarSha256:
              row === "other-grammar" ? generatedDigest().slice("sha256:".length) : grammarSha256(sqlText.grammar),
            ...(typeof options.grants === "function" ? options.grants(manifest) : options.grants),
          }),
        ];
  const catalog = composeServerCatalog([pkg], [], parseGrantRegister(rows, LEGACY_ENGINE_IDS));
  const record = catalog.engines.get(id);
  if (record === undefined) throw new Error(`the planted catalog composed no record of ${id}`);
  return record;
}
