/**
 * The provider manifest: its types, generated from `manifest.schema.json`, the schema's digest, the validator that
 * reads a manifest against it (CONTRACT.md, "3. The manifest"), and the admission of an agent request under the request
 * form a data-declared statement language declares (`admitDeclaredRequest`, `declaredRequestIdentity`). The schema file
 * itself is published as `@libredb/provider-sdk/manifest.schema.json`, so a host, the kit and a test read the one file
 * by package name. The smallest valid manifest, one engine stating exactly the members an engine that offers nothing
 * optional must state, is published beside it as `@libredb/provider-sdk/smallest-manifest.json`, the starting point a
 * new provider's author copies. The value each optional member's absence reads as (`ABSENT_READINGS`, `absentReading`)
 * is exported here and from its own leaf subpath, `@libredb/provider-sdk/absent-readings`, which a browser module takes.
 * An engine's object model composed with each member it may leave out at its absent reading (`composeObjectModel`) is
 * the model an opened session holds and the SDK's request checks read; it is exported here and from its own leaf
 * subpath, `@libredb/provider-sdk/compose`, through which a package reads its own manifest's model without the validator
 * beside it. An engine's maintenance composed the same way (`composeMaintenance`) is the maintenance a session holds,
 * and a package's calls composed the same way (`composeCalls`) are the calls a session holds. An engine's statement
 * language data composed the same way (`composeStatementLanguageData`) is the data Studio's catalogs and the SDK's
 * testing kit read, none where the engine leaves it out. An engine's grant composed the same way (`composeEngineGrant`)
 * is the grant Studio builds a first-party package's register row from. The form of a seed agent credential, the one its
 * engine's agent credential form claim names (`seedAgentCredentialForm`), is exported the same way. The digests a grant
 * register row keys an engine's claims by, of its SQL grammar and of its statement language data (`engineDigests`,
 * `grammarSha256`, `engineLanguageSha256`), are exported here and from their own subpath,
 * `@libredb/provider-sdk/digests`, through which Studio's server and a package author's script compute them.
 */
export { ABSENT_READINGS, type AbsentReadingMember, absentReading } from "./absent-readings";
export {
  type ComposedAgentCuratedReading,
  type ComposedAgentLanguageText,
  type ComposedAgentMcpTool,
  type ComposedAgentRequestForm,
  type ComposedAgentRequestInteger,
  type ComposedAgentRequestKeyCheck,
  type ComposedAgentRequestName,
  type ComposedAgentRequestObjectForm,
  type ComposedAgentRequestRead,
  type ComposedAgentRequestRefusedNames,
  type ComposedAgentRequestRule,
  type ComposedAgentTextPosture,
  type ComposedCalls,
  type ComposedConsoleCalls,
  type ComposedEngineGrant,
  type ComposedExecuteCall,
  type ComposedGrantClaims,
  type ComposedMaintenance,
  type ComposedMaintenanceSpec,
  type ComposedObjectKind,
  type ComposedObjectModel,
  type ComposedStatementConfirmation,
  type ComposedStatementLanguageAgent,
  type ComposedStatementLanguageData,
  type ComposedWalkScope,
  composeCalls,
  composeEngineGrant,
  composeMaintenance,
  composeObjectModel,
  composeStatementLanguageData,
  type SeedAgentCredentialForm,
  seedAgentCredentialForm,
} from "./compose";
export {
  canonicalGrammarText,
  canonicalLanguageDataText,
  type DigestedDeclaration,
  type DigestedEngine,
  engineDigests,
  engineLanguageSha256,
  grammarSha256,
  languageDataSha256,
} from "./digests";
export {
  admitDeclaredRequest,
  type DeclaredRequestRefusal,
  declaredRequestIdentity,
} from "./declared-request-form";
export * from "./manifest-types.generated";
export {
  AGENT_CARD_TEXT_FILLS,
  AGENT_MCP_DESCRIPTION_BOUND,
  AGENT_MCP_READ_PAST_FILLS,
  AGENT_MCP_TEXT_FILLS,
  AGENT_READING_TEXT_FILLS,
  AGENT_READING_WORKFLOW_TOOLS,
  AGENT_STUDIO_CARD_CHANGES,
  AGENT_STUDIO_EVENT_KINDS,
  AGENT_STUDIO_READING_REFUSAL_CODES,
  AGENT_STUDIO_SHORTFALLS,
  AGENT_STUDIO_TOOL_NAMES,
  AGENT_TEXT_FILLS,
  AGENT_TOOL_NAMES,
  AGENT_WORKFLOW_TOOLS,
  agentToolsNamedIn,
  compileManifestValidator,
  type ContractRefusal,
  type EngineVerdict,
  type ManifestRefusal,
  ManifestSchemaDigestError,
  type ManifestValidator,
  type ManifestVerdict,
  refusalSentence,
  SCHEMA_REFUSAL_RULES,
  type SchemaRefusal,
  type SchemaRefusalRule,
} from "./validate";
