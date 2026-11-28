/**
 * A browser's copy of a client catalog that serves one planted package engine whose editor facts are its own: the bundled
 * query dialect whose row states request templates, read at run time from the bundled records (the one engine whose
 * `client.editor.dialect.generators` is not null), with that dialect's tab editor and editor language copied so the
 * composition admits it, a commit keyword and a consent deadline whose texts carry markers generated at run time, and
 * no SQL text, SQL writing or migration DDL. No engine id, driver or dialect name of Studio's is written here.
 *
 * Built as ./planted-client-catalog builds its catalog: the server's composer over a package built in memory
 * (./package-catalog), read through `clientCatalogOf` and the canonical text parsed back. Kept apart from
 * ./engine-catalog, which every reader test imports, so those tests load no admission or composer.
 */
import { randomUUID } from "node:crypto";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ProviderCapabilities } from "@/lib/db/types";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { gateHoldsGrammar } from "@/lib/sql/dangerous-query";
import { agentRailOfRecords } from "./bundled-agent-registry";
import { bundledClientCatalog } from "./engine-catalog";
import { composedCapabilities } from "./generator-engine";
import { admittedFor, admittedManifest } from "./package-catalog";

/** The planted engine's id: a fixture id, never one the bundled catalog serves. */
export const PLANTED_EDITOR_ENGINE_ID = "acmeeditorjson";

/** A planted editor engine's catalog and the facts its declaration states, each read back by a test. */
export interface PlantedEditorEngine {
  /** The browser's copy: the bundled engines, then the planted one. */
  readonly catalog: ClientCatalog;
  /** The planted engine's entry in `catalog`. */
  readonly engine: ClientEngine;
  /** The bundled engine whose dialect row the planted one states. */
  readonly source: ClientEngine;
  /** What provider-meta answers the planted engine: its record's composed capabilities. */
  readonly capabilities: ProviderCapabilities;
  readonly commitKeyword: string;
  readonly consentDeadline: { readonly chip: string; readonly sentence: string };
}

/** A marker generated at run time, of the letters and digits a commit keyword may hold. */
function keywordMarker(): string {
  return `K${randomUUID().replaceAll("-", "")}`.slice(0, 32);
}

/** The planted engine `PLANTED_EDITOR_ENGINE_ID` beside the bundled engines. */
export function plantedEditorEngine(): PlantedEditorEngine {
  // Read from the bundled records rather than the browser's copy: the composer compares a stated row with Studio's by
  // its JSON text, and the canonical text the copy is parsed from orders every object's keys.
  const templated = [...LEGACY_ENGINES.values()].filter(
    (record) => (record.client.editor.dialect?.generators ?? null) !== null,
  );
  if (templated.length !== 1) {
    throw new Error(`the bundled catalog states request templates in ${templated.length} dialect rows, not one`);
  }
  const record = templated[0] as NonNullable<(typeof templated)[number]>;
  const source = bundledClientCatalog().engines.find(({ id }) => id === record.id) as ClientEngine;
  const { editor } = record.client;
  const { tabType, ...row } = editor.dialect as NonNullable<typeof editor.dialect>;
  const commitKeyword = keywordMarker();
  const consentDeadline = { chip: `chip-${randomUUID()}`, sentence: `sentence-${randomUUID()}` };

  const manifest = admittedManifest(PLANTED_EDITOR_ENGINE_ID, (engine) => {
    engine.editor = {
      ...engine.editor,
      commitKeyword,
      consentDeadline,
      dialect: { name: tabType, ...row },
      language: {
        queryLanguage: editor.queryLanguage,
        monacoId: editor.tabEditor.monacoId,
        accent: editor.language.accent,
        console: editor.language.console,
      },
    };
    (engine as Record<string, unknown>).sqlText = null;
    (engine as Record<string, unknown>).sqlWriting = null;
    (engine as Record<string, unknown>).migrationDdl = null;
  });
  const server = composeServerCatalog(
    [admittedFor(`acme-editor-${randomUUID()}`, manifest)],
    [],
    STUDIO_GRANT_REGISTER,
  );
  const catalog: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, gateHoldsGrammar, agentRailOfRecords(server.engines)),
      "planted editor catalog",
    ),
  );
  const engine = catalog.engines.find(({ id }) => id === PLANTED_EDITOR_ENGINE_ID);
  const planted = server.engines.get(PLANTED_EDITOR_ENGINE_ID);
  if (engine === undefined || planted === undefined) {
    throw new Error(`the planted catalog serves no ${PLANTED_EDITOR_ENGINE_ID}`);
  }
  return { catalog, engine, source, capabilities: composedCapabilities(planted), commitKeyword, consentDeadline };
}

/** `T` with every member, at every depth, writable: what a crafted copy's edit changes. */
export type Writable<T> = T extends object ? { -readonly [K in keyof T]: Writable<T[K]> } : T;

/**
 * A copy of `base` changed by `edit`: a `structuredClone` of the catalog, so a case changes any fact of any engine
 * without touching `base` or a record.
 */
export function craftedCatalog(base: ClientCatalog, edit: (catalog: Writable<ClientCatalog>) => void): ClientCatalog {
  const copy = structuredClone(base) as Writable<ClientCatalog>;
  edit(copy);
  return copy;
}

/** A served engine of `catalog` by id, for a crafted copy's edit. */
export function engineIn(catalog: Writable<ClientCatalog>, id: string): Writable<ClientEngine> {
  const engine = catalog.engines.find((candidate) => candidate.id === id);
  if (engine === undefined) throw new Error(`the catalog serves no ${id}`);
  return engine;
}
