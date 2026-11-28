import { z } from "zod";
import { type ClientCatalog, engineRefusal } from "@/lib/catalog/client-catalog";
import { ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import type { DatabaseType, SavedQuery } from "@/lib/types";

// This schema loads in the browser. Even Zod's caught eval-capability probe
// violates the app's CSP, so disable JIT before constructing the object schema.
z.config({ jitless: true });

const savedQuerySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  query: z.string(),
  description: z.string().optional(),
  // A type that names an engine this Studio serves is imported. Any other value, missing, empty, not text, text that
  // names no served engine (FND-1) or an engine only refused packages name, refuses only its own entry: storage keeps
  // such an entry and Export all writes it as stored.
  connectionType: z.unknown().optional(),
  createdAt: z.string().pipe(z.coerce.date()),
  updatedAt: z.string().pipe(z.coerce.date()),
  tags: z.array(z.string()).optional(),
});

/**
 * An entry of a backup that is not imported because its `connectionType` names no engine this Studio serves, is
 * missing or empty, or is not text (`UnknownProviderError`), or names an engine only refused packages name
 * (`ProviderUnavailableError`, with the server's sentence, which names no package).
 */
export interface RefusedSavedQuery {
  readonly name: string;
  readonly error: UnknownProviderError | ProviderUnavailableError;
}

/** What a backup imports, and the entries it leaves out, both in file order. */
export interface SavedQueryBackup {
  readonly queries: SavedQuery[];
  readonly refused: readonly RefusedSavedQuery[];
}

/**
 * Validate the complete backup before any query is persisted, deciding each entry's type with `catalog`, the page's
 * engine catalog.
 *
 * An entry whose `connectionType` names an engine this Studio serves, a provider package's included, is imported. An
 * entry whose `connectionType` names no served engine, such as an engine of another Studio, or is missing, empty or
 * not text, is not imported: it is answered in `refused` with the `UnknownProviderError` that gives the reason (FND-1).
 * An entry whose `connectionType` names an engine only refused packages name is answered with the
 * `ProviderUnavailableError` the server raises for it, its codes and its sentence. The rest of the backup is imported.
 * An entry with any other invalid field refuses the whole backup.
 *
 * @throws {SyntaxError} When the text is not JSON.
 * @throws {z.ZodError} When the backup is not a list of valid entries.
 */
export function parseSavedQueries(catalog: ClientCatalog, text: string): SavedQueryBackup {
  const entries = z.array(savedQuerySchema).parse(JSON.parse(text));
  const queries: SavedQuery[] = [];
  const refused: RefusedSavedQuery[] = [];
  for (const entry of entries) {
    const refusal = engineRefusal(catalog, entry.connectionType);
    if (refusal === null) {
      // `engineRefusal` answers null only for an id the catalog serves, a package's included; the type stays the
      // published `DatabaseType`, as `DatabaseConnection.type` does.
      queries.push({ ...entry, connectionType: entry.connectionType as DatabaseType });
    } else if (refusal.reason === "unavailable") {
      refused.push({
        name: entry.name,
        error: new ProviderUnavailableError(refusal.sentence, refusal.typeId, refusal.codes),
      });
    } else {
      refused.push({ name: entry.name, error: new UnknownProviderError(refusal) });
    }
  }
  return { queries, refused };
}
