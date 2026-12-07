/**
 * The value each optional manifest member's absence reads as: one table from a member's path, in the isolation
 * ratchet's form (names joined by `.`, `[]` after a list's name, rooted at `engines[]` for a member of an engine and at
 * the manifest for a member of the package, such as `calls.console.execute.honours`), to its absent reading, so the
 * SDK and Studio read every left-out member the same way.
 *
 * Every composer of a segment, in the SDK and in Studio, reads an authored optional member as
 * `authored.member ?? absentReading("<member>")` and writes no literal default of its own; the manifest validator
 * refuses a statement of a member at its absent reading as `default-stated`, since absence is the member's one
 * spelling of that value, and the schema's shape refuses it too (packages/provider-sdk/tests/manifest/schema.test.ts
 * holds both). A reading is null, false or an empty list, the member's none value; or, for a policy or MCP claim whose
 * restrictive value is true, true, that claim being stated only as false.
 *
 * Leaf module: it imports nothing, so the browser and the VS Code extension's backend may take it through its own
 * subpath, `@libredb/provider-sdk/absent-readings`, without the validator beside it.
 */

const NONE: readonly never[] = Object.freeze([]);

/** Each optional member's absent reading, by the member's path. Frozen. */
export const ABSENT_READINGS = Object.freeze({
  "calls.console.execute.honours": NONE,
  "engines[].agent.overlay": null,
  "engines[].agent.overlay.dialect": null,
  "engines[].agent.overlay.dialect.catalogRead.commandShaped": false,
  "engines[].agent.overlay.dialect.catalogRead.declaredSchema": null,
  "engines[].agent.overlay.dialect.catalogRead.mapRows": null,
  "engines[].agent.overlay.dialect.catalogRead.retry": null,
  "engines[].agent.overlay.dialect.planEstimate": null,
  "engines[].agent.overlay.dialect.profileComposition": null,
  "engines[].agent.overlay.dialect.profileComposition.uncountableType": null,
  "engines[].agent.overlay.dialect.statistics": null,
  "engines[].agent.overlay.dialect.statistics.limitNote": null,
  "engines[].agent.overlay.dialect.statistics.probe": null,
  "engines[].agent.statementLanguage": null,
  "engines[].cautions": NONE,
  "engines[].cautions[].values": NONE,
  "engines[].connection.agentCredential": null,
  "engines[].connection.connectBudgetMs": null,
  "engines[].connection.connectionString.dialogOffersUri": false,
  "engines[].connection.connectionString.paste": null,
  "engines[].connection.connectionString.paste.catchAll": false,
  "engines[].connection.connectionString.paste.reader": null,
  "engines[].connection.connectionString.paste.urlForm.database": false,
  "engines[].connection.connectionString.paste.urlForm.queryParameter": null,
  "engines[].connection.connectionString.paste.urlForm.schemes[].tls": null,
  "engines[].connection.connectionString.paste.urlForm.user": false,
  "engines[].connection.connectionString.scheme": null,
  "engines[].connection.connectionString.seedCheck": null,
  "engines[].connection.credentialWarnings": NONE,
  "engines[].connection.declaredFields": NONE,
  "engines[].connection.declaredFields[].dialog.control.numeric": false,
  "engines[].connection.declaredFields[].resolvable": false,
  "engines[].connection.dialog.absentValues": NONE,
  "engines[].connection.dialog.hints": NONE,
  "engines[].connection.dialog.labels": NONE,
  "engines[].connection.dialog.options": NONE,
  "engines[].connection.dialog.order": NONE,
  "engines[].connection.dialog.placeholders": NONE,
  "engines[].connection.dialog.placement": NONE,
  "engines[].connection.dialog.shownWhen": NONE,
  "engines[].connection.fieldRules": NONE,
  "engines[].connection.fieldRules[].format": null,
  "engines[].connection.fieldRules[].required": null,
  "engines[].connection.hostEndpoint.schemes[].defaultPort": null,
  "engines[].connection.hostUriSchemes": NONE,
  "engines[].connection.import": null,
  "engines[].connection.readsTrustMaterial": false,
  "engines[].connection.refused": NONE,
  "engines[].connection.seedOnly": null,
  "engines[].connection.serverLevel": null,
  "engines[].discovery.variants[].envMatch": null,
  "engines[].discovery.variants[].images": NONE,
  "engines[].editor.dialect.generators": null,
  "engines[].editor.dialect.generators.select.segments": NONE,
  "engines[].editor.dialect.generators.table.segments": NONE,
  "engines[].editor.dialect.offersCodeGeneration": false,
  "engines[].editor.dialect.offersColumnProfiling": false,
  "engines[].editor.dialect.offersCountQuery": false,
  "engines[].editor.explainFormat": null,
  "engines[].editor.explainFormatAlternatives": NONE,
  "engines[].editor.fenceAliases": NONE,
  "engines[].editor.implicitCommit.exceptions": NONE,
  "engines[].editor.language.completionData.commandLine.globalFlags[].offered": false,
  "engines[].editor.language.completionData.commandLine.lead.prompts": NONE,
  "engines[].editor.language.completionData.nameLists": NONE,
  "engines[].editor.language.completionData.positions[].typed.open": NONE,
  "engines[].editor.language.completionData.positions[].typed.texts": NONE,
  "engines[].editor.language.completionData.positions[].typed.tokens": NONE,
  "engines[].editor.language.completionData.wordLists": NONE,
  "engines[].editor.language.consoleData.routes[].query[].words": NONE,
  "engines[].editor.language.tokenizerData.autoClosingPairs": NONE,
  "engines[].editor.language.tokenizerData.lineComment": null,
  "engines[].editor.language.tokenizerData.states[].rules[].pop": false,
  "engines[].editor.language.tokenizerData.states[].rules[].words": NONE,
  "engines[].editor.language.tokenizerData.wordLists": NONE,
  "engines[].editor.withholdsColumnProfile": false,
  "engines[].editor.withholdsSchemaDiagram": false,
  "engines[].facets.agentReadings": NONE,
  "engines[].facets.maintenance": NONE,
  "engines[].facets.maintenanceSpecs": NONE,
  "engines[].facets.maintenanceSpecs[].description": null,
  "engines[].facets.maintenanceSpecs[].global": false,
  "engines[].facets.maintenanceSpecs[].perEntity": false,
  "engines[].facets.maintenanceSpecs[].title": null,
  "engines[].mcp.exposable": false,
  "engines[].mcp.metadataReadChangesState": true,
  "engines[].mcp.statementRead": false,
  "engines[].objects.agentWalkScope.alsoWalk": NONE,
  "engines[].objects.agentWalkScope.whenNoDefault": null,
  "engines[].objects.keyScan": null,
  "engines[].objects.keyScan.levels": null,
  "engines[].objects.maskedNameKinds": NONE,
  "engines[].objects.objectKinds[].acceptsRowWrites": false,
  "engines[].objects.objectKinds[].acceptsSourceEdits": false,
  "engines[].objects.objectKinds[].attachedTo": null,
  "engines[].objects.objectKinds[].childKinds": NONE,
  "engines[].objects.objectKinds[].countIsListing": false,
  "engines[].objects.objectKinds[].group": null,
  "engines[].objects.objectKinds[].hasColumns": false,
  "engines[].objects.objectKinds[].sourceLanguage": null,
  "engines[].objects.rowActions": NONE,
  "engines[].objects.tablesNeedContainer": false,
  "engines[].policy.deniedFileAccessRefusal": null,
  "engines[].policy.maskingExemptColumns": null,
  "engines[].policy.readRootsRequired": true,
  "engines[].policy.readsFileAccessPosture": true,
  "engines[].policy.singleWriterFile": false,
  "engines[].sqlStatements.previewTimeWindow.examples": NONE,
  "engines[].sqlStatements.writtenIn": null,
  "engines[].sqlText.completion.readQuotedQualifier": null,
  "engines[].sqlText.paging.unpagedEndings": NONE,
  "engines[].sqlText.readQueryForms.sessionPaging.pagesWithOffset": false,
  "engines[].sqlText.updateTarget.selectListHeads": NONE,
  "engines[].sqlWriting.export.createTableKey": null,
  "engines[].sqlWriting.export.declareFromSample": null,
  "engines[].sqlWriting.export.typeVocabulary.bareTypeFamily.boolean": NONE,
  "engines[].sqlWriting.forms.createTable": null,
  "engines[].sqlWriting.forms.createTable.autoIncrement": null,
  "engines[].sqlWriting.forms.createTable.columnConstraints": false,
  "engines[].statementLanguageData.agent.readings": NONE,
} as const);

/** A member `ABSENT_READINGS` holds, by its path. */
export type AbsentReadingMember = keyof typeof ABSENT_READINGS;

/** The value `member`'s absence reads as (`ABSENT_READINGS`). */
export function absentReading<Member extends AbsentReadingMember>(member: Member): (typeof ABSENT_READINGS)[Member] {
  return ABSENT_READINGS[member];
}
