/**
 * The composition of the server's engine catalog (./server-catalog) from the
 * provider packages boot admitted and the ones it refused. The boot (src/lib/provider-host/boot.ts), the published
 * library's admission of the packages its build composed (src/lib/provider-host/composed-admission.ts and
 * library-admission.ts) and tests import it; the VS Code backend carries it through that boot, which its start runs
 * over Studio's bundled providers directory.
 *
 * `catalogConflicts(admitted, register)` reads the rules across the whole set that admitting each package on its own
 * cannot see, over Studio's held editor languages, every admitted declaration and each one's row of `register`, which boot
 * reads as Studio's grant register with the admitted packages' grants (an operator package's lock grants, a bundled
 * package's manifest grants), at once, and answers, for each rule, the claimants that do not keep the name: a package
 * Studio's own distribution ships keeps it against one it does not, so only the other one is answered, while two shipped
 * packages, and two that are not, are both answered (`yieldsTo`). The answer is the same for every order of the packages.
 * Boot hands the rules, beside the packages it imported, each one it did not because none of its engines is in use, read
 * by its manifest and its grants as the others are, so who keeps a name does not depend on which engines are in use, but
 * for a package whose import would fail, which nobody knows before it runs; an admitted package is either of them here:
 * - `engine-id`: an engine id another admitted package serves;
 * - `fence-alias`: a fence alias that is another admitted package's alias, or another
 *   admitted package's engine id, the package serving that engine a claimant too;
 * - `query-dialect`, `tab-type` and `editor-language`: a query dialect row, a tab type's editor language or an editor
 *   language's accent, console, console data, tokenizer data or completion data stated otherwise than Studio holds it
 *   (`HELD_DIALECT_EDITORS` and `HELD_EDITOR_LANGUAGES`; Studio holds no query dialect row); a key Studio does not
 *   hold is read against the shipped claimants of it where they all state it alike, and refuses every admitted claimant
 *   where they do not, or where none is shipped and the claimants differ. A tokenizer
 *   and completion table an engine states together beside a held editor language are its own, read for its editors'
 *   completion alone, so the projection leaves them out of that language's facts (`HELD_LANGUAGE_IDS`);
 * - `statement-language`: a statement language an admitted engine is granted as its own data's name (its register row
 *   reviewing that data) that another admitted engine is granted; a name no row grants is not read, since no registry
 *   composes it;
 * - `mcp-tool`: the MCP statement tool of a statement language an admitted engine is granted as its own data's name
 *   that another admitted engine's granted language states; the module languages' tools, which only the agent holds,
 *   are read by `moduleMcpToolConflicts` from the list boot's caller hands it;
 * - `paste-scheme`: a scheme an admitted engine's paste URL form lists that another admitted package's URL form lists;
 *   and, for an engine whose paste is no catch-all, a prefix it claims (its named reader's declared claims, or its URL
 *   form's schemes written `<scheme>://`) that is a prefix of, or starts with, a prefix another admitted package's
 *   engine that is no catch-all claims, so two such rows never claim one text. A row the walk never reached would
 *   still put its format in the Paste URL box and its scheme on the login page; a catch-all's claims are not compared,
 *   since it is offered a text only after every other row.
 * - `state-directory`: a state directory name or variable an admitted package's manifest states
 *   (`runtime.stateDirectory`) that another admitted package states, names compared as written; every admitted package that states one is a claimant, whether or not
 *   Studio's distribution ships it and so hands it the directory.
 * A conflict carries the package's name, version and rule, never an alias, dialect, language, tool, scheme, id, or
 * state directory name or variable. `conflictHolders(conflict, admitted, conflictsOf)` answers the packages that hold
 * the name, which the refusal names beside the one it refuses.
 *
 * `moduleMcpToolConflicts(admitted, register, moduleMcpTools)` reads the `mcp-tool` rule against the module languages'
 * MCP statement tools, the agent's facets (`MODULE_MCP_TOOLS` in src/lib/agent/languages/mcp.ts), which src/lib/db does
 * not import, so boot's caller hands them (src/instrumentation.ts, through `admitProvidersAtBoot`).
 * `composeServerCatalog`'s re-check reads `catalogConflicts` only: a catalog composed past the boot with such a package
 * fails MCP's composition by name (`declaredMcpFacets` in src/lib/agent/languages/declared-mcp.ts), the host defect it
 * always was.
 *
 * `composeServerCatalog(admitted, refused, register, unloaded, inUse)` composes one record per admitted engine in use
 * (`EngineRecord` in ./server-catalog): it projects the admitted declarations with the same projections Studio's
 * generator projects its own declarations with (./engine-catalog/projection), composes each engine's field rules
 * (`packageFieldRules` in ./connection-form), grants each engine's claims through Studio's grant reader
 * (`grantEngineClaims` in ./claim-grants, read through `packageEngineGrants`, the set rules' reading too) with its row
 * of `register`, the row keyed by its package's name, version and
 * digest, or with none where the register holds none, so each claim is granted at its restrictive value, its SQL text
 * claims with the digest of the grammar it declares (`declaredSqlTextRequest`), so a row grants them only for the
 * grammar it reviewed, or, for an engine that leaves its `sqlText` out, with the restrictive request, which holds no
 * digest, so no row reviews a grammar for it and its record holds no statement grammar (a row reviewing no grammar may
 * still grant it `readsSqlText: false` and `decidesAlone` under its language data), and its statement language and the
 * claims that loosen the confirmation gate with the digest of the statement language data it declares
 * (`declaredLanguageDataRequest`), so a row grants them only for the data it reviewed, compiles its statement language
 * row from that data, composed once by the SDK (`composeStatementLanguageData`: none where it leaves it out), with
 * `statementLanguageRow` in ./statement-language-row, and holds the composed data itself by reference, reads its
 * grammar's explain claim under either value, composes its client facts from its declaration with the client facts
 * projection (`projectClientFacts`, through its composer `clientFactsOf`), how its plan is asked read of its declared
 * plan (`declaredPlanOffer`), composes its SQL
 * writing from the shared SQL writing functions its declaration names, or Studio's standard row where it takes that by
 * name (`composeSharedSqlWriting` in ./sql-writing),
 * takes each its relatives, the compatibility entries for it whose product is not its display name
 * (`declaredRelatives`), and gives each the
 * package's source, its digest and the session its declaration states, the state directory its manifest states
 * (`runtime.stateDirectory`) where Studio's own distribution ships the package and none otherwise, its grants then
 * refusing every open of an engine of any other package that states one, and the offers of an engine served through the
 * provider contract (`packageOffers`: a read-only statement session exactly where its package's console execute honours
 * `readOnly`, an SSH tunnel exactly where its composed grant takes one, host files exactly where its declaration
 * names a host path field and its register row names every one its grant holds (`hostFilesGranted` in
 * ./claim-grants), the key scan exactly where its package offers `objects.keyScan`, Test Connection's cautions exactly
 * where its declaration states `cautions`, the unbounded page exactly where Studio writes its pages for the editor, a
 * plan exactly where `packagePlanOffer` offers one, the column profile exactly where `packageProfileOffer` offers it,
 * a key tab's `database` exactly where `packageDatabaseOffer` offers it, `PACKAGE_OFFERS` otherwise), logging once that a
 * declared explain format is withheld a plan for a reason an operator can read (`PLAN_NOT_OFFERED`) and that a walk's
 * numbered database is withheld from editor statements where the grant opens a local file (`DATABASE_NOT_OFFERED`), and
 * composes once whether Studio
 * writes its pages (`composeHostPaging` in ./host-paging: where its declaration states `sqlText.paging`, its row reviewed
 * the grammar it declares and its grants read its text as SQL), logging once that it does not where the engine states
 * paging under a grammar no register row reviewed (`PAGING_NOT_HONOURED`), and composes once the read query forms
 * `run_read_query` reads (`composeReadQueryForms` in src/lib/sql/read-query-forms.ts: where its declaration states
 * `sqlText.readQueryForms` under a grammar its row reviewed and whose text its grants read as SQL, and Studio writes its
 * pages or the forms state the session's own), logging once that the tool does not serve forms it states otherwise
 * (`READ_QUERY_FORMS_NOT_SERVED`). The
 * boot hands it the register its admission answers, Studio's register `STUDIO_GRANT_REGISTER` with each operator
 * package's lock grants and each bundled package's manifest grants as its package rows; a test may hand it a register of its own. It maps each engine a
 * refused package's lock entry names to the codes it was refused with. An engine of an admitted package for which
 * `inUse` answers false gets no record: the catalog keeps how its connection fields are stored
 * (`fieldClassesWithoutRecord`) and what its manifest states that a surface names it by (`unusedEngineOf`), never the
 * manifest. Of a package handed as `unloaded`, one on the server whose code was not loaded, it keeps the same where no
 * refused package names the engine, and the connection fields alone where one does. Every table keyed by engine
 * id is transposed into each engine's own frozen record and the engines are kept in Maps, so no engine-keyed plain
 * object is read by a client's value.
 */
