/**
 * Plan mode's reading of a run's drafted statement on the server. Server-only: it reads the served catalog.
 *
 * The draft is read with the fence tags of the very catalog GET /api/engines serves the browser
 * (`servedClientCatalog`), composed once per installed catalog (`clientFenceTags`), so the rail's "Apply to editor"
 * control and the recorded draft agree on every served engine's tags, a provider package's id and aliases included. A
 * read while boot composes the catalog, or after a boot that did not finish, is `servedClientCatalog`'s named refusal,
 * never an answer composed without the catalog.
 */
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { type PlanStatementDraft, readPlanStatement } from "./plan-draft";

/**
 * The statement, the refusal, or neither in `text`, a plan run's closing prose on a connection of `engine`: a block
 * tagged for another engine is not its draft, and an unfenced statement ends under the grammar `engine`'s record reads
 * statements under (`EngineRecord.statementGrammar`), the compatibility grammar for an engine that declares no SQL
 * text.
 *
 * @throws {ClientCatalogOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {ClientCatalogBootUnfinishedError} After a boot that ended by an error before it installed the catalog.
 */
export function readServedPlanStatement(text: string, engine: EngineRecord): PlanStatementDraft {
  return readPlanStatement(text, clientFenceTags(servedClientCatalog().catalog), {
    engine: engine.id,
    grammar: engine.statementGrammar ?? resolveSqlGrammar(),
  });
}