import type { GrantRegister, RegisterRow } from "@/lib/grant-register";
import { type ConfirmationConnection, declaredExplainFormats } from "@libredb/provider-sdk/calls";
import {
  absentReading,
  type Calls,
  type ComposedAgentCuratedReading,
  type ComposedCalls,
  composeCalls,
  composeMaintenance,
  composeObjectModel,
  type ComposedStatementLanguageData,
  composeStatementLanguageData,
  type EngineDeclaration,
  type ProviderManifest,
} from "@libredb/provider-sdk/manifest";
import { CATALOG_CONFLICT_RULES, type CatalogConflictRule } from "@/lib/provider-host/provider-refusals";
import { readPackageConfirmation } from "@/lib/provider-host/package-functions";
import {
  type ConnectionFieldRequest,
  type EngineGrants,
  grantConnectionFieldClasses,
  grantEngineClaims,
  hostFilesGranted,
  type LanguageDataRequest,
  type SqlTextRequest,
} from "./claim-grants";
import { type ComposedPaste, composeConnection, composeFormEntry, composeStringEntry } from "./connection-compose";
import { composeSqlSegments } from "./sql-segments-compose";
import { packageFieldRules } from "./connection-form";
import { grammarSha256 } from "./grammar-digest";
import { engineLanguageSha256 } from "./language-digest";
import { grammarFromFacts } from "./sql-grammar";
import { composeHostPaging } from "./host-paging";
import { compileHostReading } from "./connection-field-rules";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { composeReadQueryForms } from "@/lib/sql/read-query-forms";
import { logger } from "@/lib/logger";
import { composeSharedSqlWriting } from "./sql-writing";
import { statedConsole, statementLanguageRow } from "./statement-language-row";
import { composeDeclaredFieldRoles } from "./declared-field-roles";
import {
  type ComposedEditorPlan,
  composeEditorFacts,
  declaredPlanOffer,
  dialectEntryOf,
  projectCatalog,
  projectClaimRequests,
  projectClientFacts,
  projectConnectionForms,
  projectConnectionTables,
  projectQueryEditorFacts,
  type QueryDialectEntry,
} from "./engine-catalog/projection";
import { HELD_DIALECT_EDITORS, HELD_EDITOR_LANGUAGES } from "./held-editor-languages";
import type {
  DeclaredRelative,
  EngineConnectionTables,
  EngineId,
  EngineOffers,
  EngineRecord,
  ServerCatalog,
  ServerPlanOffer,
  ServingPackage,
  UnusedEngine,
} from "./server-catalog";

/**
 * What an engine an admitted package serves offers where its package takes no read-only execute, offers no key scan and
 * no object edit and runs no editor statement, its walk names no numbered database a key tab's statement runs in, its
 * composed grant takes no SSH tunnel, its register row grants it no host file, its
 * declaration states no caution and its package offers no Test Connection check, Studio writes none of its pages and
 * offers it no plan and no column profile: nothing beyond the provider contract's own calls.
 */
const PACKAGE_OFFERS: EngineOffers = Object.freeze({
  explain: false,
  database: false,
  unboundedPage: false,
  sshTunnel: false,
  hostFiles: false,
  testCautions: false,
  columnProfile: false,
  objectEdit: false,
  keyScan: false,
  readOnlyStatements: false,
  editorStatements: false,
});

/**
 * Every package engine's offers, keyed by whether its package's console execute honours `readOnly`, whether its composed
 * grant takes an SSH tunnel, whether its package offers `objects.keyScan`, whether it offers `objects.edit`, whether its
 * console execute serves the
 * editor's session, whether its declaration states cautions or its package offers a Test Connection check, whether
 * Studio writes its pages for the editor, whether Studio offers it a plan, whether Studio offers it the column profile,
 * whether its register row grants it host files and whether a key tab's statement runs in the numbered database its
 * walk names: `PACKAGE_OFFERS` with a read-only statement session, an SSH tunnel, the key scan, the object edit, the
 * editor statement, Test Connection's cautions, the unbounded page, the plan, the column profile, host files and the
 * `database` field where each holds, each frozen once.
 */
const PACKAGE_OFFERS_BY_FACET: ReadonlyMap<string, EngineOffers> = new Map(
  [false, true].flatMap((readOnlyStatements) =>
    [false, true].flatMap((sshTunnel) =>
      [false, true].flatMap((keyScan) =>
        [false, true].flatMap((objectEdit) =>
          [false, true].flatMap((editorStatements) =>
            [false, true].flatMap((testCautions) =>
              [false, true].flatMap((unboundedPage) =>
                [false, true].flatMap((explain) =>
                  [false, true].flatMap((columnProfile) =>
                    [false, true].flatMap((hostFiles) =>
                      [false, true].map((database): [string, EngineOffers] => [
                        `${readOnlyStatements}/${sshTunnel}/${keyScan}/${objectEdit}/${editorStatements}/${testCautions}/${unboundedPage}/${explain}/${columnProfile}/${hostFiles}/${database}`,
                        Object.freeze({
                          ...PACKAGE_OFFERS,
                          readOnlyStatements,
                          sshTunnel,
                          keyScan,
                          objectEdit,
                          editorStatements,
                          testCautions,
                          unboundedPage,
                          explain,
                          columnProfile,
                          hostFiles,
                          database,
                        }),
                      ]),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  ),
);

/**
 * Why Studio offers a package engine that declares an explain format no plan, as the composition's log line names it:
 * no register row reviewed the grammar it declares, Studio reads its text as not SQL, or its plan is asked by request
 * (`PlanOffer.asked`: it names no plan statement function) and its console execute does not honour the request field
 * `plan`.
 */
const PLAN_WITHHELD_REASONS = Object.freeze({
  unreviewed: "no register row reviewed the grammar it declares",
  notSql: "Studio reads its text as not SQL",
  planNotHonoured: "its format is planned by request and its console execute does not honour plan",
} as const);

/**
 * Whether Studio offers a plan of a package engine's statement, and where an
 * engine that declares a format is withheld one for a reason an operator can read, that reason. `formats` are the
 * explain formats the engine declares (`declaredExplainFormats`: its explain format, then the other formats a session may
 * state it measured), each planned as `plan`, the engine's one composed declaration, states, whatever its name: by a
 * built statement where it names a plan statement function (`editor.plan.statement`), and by request where it names
 * none. An engine that declares none, or whose execute serves only the read-only statement session
 * (`editorStatements` false), is withheld one with no reason to log: the first states none, and the
 * second's editor statements are refused by name before any open.
 *
 * A format whose plan is a built statement is offered, with `reviewedGrammar`, the statement grammar a register row
 * reviewed (`grants.reviewedStatementGrammar`), where a row reviewed one and `grants` say Studio reads its text as SQL: the statement the route sends is the engine's plan statement
 * function's, built under the engine's statement grammar and counted as one statement under it (`POST /api/db/query`),
 * so the grammar a register row reviewed is the one every plan of the engine is read under.
 *
 * A format planned by request is offered where `honoursPlan`, its console execute honouring the
 * request field `plan`, and where a register row reviewed the grammar or the statement language data the run gate reads
 * the statement under (`grants.reviewedGrammar` or `grants.reviewedLanguage`), whatever Studio reads of its text: the
 * route sends the editor's statement unchanged with `plan`, and only one the run gate admits without asking
 * (`gateRun`'s plan rule in src/lib/api/run-confirmation.ts), which no statement is under a reading no row reviewed.
 */
function packagePlanOffer(
  formats: readonly string[],
  plan: ComposedEditorPlan,
  grants: EngineGrants,
  reviewedGrammar: SqlGrammar | null,
  editorStatements: boolean,
  honoursPlan: boolean,
): { readonly offer: ServerPlanOffer | null; readonly withheld: string | null } {
  if (formats.length === 0 || !editorStatements) return { offer: null, withheld: null };
  const declared = declaredPlanOffer(plan);
  if (plan.statement === null) {
    if (!honoursPlan) return { offer: null, withheld: PLAN_WITHHELD_REASONS.planNotHonoured };
    if (!grants.reviewedGrammar && !grants.reviewedLanguage) {
      return { offer: null, withheld: PLAN_WITHHELD_REASONS.unreviewed };
    }
    return { offer: Object.freeze({ ...declared, asked: "request" }), withheld: null };
  }
  if (reviewedGrammar === null) return { offer: null, withheld: PLAN_WITHHELD_REASONS.unreviewed };
  if (!grants.readsSqlText) return { offer: null, withheld: PLAN_WITHHELD_REASONS.notSql };
  return { offer: Object.freeze({ ...declared, asked: "statement", grammar: reviewedGrammar }), withheld: null };
}

/**
 * Whether Studio offers the column profile of a package engine (`POST /api/db/profile`): exactly where `queryLanguage`,
 * its declaration's query language, is SQL, the one language the route writes a package's statements in,
 * where it writes its names with Studio's own SQL forms, `editorStatements`, its execute serving the editor's session,
 * which the route runs its reads on, and `withholds`, its declaration's
 * `editor.withholdsColumnProfile`, is absent, so an engine whose profile's full-column scans cost what a click should
 * not keeps the profile off its tables. An engine whose `dialect` row, composed once (`dialectEntryOf` in
 * ./engine-catalog/projection), offers the profile and names its package's
 * request functions with a count among them is offered it too, under the same execute and withholding: the route then
 * reads the documents its Generate Query request reads and the total its count request answers, both written by the
 * package's functions on Studio's server, and composes no statement of its own. The conditions are declared data, read
 * with no function table; an engine that misses one of them has stated the reason itself, so nothing is logged.
 */
function packageProfileOffer(
  queryLanguage: string,
  editorStatements: boolean,
  withholds: EngineDeclaration["editor"]["withholdsColumnProfile"],
  dialect: QueryDialectEntry | null,
): boolean {
  if (!editorStatements || withholds !== undefined) return false;
  if (queryLanguage === "sql") return true;
  return dialect !== null && dialect.offersColumnProfiling && dialect.requestFunctions?.count !== undefined;
}

/**
 * The offers of an engine of a package whose composed calls are `calls` (`composeCalls`): a read-only statement session
 * where its console execute honours `readOnly`, an execute that leaves its
 * honours out honouring none, an SSH tunnel where `tunnelGranted`, the engine's
 * composed grant taking one (`grants.sshTunnel` null, which holds only where its declaration offers one), so a record
 * offers a tunnel exactly where its grant takes it, whatever the grant's source, and the key scan where
 * its package offers `objects.keyScan`, a calls object that leaves the facet out offering none, the
 * object edit where it offers `objects.edit`, a calls object that leaves the facet out offering none, and the editor
 * statement where its console execute serves the editor's session, an execute that states no statement sessions
 * serving it, Test Connection's cautions where `testCautions`, its engine's declaration stating
 * `cautions` or its package offering `testConnection.check`, and the unbounded page where `hostPaged`,
 * its record stating that Studio writes its pages
 * (`EngineRecord.paging`), and its execute serves the editor's session, the plan where `planOffered`
 * (`packagePlanOffer`), the column profile where `profileOffered` (`packageProfileOffer`), and host files where
 * `hostFiles`, its declaration naming a host path field and its register row every one its grant holds
 * (`hostFilesGranted` in ./claim-grants), so core admits each file a connection's host path field names, and the
 * `database` field of an editor statement where `database` (`packageDatabaseOffer`). Each
 * answer is one of two thousand and forty-eight frozen objects, so the engines with the same facets share one offers
 * object.
 */
function packageOffers(
  calls: ComposedCalls,
  tunnelGranted: boolean,
  testCautions: boolean,
  hostPaged: boolean,
  planOffered: boolean,
  profileOffered: boolean,
  hostFiles: boolean,
  database: boolean,
): EngineOffers {
  const { honours } = calls.console.execute;
  const readOnly = honours.includes("readOnly");
  const keyScan = calls.objects.keyScan === "offered";
  const objectEdit = calls.objects.edit === "offered";
  const editorStatements = executeServesEditor(calls);
  const unboundedPage = hostPaged && editorStatements;
  const offers = PACKAGE_OFFERS_BY_FACET.get(
    `${readOnly}/${tunnelGranted}/${keyScan}/${objectEdit}/${editorStatements}/${testCautions}/${unboundedPage}/${planOffered}/${profileOffered}/${hostFiles}/${database}`,
  );
  if (offers === undefined) throw new Error("every facet combination has a package offers object");
  return offers;
}

/**
 * Whether Studio offers a package engine's editor statement the `database` field (`POST /api/db/query`), the numbered
 * database a key tab's statement runs in, applied to the resolved connection after the seed resolve and before the
 * confirmation gate and the open, and where an engine that states one is withheld it, whether it is: offered exactly
 * where `calls` offers `objects.keyScan`, `objectModel`'s walk states `database: "numbered"`, so the number names a
 * database the engine walks, and `grants` say the connection opens no local file. Where the grant opens one, the
 * connection's `database` names the file the open check admits (`admittedFile` in ./provider-files), so a number in
 * it would name another file: the field is withheld whatever the manifest states, and the composition logs it once
 * (`DATABASE_NOT_OFFERED`). The grant reads that the connection opens a local file for an engine no register row
 * names, so such an engine is withheld the field until an operator's row grants otherwise.
 */
function packageDatabaseOffer(
  calls: Calls,
  objectModel: EngineDeclaration["objects"],
  grants: EngineGrants,
): { readonly offered: boolean; readonly withheld: boolean } {
  const stated = calls.objects.keyScan === "offered" && objectModel?.keyScan?.database === "numbered";
  if (!stated) return { offered: false, withheld: false };
  if (grants.opensLocalFile) return { offered: false, withheld: true };
  return { offered: true, withheld: false };
}

/**
 * The curated readings a package engine's declared session holds its agent reading call to
 * (src/lib/provider-host/core/curated-reading.ts): the ones its statement language data, `data` as composed (null
 * where the engine leaves it out), states (`statementLanguageData.agent.readings`), only where `grants` name that data, `grants.statementLanguage` equal to its
 * name, which a register row grants only for the data it reviewed by its digest; none otherwise, so a reading the row
 * did not review is refused `request-reading-not-stated` at the host core, whatever the package offers. The same rule
 * as the agent's served languages (`servedLanguageData` in ./operations/served-language-data).
 */
function grantedReadings(
  data: ComposedStatementLanguageData | null,
  grants: EngineGrants,
): { readonly readings?: readonly ComposedAgentCuratedReading[] } {
  const readings = data?.agent?.readings;
  if (data === null || readings === undefined || grants.statementLanguage !== data.name) return {};
  return { readings };
}

/** Whether a package's console execute serves the editor's session: one that states no statement sessions does. */
function executeServesEditor(calls: Calls): boolean {
  const { sessions } = calls.console.execute;
  return sessions === undefined || sessions.includes("editor");
}

/** An admitted package as boot hands it to the composer. */
export type AdmittedForCatalog = ServingPackage;

/** A package boot refused, by its lock entry's name, version and engine ids, and the code it was refused with. */
export interface RefusedForCatalog {
  readonly name: string;
  readonly version: string;
  /** The engine ids its lock entry names, which the operator wrote, not the package. */
  readonly engines: readonly string[];
  readonly code: string;
}

/** A package a set rule refuses. */
export interface CatalogConflict {
  readonly name: string;
  readonly version: string;
  readonly rule: CatalogConflictRule;
}

/**
 * A package as its grants are read: the key its register row has, whether Studio's own distribution ships it, and its
 * validated manifest. An admitted package is one; the install screen reads a package a trial verified as one too
 * (src/lib/provider-install/grant-claims.ts).
 */
export type GrantedPackage = Pick<AdmittedForCatalog, "name" | "version" | "digest" | "bundled" | "manifest">;

/** One engine declaration of a package: an admitted one's, or one's that was not loaded. */
interface Claim {
  readonly pkg: GrantedPackage;
  readonly engine: EngineDeclaration;
}

/**
 * The record's host endpoint (`EngineConnectionTables.hostEndpoint`): a frozen copy of the declaration's
 * `connection.hostEndpoint`, each scheme copied as authored, a left-out default port left out, since the SDK's
 * `readHostEndpoint` is the one reader of the scheme, or null where the declaration states none. A form fact like the
 * TLS modes, no claim: it loosens no gate, since the URL's host and port are held to the same rules as a bare host's.
 */
function composedHostEndpoint(
  stated: EngineDeclaration["connection"]["hostEndpoint"],
): EngineConnectionTables["hostEndpoint"] {
  if (stated === undefined) return null;
  return Object.freeze({
    schemes: Object.freeze(
      stated.schemes.map(({ scheme, defaultPort }) =>
        Object.freeze({ scheme, ...(defaultPort === undefined ? {} : { defaultPort }) }),
      ),
    ),
  });
}

/**
 * The record's billed compute (`EngineConnectionTables.billedCompute`): a frozen copy of the declaration's
 * `connection.billedCompute`, each list copied, or null where the declaration states none. It loosens no gate: a
 * connection it names is sent fewer background requests, never more.
 */
function composedBilledCompute(
  stated: EngineDeclaration["connection"]["billedCompute"],
): EngineConnectionTables["billedCompute"] {
  if (stated === undefined) return null;
  if (stated.resumedWhen === "always") return Object.freeze({ resumedWhen: "always" });
  return Object.freeze({
    resumedWhen: "named",
    fields: Object.freeze([...stated.fields]),
    hostDomains: Object.freeze([...stated.hostDomains]),
  });
}

/**
 * The relatives `manifest` declares for `engine`: each compatibility entry for
 * the engine whose product is not the engine's display name, in manifest order, frozen. An entry naming the engine's
 * own product is its own claim, never a relative; one whose product differs is a compatible product, whatever its
 * versions, since the contract makes that the rule.
 */
function declaredRelatives(manifest: ProviderManifest, engine: EngineDeclaration): readonly DeclaredRelative[] {
  return Object.freeze(
    manifest.compatibility
      .filter((entry) => entry.engine === engine.id && entry.product !== engine.displayName)
      .map((entry) =>
        Object.freeze({
          product: entry.product,
          tested: Object.freeze(entry.tested.map(({ version }) => version)),
          notes: Object.freeze([...(entry.notes ?? absentReading("compatibility[].notes"))]),
        }),
      ),
  );
}

/** Each engine declaration of `packages`, with its package. */
function claimsOf<P extends GrantedPackage>(
  packages: readonly P[],
): { readonly pkg: P; readonly engine: EngineDeclaration }[] {
  return packages.flatMap((pkg) => pkg.manifest.engines.map((engine) => ({ pkg, engine })));
}

/** Code-unit order. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The packages each engine id and each fence alias of `claims` is stated by. */
function statedBy(claims: readonly Claim[], read: (engine: EngineDeclaration) => readonly string[]) {
  const stated = new Map<string, Set<GrantedPackage>>();
  for (const { pkg, engine } of claims) {
    for (const key of read(engine)) {
      const packages = stated.get(key) ?? new Set();
      packages.add(pkg);
      stated.set(key, packages);
    }
  }
  return stated;
}

/** The schemes `engine`'s paste URL form lists; none where its paste states no URL form. */
function urlFormSchemes(engine: EngineDeclaration): readonly string[] {
  const { paste } = composeStringEntry(engine.connection.connectionString);
  return paste !== null && "urlForm" in paste ? paste.urlForm.schemes.map(({ scheme }) => scheme) : [];
}

/**
 * The prefixes `paste` states (`composeStringEntry`): its named reader's declared claims, or its URL form's schemes, each
 * written `<scheme>://`; none for an engine that reads no paste.
 */
function statedPrefixes(paste: ComposedPaste | null): readonly string[] {
  if (paste === null) return [];
  return "urlForm" in paste ? paste.urlForm.schemes.map(({ scheme }) => `${scheme}://`) : paste.claims;
}

/** The prefixes `engine`'s paste claims where it is no catch-all (`statedPrefixes`), and none for a catch-all. */
function claimedPrefixes(engine: EngineDeclaration): readonly string[] {
  const { paste } = composeStringEntry(engine.connection.connectionString);
  return paste?.catchAll === true ? [] : statedPrefixes(paste);
}

/**
 * The packages of `claims` whose engine claims, where its paste is no catch-all (`claimedPrefixes`), a prefix that is a
 * prefix of, or starts with, a prefix an engine of another package it yields to claims (`yieldsTo`).
 */
function overlappingClaimants(claims: readonly Claim[]): ReadonlySet<GrantedPackage> {
  const stated = claims.flatMap(({ pkg, engine }) =>
    claimedPrefixes(engine).map((prefix) => ({ pkg, engine, prefix })),
  );
  const found = new Set<GrantedPackage>();
  for (const { pkg, prefix } of stated) {
    for (const other of stated) {
      const overlaps = other.prefix.startsWith(prefix) || prefix.startsWith(other.prefix);
      if (overlaps && other.pkg !== pkg && yieldsTo(pkg, other.pkg)) found.add(pkg);
    }
  }
  return found;
}

/**
 * The editor languages Studio holds, the keys of `HELD_EDITOR_LANGUAGES`: a tokenizer and completion table an engine
 * states together beside one of them are its own, read for its editors' completion alone, so the projections leave
 * them out of the language's shared facts and compose them into that engine's client facts alone.
 */
const HELD_LANGUAGE_IDS: readonly string[] = Object.freeze(Object.keys(HELD_EDITOR_LANGUAGES));

/**
 * Whether `pkg` is refused for a name `other` claims too: always, but where Studio's own distribution ships `pkg` and
 * not `other`, so a package an operator adds never stops an engine Studio ships.
 */
function yieldsTo(pkg: GrantedPackage, other: GrantedPackage): boolean {
  return other.bundled || !pkg.bundled;
}

/** Whether `packages` holds a package other than `pkg` that `pkg` yields to. */
function another(packages: ReadonlySet<GrantedPackage> | undefined, pkg: GrantedPackage): boolean {
  return packages !== undefined && [...packages].some((other) => other !== pkg && yieldsTo(pkg, other));
}

/**
 * The query dialect rows Studio holds of its own: none, so every admitted claimant of a dialect key is compared with the
 * other claimants of it alone.
 */
const NO_HELD_QUERY_DIALECTS: Readonly<Record<string, unknown>> = Object.freeze({});

/**
 * The editor facts `claims` state under each key, read by `read` from each engine's own projection, with Studio's held
 * record `held` as the reference: each claimant whose fact differs from the reference. For a key Studio does not hold
 * the reference is what the claimants its distribution ships state, or every claimant where it ships none; where those
 * differ among themselves there is no reference, and each claimant of the key is answered.
 */
function editorFactClaimants(
  claims: readonly Claim[],
  read: (facts: ReturnType<typeof projectQueryEditorFacts>) => Readonly<Record<string, unknown>>,
  held: Readonly<Record<string, unknown>>,
): GrantedPackage[] {
  const stated = new Map<string, { pkg: GrantedPackage; text: string }[]>();
  for (const { pkg, engine } of claims) {
    for (const [key, value] of Object.entries(read(projectQueryEditorFacts(engine, HELD_LANGUAGE_IDS)))) {
      stated.set(key, [...(stated.get(key) ?? []), { pkg, text: JSON.stringify(value) }]);
    }
  }
  const refused: GrantedPackage[] = [];
  for (const [key, claimants] of stated) {
    const shipped = claimants.filter(({ pkg }) => pkg.bundled);
    const references = Object.hasOwn(held, key)
      ? new Set([JSON.stringify(held[key])])
      : new Set((shipped.length > 0 ? shipped : claimants).map(({ text }) => text));
    for (const { pkg, text } of claimants) {
      if (references.size > 1 || !references.has(text)) refused.push(pkg);
    }
  }
  return refused;
}

/**
 * The grants of admitted engine `engine` of package `pkg`: its row of `register`, keyed by its package's name, version
 * and digest, read by Studio's grant reader. The one reading of an admitted engine's grants, at the set rules and at
 * composition. Each projection reads the engine's own declaration alone, so a set still holding a repeated engine id is
 * read (the projections refuse a repeated id), so it grants exactly what a projection over the whole set grants.
 */
function packageEngineGrants(claim: Claim, register: GrantRegister): EngineGrants {
  return grantsUnderRow(claim, claimRow(claim, register), declaredSqlTextRequest(claim.engine));
}

/** The row of `register` for engine `engine` of admitted package `pkg`, keyed by its name, version and digest. */
function claimRow({ pkg, engine }: Claim, register: GrantRegister): RegisterRow | null {
  return register.rowFor({ package: { name: pkg.name, version: pkg.version, digest: pkg.digest }, engine: engine.id });
}

/**
 * The grants of admitted engine `engine` of package `pkg` under `row`, or at every claim's restrictive value where
 * `row` is null, for `sqlText`, its declared SQL text request (`declaredSqlTextRequest`), with its package's state
 * directory claim: whether its manifest states one, and whether Studio's own distribution ships the package; and
 * whether its manifest states a metadata endpoint.
 */
function grantsUnderRow({ pkg, engine }: Claim, row: RegisterRow | null, sqlText: SqlTextRequest): EngineGrants {
  return grantEngineClaims(
    engine.id,
    projectClaimRequests([engine])[engine.id],
    sqlText,
    declaredLanguageDataRequest(engine),
    declaredConnectionFieldRequest(engine),
    row,
    { stated: pkg.manifest.runtime.stateDirectory !== undefined, shipped: pkg.bundled },
    pkg.manifest.runtime.metadataEndpoint !== undefined,
  );
}

/** The members of `EngineGrants` that grant nothing: what the row reviewed, and what the declaration requests. */
const NO_GRANT_MEMBERS: ReadonlySet<string> = new Set([
  "reviewedGrammar",
  "reviewedStatementGrammar",
  "reviewedLanguage",
  "requestsStatementLanguage",
]);

/**
 * The claims of engine `engineId` of admitted package `pkg` that its row of `register` loosens: each member of its
 * grants, `packageEngineGrants`' reading, whose value differs, compared as JSON, from the value it reads with no row,
 * the four members that grant nothing (`reviewedGrammar`, `reviewedStatementGrammar`, `reviewedLanguage`,
 * `requestsStatementLanguage`) left out, and `hostPathFields`
 * where the row grants the engine host files (`hostFilesGranted` in ./claim-grants), which the comparison cannot see,
 * since the grant is the same union with the row and without it; by name in code-unit order, each name once. Boot names
 * each claim an operator's lock grant loosens by it (src/lib/provider-host/boot.ts); it answers names only, never a
 * value.
 *
 * @throws {Error} When `pkg` declares no engine `engineId`.
 */
export function loosenedClaims(pkg: GrantedPackage, engineId: string, register: GrantRegister): readonly string[] {
  return loosenedClaimValues(pkg, engineId, register).map(({ member }) => member);
}

/** A claim a row loosens: its member, its value under the row, and its value where no row exists, its restrictive one. */
export interface LoosenedClaim {
  readonly member: string;
  readonly granted: unknown;
  readonly restrictive: unknown;
}

/**
 * The claims `loosenedClaims` names, in its order, each with its value under the engine's row of `register` and its
 * restrictive value, read with no row. `hostPathFields`, named where the row grants the engine host files, has one
 * value both ways, the union the gate admits.
 *
 * @throws {Error} When `pkg` declares no engine `engineId`.
 */
export function loosenedClaimValues(
  pkg: GrantedPackage,
  engineId: string,
  register: GrantRegister,
): readonly LoosenedClaim[] {
  const engine = pkg.manifest.engines.find(({ id }) => id === engineId);
  if (engine === undefined) throw new Error(`${pkg.name} ${pkg.version} declares no engine ${engineId}`);
  const claim = { pkg, engine };
  const row = claimRow(claim, register);
  const sqlText = declaredSqlTextRequest(engine);
  const grants = grantsUnderRow(claim, row, sqlText);
  const granted: Readonly<Record<string, unknown>> = grants;
  const restrictive: Readonly<Record<string, unknown>> = grantsUnderRow(claim, null, sqlText);
  const loosened = new Set(
    Object.keys(granted).filter(
      (member) =>
        !NO_GRANT_MEMBERS.has(member) && JSON.stringify(granted[member]) !== JSON.stringify(restrictive[member]),
    ),
  );
  if (hostFilesGranted(engine.connection.hostPathFields, grants.hostPathFields, row)) loosened.add("hostPathFields");
  return Object.freeze(
    [...loosened]
      .sort(byText)
      .map((member) => Object.freeze({ member, granted: granted[member], restrictive: restrictive[member] })),
  );
}

/** An admitted engine granted its own data's statement language: the language's name and its MCP tool, or null. */
interface GrantedLanguage {
  readonly claim: Claim;
  readonly name: string;
  readonly tool: string | null;
}

/**
 * Each engine of `claims` granted, by its row of `register`, the statement language its own data names. Only an engine
 * stating data is read: a package's own name is granted only as its data's name, the selection the agent's registries
 * compose by (`servedLanguageData` in ./operations/served-language-data).
 */
function grantedLanguages(claims: readonly Claim[], register: GrantRegister): GrantedLanguage[] {
  const granted: GrantedLanguage[] = [];
  for (const claim of claims) {
    const data = composeStatementLanguageData(claim.engine.statementLanguageData);
    if (data !== null && packageEngineGrants(claim, register).statementLanguage === data.name) {
      granted.push({ claim, name: data.name, tool: data.agent?.mcp?.tool ?? null });
    }
  }
  return granted;
}

/**
 * `conflicts` sorted by name and then rule, frozen: the one order every set rule answers in, which boot reads too
 * when it merges the rules' answers.
 */
export function sortedConflicts(conflicts: Iterable<CatalogConflict>): readonly CatalogConflict[] {
  return Object.freeze(
    [...conflicts].sort(
      (a, b) =>
        byText(a.name, b.name) || CATALOG_CONFLICT_RULES.indexOf(a.rule) - CATALOG_CONFLICT_RULES.indexOf(b.rule),
    ),
  );
}

/**
 * Each admitted package of `admitted` whose manifest states a state directory name or variable that another admitted
 * package it yields to states (`yieldsTo`), in `admitted`'s order.
 */
function stateDirectoryClaimants(admitted: readonly GrantedPackage[]): GrantedPackage[] {
  const stating = admitted.flatMap((pkg) => {
    const declared = pkg.manifest.runtime.stateDirectory;
    return declared === undefined ? [] : [{ pkg, declared }];
  });
  return stating
    .filter(({ pkg, declared }) =>
      stating.some(
        (other) =>
          other.pkg !== pkg &&
          yieldsTo(pkg, other.pkg) &&
          (other.declared.name === declared.name || other.declared.environment === declared.environment),
      ),
    )
    .map(({ pkg }) => pkg);
}

/** A refusal of `pkg` by `rule` into `found`, keyed so each package and rule is held once. */
function refuseInto(found: Map<string, CatalogConflict>, pkg: GrantedPackage, rule: CatalogConflictRule): void {
  found.set(`${pkg.name}\u0000${rule}`, Object.freeze({ name: pkg.name, version: pkg.version, rule }));
}

/**
 * Every admitted package a set rule refuses, by each rule it breaks, sorted by name and then rule, each once. Pure: it
 * reads `admitted`, `register`, the grant register each admitted engine's statement language grant is read from, and
 * Studio's held editor tables only.
 */
export function catalogConflicts(
  admitted: readonly GrantedPackage[],
  register: GrantRegister,
): readonly CatalogConflict[] {
  const claims = claimsOf(admitted);
  const ids = statedBy(claims, (engine) => [engine.id]);
  const aliases = statedBy(claims, (engine) => composeEditorFacts(engine.editor).fenceAliases);
  const pasteSchemes = statedBy(claims, urlFormSchemes);
  const found = new Map<string, CatalogConflict>();
  const refuse = (pkg: GrantedPackage, rule: CatalogConflictRule) => refuseInto(found, pkg, rule);
  for (const { pkg, engine } of claims) {
    if (another(ids.get(engine.id), pkg)) refuse(pkg, "engine-id");
    for (const alias of composeEditorFacts(engine.editor).fenceAliases) {
      const servedElsewhere = ids.get(alias);
      if (another(aliases.get(alias), pkg) || another(servedElsewhere, pkg)) refuse(pkg, "fence-alias");
      for (const other of servedElsewhere ?? []) {
        if (other !== pkg && yieldsTo(other, pkg)) refuse(other, "fence-alias");
      }
    }
    for (const scheme of urlFormSchemes(engine)) {
      if (another(pasteSchemes.get(scheme), pkg)) refuse(pkg, "paste-scheme");
    }
  }
  for (const pkg of overlappingClaimants(claims)) refuse(pkg, "paste-scheme");
  const editorRules = [
    ["query-dialect", (facts) => facts.queryDialects, NO_HELD_QUERY_DIALECTS],
    ["tab-type", (facts) => facts.dialectEditors, HELD_DIALECT_EDITORS],
    ["editor-language", (facts) => facts.editorLanguages, HELD_EDITOR_LANGUAGES],
  ] as const satisfies readonly (readonly [
    CatalogConflictRule,
    (facts: ReturnType<typeof projectQueryEditorFacts>) => Readonly<Record<string, unknown>>,
    Readonly<Record<string, unknown>>,
  ])[];
  for (const [rule, read, held] of editorRules) {
    for (const pkg of editorFactClaimants(claims, read, held)) refuse(pkg, rule);
  }
  const granted = grantedLanguages(claims, register);
  for (const { claim, name, tool } of granted) {
    // Two engines of one package are two claims, and a package yields to itself, so such a package is refused.
    const others = granted.filter((other) => other.claim !== claim && yieldsTo(claim.pkg, other.claim.pkg));
    const grantedElsewhere = others.some((other) => other.name === name);
    if (grantedElsewhere) refuse(claim.pkg, "statement-language");
    if (tool === null) continue;
    const statedElsewhere = others.some((other) => other.tool === tool);
    if (statedElsewhere) refuse(claim.pkg, "mcp-tool");
  }
  for (const pkg of stateDirectoryClaimants(admitted)) refuse(pkg, "state-directory");
  return sortedConflicts(found.values());
}

/**
 * The packages that hold the name `conflict`'s package is refused for: those of `admitted`, in its order, beside which
 * alone `conflictsOf`, the caller's reading of the set rules that found `conflict`, refuses that package by the same
 * rule. None where the package is refused with no other beside it, by what Studio itself holds, its own tables or a
 * module language's tool where the caller's reading holds `moduleMcpToolConflicts`, or by two engines of its own, since
 * every package would be answered then. It reads the rules once for each admitted package, so it is called for a refused
 * package only.
 */
export function conflictHolders(
  conflict: CatalogConflict,
  admitted: readonly GrantedPackage[],
  conflictsOf: (packages: readonly GrantedPackage[]) => readonly CatalogConflict[],
): readonly GrantedPackage[] {
  const refusedAmong = (packages: readonly GrantedPackage[]) =>
    conflictsOf(packages).some(({ name, rule }) => name === conflict.name && rule === conflict.rule);
  const own = admitted.filter(({ name }) => name === conflict.name);
  if (refusedAmong(own)) return [];
  return admitted.filter((other) => other.name !== conflict.name && refusedAmong([...own, other]));
}

/**
 * Every admitted package one of whose engines is granted a statement language whose MCP statement tool is one of
 * `moduleMcpTools`, the module languages' tools boot's caller hands, as `mcp-tool`, sorted as `catalogConflicts` sorts,
 * each once. Pure: it reads `admitted`, `register` and `moduleMcpTools` only; see the module's docblock.
 */
export function moduleMcpToolConflicts(
  admitted: readonly GrantedPackage[],
  register: GrantRegister,
  moduleMcpTools: readonly string[],
): readonly CatalogConflict[] {
  const found = new Map<string, CatalogConflict>();
  for (const { claim, tool } of grantedLanguages(claimsOf(admitted), register)) {
    if (tool !== null && moduleMcpTools.includes(tool)) refuseInto(found, claim.pkg, "mcp-tool");
  }
  return sortedConflicts(found.values());
}

/**
 * The SQL text request of an engine that leaves its `sqlText` out: the restrictive value of every SQL text claim and no
 * grammar digest, so no register row reviews a grammar of it and the grant reader grants the redaction and the exempt
 * forms at their restrictive values whatever the row holds; `readsSqlText` and `decidesAlone` it grants as a row that
 * reviews no grammar grants them, under the statement language data the engine states and the row reviewed alone, and
 * at their restrictive values otherwise (`grantSqlText` in ./claim-grants).
 */
const NO_SQL_TEXT_REQUEST: SqlTextRequest = Object.freeze({
  readsSqlText: true,
  confirmExemptForms: Object.freeze([]),
  redaction: Object.freeze({ kind: "none" }),
  grammar: null,
});

/**
 * The SQL text request of admitted declaration `engine` as the grant reader reads it: its `readsSqlText`, exempt forms
 * and redaction as declared, none of the exempt forms where its grammar leaves them out, and the grammar it declares,
 * compiled (`grammarFromFacts`, the record's statement grammar), with its digest computed here on the server
 * (./grammar-digest, which re-exports the provider SDK's digest), so no module the browser loads hashes a grammar; or
 * `NO_SQL_TEXT_REQUEST` where it leaves its `sqlText` out (`composeSqlSegments` in ./sql-segments-compose).
 */
export function declaredSqlTextRequest(engine: EngineDeclaration): SqlTextRequest {
  const { sqlText } = composeSqlSegments(engine);
  if (sqlText === null) return NO_SQL_TEXT_REQUEST;
  return {
    readsSqlText: sqlText.readsSqlText,
    confirmExemptForms:
      sqlText.grammar.confirmExemptForms ?? absentReading("engines[].sqlText.grammar.confirmExemptForms"),
    redaction: sqlText.redaction,
    grammar: Object.freeze({ sha256: grammarSha256(sqlText.grammar), compiled: grammarFromFacts(sqlText.grammar) }),
  };
}

/**
 * The statement language data request of admitted declaration `engine` as the grant reader reads it: the digest of the
 * data it declares, and of the console it states as data beside it (`engineLanguageSha256`), computed here on the
 * server (./language-digest, which re-exports the provider SDK's digest), so no module the browser loads hashes it, or
 * null where it declares none.
 */
export function declaredLanguageDataRequest(engine: EngineDeclaration): LanguageDataRequest {
  return {
    languageSha256: engineLanguageSha256(engine),
  };
}

/**
 * The connection field request of admitted declaration `engine` as the grant reader reads it: the fields it declares
 * for itself, `connection.declaredFields`, each its name and the class it asks to be stored as.
 */
function declaredConnectionFieldRequest(engine: EngineDeclaration): ConnectionFieldRequest {
  return { declaredFields: composeConnection(engine.connection).declaredFields };
}

/**
 * The engines of `pkg`, a package that was not loaded, whose connection fields its row of `register` lets be stored
 * otherwise than they would be with no row, in its manifest's order: the one claim of such a package that is in force,
 * so the one boot names (src/lib/provider-host/boot.ts). No other grant of the row is read.
 */
export function enginesWithLoosenedFieldClasses(pkg: GrantedPackage, register: GrantRegister): readonly string[] {
  return pkg.manifest.engines.flatMap((engine) => {
    const request = declaredConnectionFieldRequest(engine);
    const granted = grantConnectionFieldClasses(engine.id, request, claimRow({ pkg, engine }, register));
    const restrictive = grantConnectionFieldClasses(engine.id, request, null);
    return JSON.stringify(granted) === JSON.stringify(restrictive) ? [] : [engine.id];
  });
}

/**
 * The engines of `unloaded`, packages on the server that were not loaded, which those packages alone answer for: one
 * that a package of `admitted` has too is left out, since that package answers, and so is one that two of `unloaded`
 * name, since neither can be told to be the one that stores it.
 */
function claimsOfUnloaded(unloaded: readonly GrantedPackage[], admitted: readonly Claim[]): readonly Claim[] {
  const claims = claimsOf(unloaded);
  const answered = new Set(admitted.map(({ engine }) => engine.id));
  // Counted rather than searched for: a function that reads `claims` would keep every manifest for as long as another
  // function of the composition lives, and a minified build writes this one into the composition.
  const named = new Map<string, number>();
  for (const { engine } of claims) named.set(engine.id, (named.get(engine.id) ?? 0) + 1);
  return claims.filter(({ engine }) => !answered.has(engine.id) && named.get(engine.id) === 1);
}

/**
 * The classes of the connection fields of each engine of `claims`, those the catalog holds no record of and whose
 * manifest was read, as the record of the engine would grant them under its row of `register`
 * (`grantConnectionFieldClasses`).
 */
function fieldClassesWithoutRecord(
  claims: readonly Claim[],
  register: GrantRegister,
): ServerCatalog["unloadedFieldClasses"] {
  return new Map(
    claims.map((claim) => [
      claim.engine.id,
      grantConnectionFieldClasses(
        claim.engine.id,
        declaredConnectionFieldRequest(claim.engine),
        claimRow(claim, register),
      ),
    ]),
  );
}

/** The state directory `pkg` states, only where Studio's own distribution ships the package, frozen; null otherwise. */
function shippedStateDirectory(pkg: GrantedPackage): EngineRecord["stateDirectory"] {
  const stated = pkg.manifest.runtime.stateDirectory;
  return pkg.bundled && stated !== undefined ? Object.freeze({ ...stated }) : null;
}

/** The starts of an address that name no engine: any service may be reached by them. */
const TRANSPORT_PREFIXES: readonly string[] = Object.freeze(["http://", "https://"]);

/** What the catalog holds of an engine that is not in use (`UnusedEngine`), frozen. */
function unusedEngineOf({ pkg, engine }: Claim): UnusedEngine {
  const { paste } = composeStringEntry(engine.connection.connectionString);
  return Object.freeze({
    id: engine.id,
    name: engine.displayName,
    location: engine.location,
    products: Object.freeze(declaredRelatives(pkg.manifest, engine).map(({ product }) => product)),
    pastePrefixes: Object.freeze(statedPrefixes(paste).filter((prefix) => !TRANSPORT_PREFIXES.includes(prefix))),
    stateDirectory: shippedStateDirectory(pkg),
    discovery: engine.discovery ?? null,
    resourceDiscovery: (pkg.bundled ? engine.resourceDiscovery : undefined) ?? null,
  });
}

/** The route the composition's log lines name. */
const COMPOSE_ROUTE = "server-catalog";

/**
 * The line an engine that states `sqlText.paging` under a grammar no register row reviewed is logged with, once per
 * engine record, when its record is composed: its session is still sent bounded pages, and applies or refuses each.
 * It names the package and the engine, never a text the package
 * declares.
 */
const PAGING_NOT_HONOURED =
  "A provider package's engine states sqlText.paging, and Studio does not write its pages: no register row reviewed the grammar it declares, so its session is sent bounded pages to apply or refuse";

/**
 * The line an engine that states `sqlText.readQueryForms` and is composed no read query forms is logged with, once per
 * engine record, when its record is composed: `run_read_query` does not serve it.
 * It names the package and the engine, never a text the package declares.
 */
const READ_QUERY_FORMS_NOT_SERVED =
  "A provider package's engine states sqlText.readQueryForms, and run_read_query does not serve it: no register row reviewed the grammar it declares, Studio does not read its text as SQL, or Studio does not write the pages it states sqlText.paging for";

/**
 * The line an engine that states `editor.explainFormat` and is withheld a plan for a reason an operator can read is
 * logged with, once per engine record, when its record is composed (`packagePlanOffer`): its plan requests are refused
 * by name. It names the package, the engine and the reason, never a text the package declares.
 */
const PLAN_NOT_OFFERED = "A provider package's engine states editor.explainFormat, and Studio offers it no plan";

/**
 * The line an engine whose walk states `objects.keyScan.database` and whose grant opens a local file is logged with,
 * once per engine record, when its record is composed (`packageDatabaseOffer`): a key tab's `database` is refused by
 * name on its editor statements. It names the package and the engine, never a text the package declares.
 */
const DATABASE_NOT_OFFERED =
  "A provider package's engine states objects.keyScan.database, and Studio offers its editor statements no database: its grant opens a local file, which a connection's database names";

/**
 * The server's engine catalog of the admitted packages `admitted` and the refused packages `refused`, each admitted
 * engine in use granted its row of `register`, and each other one kept by what its manifest states (`UnusedEngine`).
 *
 * @throws {Error} A host defect: when `admitted` still holds a conflict `catalogConflicts` answers, since boot refuses
 * each of them before it composes, or when an engine an admitted package serves is also named by a refused
 * package's lock entry, which the lock's own collision rules refuse. Naming the engine and the field, for a row of
 * `register` whose superseding field is not a text field a connection form draws, a defect of Studio's register.
 */
export function composeServerCatalog(
  admitted: readonly AdmittedForCatalog[],
  refused: readonly RefusedForCatalog[],
  register: GrantRegister,
  /**
   * Packages their lock vouches for whose code was not loaded, by their manifests: one none of whose engines is in use,
   * kept as `inUse` keeps an admitted package's, and one named in `refused` too, kept for its connection fields' classes
   * only.
   */
  unloaded: readonly GrantedPackage[] = [],
  /** Whether an engine of an admitted package is in use; one that is not gets no record (`ServerCatalog.notInUse`). */
  inUse: (engine: string) => boolean = () => true,
): ServerCatalog {
  const conflicts = catalogConflicts(admitted, register);
  if (conflicts.length > 0) {
    const named = conflicts.map(({ name, version, rule }) => `${name} ${version} ${rule}`).join(", ");
    throw new Error(
      `composeServerCatalog: the admitted packages still conflict (${named}): boot refuses each of them before it composes`,
    );
  }
  const admittedClaims = claimsOf(admitted);
  const claims = admittedClaims.filter(({ engine }) => inUse(engine.id));
  const unused = admittedClaims.filter(({ engine }) => !inUse(engine.id));
  const away = claimsOfUnloaded(unloaded, admittedClaims);
  const refusedEngines = new Set(refused.flatMap(({ engines: ids }) => ids));
  const notInUse = new Map(
    [...unused, ...away.filter(({ engine }) => !refusedEngines.has(engine.id))].map((claim) => [
      claim.engine.id,
      unusedEngineOf(claim),
    ]),
  );
  const declarations = claims.map(({ engine }) => engine);
  const catalog = projectCatalog(declarations);
  const tables = projectConnectionTables(declarations);
  const forms = projectConnectionForms(declarations);
  const clientFacts = projectClientFacts(declarations, HELD_LANGUAGE_IDS);
  const engines = new Map<string, EngineRecord>();
  for (const claim of claims) {
    const { pkg, engine } = claim;
    const { id } = engine;
    // The package's calls composed once for the engine: its declared session and its record's offers read them.
    const calls = composeCalls(pkg.manifest.calls);
    const fields = tables.fields[id];
    // Read once: the engine's register row, the record's grants under it, its tunnel offer, which follows the tunnel
    // grant, and its host files offer, which follows the row's review of the host path fields the grant names.
    const row = claimRow(claim, register);
    // The engine's SQL text request, read once: its grants read it, and the record's statement grammar is the grammar
    // it carries, so the grammar a register row reviewed is the record's own.
    const sqlTextRequest = declaredSqlTextRequest(engine);
    const grants = grantsUnderRow(claim, row, sqlTextRequest);
    // The engine's connection with each member its declaration may leave out composed, read once.
    const connection = composeConnection(engine.connection);
    // The engine's SQL text, SQL writing and migration DDL, each composed at its none where the declaration leaves it
    // out, read once.
    const { sqlText, sqlWriting } = composeSqlSegments(engine);
    // The grammar the query route's confirmation gate and the query event log read the engine's statements under,
    // compiled once, in its SQL text request; the gate counts only the exempt forms its record grants.
    // An engine that states no SQL text has none.
    const statementGrammar = sqlTextRequest.grammar === null ? null : sqlTextRequest.grammar.compiled;
    // The grammar a register row reviewed, null where none did: the plan offer and the read query forms read only
    // under it.
    const reviewedGrammar = grants.reviewedStatementGrammar;
    // Read once: that Studio writes the engine's pages, and its unbounded page offer, which follows it.
    const paging = composeHostPaging(sqlText?.paging, statementGrammar, grants);
    if (sqlText?.paging !== undefined && statementGrammar !== null && !grants.reviewedGrammar) {
      logger.warn(PAGING_NOT_HONOURED, { route: COMPOSE_ROUTE, package: `${pkg.name} ${pkg.version}`, engine: id });
    }
    // Read once: the words run_read_query says about the engine, which hold only under a grammar a register row
    // reviewed and whose text Studio reads as SQL, and only where Studio writes its pages or its session writes its own.
    const readQueryForms = composeReadQueryForms(sqlText?.readQueryForms, paging, reviewedGrammar, grants);
    if (sqlText?.readQueryForms !== undefined && readQueryForms === null) {
      logger.warn(READ_QUERY_FORMS_NOT_SERVED, {
        route: COMPOSE_ROUTE,
        package: `${pkg.name} ${pkg.version}`,
        engine: id,
      });
    }
    // Read once: the explain formats the engine declares, whether Studio offers it a plan, and why a declared format is
    // withheld one.
    const explainFormats = declaredExplainFormats(engine.editor);
    const plan = packagePlanOffer(
      explainFormats,
      composeEditorFacts(engine.editor).plan,
      grants,
      reviewedGrammar,
      executeServesEditor(calls),
      calls.console.execute.honours.includes("plan"),
    );
    if (plan.withheld !== null) {
      logger.warn(PLAN_NOT_OFFERED, {
        route: COMPOSE_ROUTE,
        package: `${pkg.name} ${pkg.version}`,
        engine: id,
        reason: plan.withheld,
      });
    }
    // Read once: whether a key tab's statement runs in the numbered database its walk names, and whether a stated one
    // is withheld for the connection's local file.
    const database = packageDatabaseOffer(calls, engine.objects, grants);
    if (database.withheld) {
      logger.warn(DATABASE_NOT_OFFERED, { route: COMPOSE_ROUTE, package: `${pkg.name} ${pkg.version}`, engine: id });
    }
    // The engine's maintenance composed once: the session's declared maintenance and the record's list read it.
    const maintenance = composeMaintenance(engine.facets);
    // The engine's statement language data composed once, null where it leaves it out: the session's granted readings,
    // the package's confirmation reader, the record's statement language row and the record's data read it.
    const statementLanguageData = composeStatementLanguageData(engine.statementLanguageData);
    const source: EngineRecord["source"] = Object.freeze({
      name: pkg.name,
      version: pkg.version,
      digest: pkg.digest,
      package: Object.freeze({
        name: pkg.name,
        version: pkg.version,
        digest: pkg.digest,
        directory: pkg.directory,
        bundled: pkg.bundled,
        manifest: pkg.manifest as ProviderManifest,
        record: pkg.record,
        // What the host core checks each call of the engine's sessions against
        // (src/lib/provider-host/core/contract-session.ts).
        session: Object.freeze({
          calls,
          maintenance,
          panels: engine.facets.monitoring,
          ...(engine.objects === undefined ? {} : { objectModel: composeObjectModel(engine.objects) }),
          ...(engine.safeguards.metadataOnly === null ? {} : { metadataOnly: engine.safeguards.metadataOnly }),
          ...(engine.cautions === undefined ? {} : { cautions: engine.cautions }),
          ...grantedReadings(statementLanguageData, grants),
          // The explain formats a session's open may state it measured, which the host core reads its refinement against.
          ...(explainFormats.length === 0 ? {} : { explainFormats }),
        }),
      }),
    });
    // The package's confirmation reader, bound only where its language data names one and the engine's register row
    // reviewed that data (`grants.reviewedLanguage`); otherwise none, and the row compiled below asks about every
    // statement (src/lib/db/statement-language-row.ts).
    const confirmationReader =
      statementLanguageData?.confirmation.reader === "package-function" && grants.reviewedLanguage
        ? (text: string, connection?: ConfirmationConnection) =>
            readPackageConfirmation(
              { id: id as EngineId, source, declaration: engine, grants, statementLanguageData },
              text,
              connection,
            )
        : null;
    engines.set(
      id,
      Object.freeze({
        id: id as EngineId,
        displayName: engine.displayName,
        source,
        declaration: engine,
        catalog: catalog[id],
        connection: Object.freeze({
          fields,
          seedOnly: tables.seedOnly[id],
          refused: tables.refused[id],
          // The projection holds a row only for an engine that declares a warning.
          credentialWarnings: tables.credentialWarnings[id] ?? Object.freeze([]),
          tlsModes: Object.freeze([...engine.connection.tls.modes]),
          readsTrustMaterial: tables.readsTrustMaterial[id],
          connectionStringAccepted: tables.connectionStringAccepted[id],
          dialogOffersUri: tables.dialogOffersUri[id],
          hostEndpoint: composedHostEndpoint(engine.connection.hostEndpoint),
          // A form fact like the host endpoint, no claim: the host it reads is held to the host rule (`validateHost`).
          hostReading: compileHostReading(composeFormEntry(forms[id]).hostReading),
          billedCompute: composedBilledCompute(engine.connection.billedCompute),
          ...composeDeclaredFieldRoles(connection.declaredFields, grants.connectionFieldClasses),
        }),
        fieldRules: packageFieldRules(id, composeFormEntry(forms[id]), fields, grants.connectionFieldClasses),
        grants,
        statementGrammar,
        // The declared SQL text but its redaction, a claim, each member by reference: what the client catalog serves
        // the browser where the grants above say a register row reviewed its grammar.
        sqlText:
          sqlText === null
            ? null
            : Object.freeze({
                readsSqlText: sqlText.readsSqlText,
                grammar: sqlText.grammar,
                updateTarget: sqlText.updateTarget,
                completion: sqlText.completion,
              }),
        // That Studio writes the engine's pages, under the grammar above and only where the grants above say a register row
        // reviewed it and read its text as SQL.
        paging,
        // run_read_query's words: the declared statements and the paging words of the clause above.
        readQueryForms,
        // The pattern a statement re-reads the engine's object tree by, tested in any case.
        schemaRefreshPattern: engine.editor.schemaRefresh?.source ?? null,
        // The statements that end an open transaction implicitly and their exceptions, by reference: SANDBOX refuses them.
        implicitCommit: engine.editor.implicitCommit ?? null,
        // The SQL statement facts as declared, by reference: their readers compose them (`recordCapabilities`,
        // `agentEngineDeclarations`).
        sqlStatements: engine.sqlStatements ?? null,
        // The SQL writing its declaration names in Studio's shared functions, composed once here;
        // admission refuses any other name, so one reaching this composer is a host defect, thrown by name.
        sqlWriting: sqlWriting === null ? null : composeSharedSqlWriting(engine.id, sqlWriting),
        // The row compiled from the statement language data the declaration states, beside the console it states as
        // data and with the package's confirmation reader bound above, which the gate counts only as the grants above
        // grant it, under the digest that covers all three.
        statementLanguageRow: statementLanguageRow(
          id,
          statementLanguageData,
          statedConsole(engine.editor.language.monacoId, engine.editor.language.consoleData),
          confirmationReader,
        ),
        // The composed data itself, by reference, which the agent's registries compose only where the grants above name
        // it.
        statementLanguageData,
        // The grammar's explain claim as declared only where its register row reviewed the grammar, whose digest covers
        // the claim, and the claim is true: then an analyzed write still asks and only a plan runs, as the legacy records
        // read it. A false or absent claim is read under both values, since an engine that states it may still run what
        // EXPLAIN ANALYZE explains (an analyzed DELETE that deletes its rows), and neither value is the restrictive one.
        explainReading:
          grants.reviewedGrammar && statementGrammar?.explainExecutesWithAnalyze === true ? "declared" : "either",
        // The composed list, the one the session's declared maintenance above holds by reference.
        maintenance: maintenance.maintenance,
        // The state directory its manifest states, only where Studio's own distribution ships the package; any other
        // package that states one is refused at every open by the grants above.
        stateDirectory: shippedStateDirectory(pkg),
        client: clientFacts[id],
        relatives: declaredRelatives(pkg.manifest, engine),
        // The declaration's presentation by reference, frozen with the admitted manifest.
        presentation: engine.presentation ?? null,
        plan: plan.offer,
        offers: packageOffers(
          calls,
          grants.sshTunnel === null,
          // Test Connection's cautions: the declared ones its open names, or its package's check.
          engine.cautions !== undefined || calls.testConnection?.check === "offered",
          paging !== null,
          plan.offer !== null,
          packageProfileOffer(
            engine.editor.language.queryLanguage,
            executeServesEditor(calls),
            engine.editor.withholdsColumnProfile,
            engine.editor.dialect === null ? null : dialectEntryOf(engine.editor.dialect),
          ),
          hostFilesGranted(engine.connection.hostPathFields, grants.hostPathFields, row),
          database.offered,
        ),
      }) as EngineRecord,
    );
  }
  const unavailable = new Map<string, Set<string>>();
  for (const pkg of refused) {
    for (const id of pkg.engines) {
      if (engines.has(id) || notInUse.has(id)) {
        throw new Error(
          "composeServerCatalog: an engine of an admitted package is also named by a refused package's lock entry, which the lock refuses as a shared engine",
        );
      }
      const codes = unavailable.get(id) ?? new Set();
      codes.add(pkg.code);
      unavailable.set(id, codes);
    }
  }
  return Object.freeze({
    engines,
    unavailable: new Map([...unavailable].map(([id, codes]) => [id, Object.freeze([...codes].sort(byText))])),
    notInUse,
    unloadedFieldClasses: fieldClassesWithoutRecord([...unused, ...away], register),
  });
}
