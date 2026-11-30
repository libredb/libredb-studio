/**
 * What enforces each clause of `docs/providers/CONTRACT.md`, by clause id, and where each removed clause's rule is
 * stated now.
 *
 * `CLAUSE_ENFORCERS` lists a clause's tests, by file and exact title, and its manifest schema locations, by JSON
 * Pointer into `packages/provider-sdk/src/manifest/manifest.schema.json`. The document states each rule and this map
 * names what checks it, so the contract reads as rules and the checks stay machine-checked:
 * tests/unit/provider-contract-clauses.test.ts fails, by clause id, on a normative clause with no entry here, on an id
 * here the document has no clause for, on a test file or title that does not exist (a renamed or deleted test), and on
 * a pointer that resolves to nothing (a moved schema member). Order inside an entry carries no meaning.
 *
 * `REMOVED_CLAUSES` maps each id the document no longer holds to the tracked file whose docblock states that rule. A
 * removed clause stated Studio's own mechanics, which a provider package can neither follow nor rely on, so its rule
 * lives beside the code that implements it, and its tests stay where they are. A removed id is never reused, and every
 * citation of it across the repository still resolves here: the clause test fails on a removed id that is a clause
 * again, on a home that does not exist, and on a clause id cited anywhere that is neither a clause nor removed.
 */

/** A clause's enforcers: test files to their exact titles, then schema JSON Pointers. */
export interface ClauseEnforcers {
  readonly tests?: Readonly<Record<string, readonly string[]>>;
  readonly schema?: readonly string[];
}

export const CLAUSE_ENFORCERS: Readonly<Record<string, ClauseEnforcers>> = {
  "M-1": {
    tests: {
      "packages/provider-sdk/tests/manifest/digest.test.ts": [
        "MANIFEST_SCHEMA_SHA256 is the SHA-256 of the schema file's bytes",
        "a schema whose bytes differ is refused before it is parsed, naming both digests",
      ],
    },
  },
  "M-2": {
    tests: {
      "tests/unit/provider-sdk/manifest-types.test.ts": [
        "the generated manifest types are what the schema renders",
        "rendering refuses a keyword it does not read, naming it",
      ],
    },
  },
  "M-3": {
    tests: {
      "packages/provider-sdk/tests/manifest/schema.test.ts": [
        "every object schema is closed except vendor and the envelope",
      ],
    },
    schema: ["/additionalProperties", "/properties/vendor"],
  },
  "M-4": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a manifest built against another contract is refused as PROVIDER_CONTRACT_UNSUPPORTED without schema refusals",
        "the envelope is read first: a missing contract is the only refusal",
      ],
    },
    schema: ["/$defs/envelope/properties/contract/pattern", "/properties/contract/const"],
  },
  "M-5": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "no refusal carries a value of the manifest",
        "a failed variant is one no-variant refusal and nothing under it",
        "several failures are each refused, ordered by pointer",
        "words each rule in one sentence naming the pointer, and the key where there is one",
        "quotes an unknown key as a JSON string, so a key with a line break stays on one line",
        "names the contract a manifest declares that the host does not serve",
      ],
    },
  },
  "M-6": {
    tests: {
      "packages/provider-sdk/tests/manifest/schema.test.ts": ["package, name, version and publisher are unknown keys"],
    },
    schema: ["/additionalProperties"],
  },
  "M-7": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "two engines with one id are refused as engine-id-duplicate at the second",
      ],
    },
    schema: ["/$defs/engineId/pattern"],
  },
  "M-8": {
    tests: {
      "packages/provider-sdk/tests/manifest/schema.test.ts": [
        "the engine declaration's optional members are the object model and the members added after M-8's amendment",
        "the statement language data's optional members are the members a declared language adds after M-8's amendment",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an execute may state the statement sessions it serves, listing readOnly exactly where it honours readOnly, and leaving it out serves both",
        "an engine's grants member is optional, and where present it is the register's grants form",
      ],
    },
    schema: [
      "/$defs/engineDeclaration/required",
      "/$defs/connection/required",
      "/$defs/monitoringPanels/required",
      "/$defs/facets/required",
    ],
  },
  "M-9": {
    tests: {
      "tests/unit/db/engine-declarations.test.ts": [
        "the schema's field names are the connection fields and the seed-only fields",
        "the schema's secret, identity and public lists are the storage layer's classes of those fields",
      ],
    },
    schema: ["/$defs/fieldName", "/$defs/secretFieldName", "/$defs/identityFieldName", "/$defs/publicFieldName"],
  },
  "M-10": {
    tests: { "tests/unit/lib/db/provider-cache-key.test.ts": ["changing any one of them alone changes the key"] },
  },
  "M-11": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a refused field that is also declared is refused as refused-field-declared",
        "a seed-only field neither declared nor a seed-only name is refused as seed-only-field-undeclared",
        "a seed-only field name among an engine's connection fields is refused as field-seed-only at its pointer",
        "a host path field that is not a seed-only field of its engine is refused as host-path-field-undeclared",
        "an engine declaration is held to the rules of its own connection",
      ],
    },
    schema: ["/$defs/seedOnlyFieldName", "/$defs/hostPathField"],
  },
  "M-12": {
    tests: {
      "tests/unit/lib/db/provider-files.test.ts": [
        "either path naming one of Studio's own storage files is refused by name, with the field and the connection's type, before any provider is built",
        "every field a legacy row names as a host path field is a seed-only field, so only an operator's seed file or an embedder's own code names one",
      ],
    },
  },
  "M-13": {
    schema: [
      "/$defs/runtime/properties/entry/pattern",
      "/$defs/nativePackage/properties/version/pattern",
      "/$defs/envDeclaration/properties/name/pattern",
    ],
  },
  "M-14": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine with no compatibility entry is refused as compatibility-engine-missing",
        "a compatibility entry for an undeclared engine is refused as compatibility-engine-undeclared",
        "a range endpoint missing from the tested versions is refused as compatibility-endpoint-untested",
        "a compatibility entry's notes are bounded, and a relative names a declared engine",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine's record holds its manifest's relatives, the entries whose product is not its display name, and a legacy record holds none",
      ],
      "tests/components/WireCompatibilityHint.test.tsx": [
        "a package engine's relative is shown from its record with its notes and no tier",
      ],
    },
    schema: [
      "/properties/compatibility",
      "/$defs/imageReference/properties/digest/pattern",
      "/$defs/compatibilityEntry/properties/notes",
      "/$defs/compatibilityNote",
    ],
  },
  "M-17": {
    tests: {
      "tests/unit/package-imports.test.ts": [
        "the repository's packages import only what they declare",
        "core reaches no workspace package by path",
        "a package source import of a name only Bun treats as a built-in fails as undeclared",
        "a provider package's build files import only what the package declares",
        "a provider package's build script runs a file the package holds",
        "a provider package's build path holds only letters, digits, '.', '_', '-' and '/', with no '..' segment",
      ],
    },
  },
  "M-18": {
    tests: {
      "tests/unit/provider-source-coupling-lint.test.ts": [
        "process.env is refused in provider source, in each form a provider reads it today",
        "the SDK's source is covered",
      ],
    },
  },
  "M-19": {
    tests: {
      "packages/provider-sdk/tests/sdk-purity.test.ts": [
        "SDK source declares no top-level let or var",
        "SDK source creates no top-level Map, Set, WeakMap or WeakSet",
        "SDK source never reads process",
        "SDK source's module-level typed arrays are the codec's lookup tables and its encode buffer",
        "two validators compiled from the same bytes are independent objects",
      ],
    },
  },
  "M-22": {
    tests: {
      "packages/provider-sdk/tests/calls/env.test.ts": [
        "a declared name is read through the host's reader",
        "an undeclared name is refused by name and never read",
        "a package that declares no environment reads none",
      ],
    },
  },
  "M-24": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an empty placeholder is admitted: it means the field shows no example",
        "%s for a field the engine does not take is refused as field-undeclared",
        "two entries of one list naming one field are refused as dialog-entry-duplicate at the second",
        "an engine declaration's dialog is held to the rules the schema cannot state, at pointers into it",
      ],
      "tests/unit/db/engine-declarations.test.ts": ["connection.dialog.labels, hints and placeholders are the form's"],
    },
    schema: ["/$defs/connectionDialog"],
  },
  "M-25": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a condition with a second key is refused as unknown-key",
        "a condition on, or reading, a field the engine does not take is refused as field-undeclared",
        "a condition reading a field that has a condition of its own is refused as shown-when-chained",
        "a condition on a select naming a value none of its choices is refused as shown-when-value-not-an-option",
        "an absent value that is none of its field's choices is refused as absent-value-not-an-option",
        "an absent value for a field no condition reads is refused as absent-value-unread",
        "a select field a condition reads with no absent value is refused as absent-value-missing",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "a form read from the declaration shows the same fields as the connection form for every value of each controlling field",
      ],
      "tests/unit/lib/db-ui-config.test.ts": ["the dialog refuses exactly what core refuses of a required secret"],
    },
    schema: ["/$defs/fieldCondition", "/$defs/fieldAbsentValue"],
  },
  "M-26": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a placement for a field that is not placeable is refused as value-not-allowed",
        "a placeable field the engine takes with no placement is refused as placement-missing",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "the placeable fields are PLACEABLE_FIELDS and the select fields are those the descriptors draw as a select",
      ],
      "tests/unit/lib/db-ui-config-placement.test.ts": [
        "each engine declares a placement for exactly the placeable fields it takes, and no other",
      ],
    },
    schema: ["/$defs/placeableFieldName", "/$defs/fieldPlacement"],
  },
  "M-27": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "choices for a field that is not a select are refused as value-not-allowed",
        "a select field the engine takes with no options is refused as options-missing",
        "two choices of one field with one value are refused as option-value-duplicate at the second",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "the placeable fields are PLACEABLE_FIELDS and the select fields are those the descriptors draw as a select",
      ],
      "tests/unit/lib/db/connection-form-of.test.ts": [
        "a select with no None choice starts at its declared absent value, before its first choice",
        "with no absent value it starts at the first declared choice",
      ],
      "tests/hooks/use-connection-form-package-engine.test.ts": [
        "a select with no None choice starts at the engine's first declared choice, and Test sends that choice",
      ],
    },
    schema: ["/$defs/selectFieldName", "/$defs/fieldOptions"],
  },
  "M-28": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an order item naming a field the engine does not take is refused as field-undeclared",
      ],
      "tests/unit/db/engine-declarations.test.ts": ["connection.dialog.order is the form's dialogOrder"],
    },
    schema: ["/$defs/connectionDialog/properties/order"],
  },
  "M-29": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "URI schemes on an engine without a host field are refused as host-uri-schemes-without-host",
      ],
      "tests/unit/db/engine-declarations.test.ts": ["connection.hostUriSchemes is the form's hostAcceptsUri, in order"],
      "tests/unit/lib/connection-host-uri.test.ts": [
        "https raises to the weakest verifying mode the engine declares, never to one it does not",
        "an https address is refused for an engine that declares no mode verifying the server",
      ],
      "tests/hooks/use-connection-form-package-engine.test.ts": [
        "an https address raises SSL mode only to a mode the engine declares, and Test sends that mode",
      ],
    },
    schema: ["/$defs/hostUriScheme"],
  },
  "M-30": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "the three credential warning kinds are admitted, a pair with an empty password among them",
        "a credential warning on a field the engine does not take is refused as credential-warning-field-undeclared",
        "a second no-secret warning is refused as no-secret-warning-duplicate",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "connection.credentialWarnings is the engine's CREDENTIAL_WARNINGS row, and the form reads that same row",
      ],
      "tests/unit/lib/db/credential-warnings.test.ts": ["refuses the declared pair with the dialog's own sentence"],
      "tests/unit/seed/types.test.ts": [
        "a read-only seed of a package's engine is refused for a credential its declaration warns about",
      ],
    },
    schema: ["/$defs/credentialWarning"],
  },
  "M-31": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an importer named in another form is refused as pattern-mismatch",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "every function a declaration names is, through the census's own resolver, the very function the connection form runs",
        "every function the connection form holds is named by its engine's declaration, and the resolver names nothing else",
        "every function a connection string row holds is, through the census's own resolver, the very slot its declaration names",
        "every function a connection string row holds is named by its engine's declaration",
        "every function a grammar row or a statement redaction holds is, through the census's own resolver, the very slot its declaration names",
        "every function a grammar row or a statement redaction holds is named by its engine's declaration",
        "every name an SQL writing declaration states is a shared function's vocabulary name or its member's slot, and Studio's SQL writing function table binds it there to the function the engine's row runs",
        "every function an SQL writing row holds is named at its slot by its engine's declaration, and no slot the row leaves empty is named",
        "every name a migration DDL declaration states is its member's slot, and Studio's migration DDL function table binds it there to the function the engine's row runs",
        "every function a migration DDL row holds is named at its slot by its engine's declaration, and no slot the row leaves empty is named",
        "every name an SQL generator declaration states is its member's slot, and Studio's SQL generator function table binds it there to the function the engine's row runs",
        "every function an SQL generator row holds is named at its slot by its engine's declaration, and no slot the row leaves empty is named",
        "every name an agent overlay declaration states is its member's slot, and resolves through the census's slot table to the very function the engine's own overlay module exports there",
        "every function an engine's server overlay holds is named at its slot by its engine's declaration, and no slot the overlay leaves empty is named",
      ],
      "tests/unit/lib/db/connection-form.test.ts": [
        "Studio's function table holds exactly the functions the committed declarations name, each at its own slot",
      ],
      "tests/unit/db/connection-string/compose.test.ts": [
        "Studio's connection string function table holds exactly the functions the committed declarations name, each at its own slot",
      ],
      "tests/unit/lib/db/function-table.test.ts": [
        "a name the table holds for the engine is bound, and any other name is refused by name, an inherited one included",
        "a slot's table holds each engine's function under the slot's name, and nothing else",
      ],
      "tests/unit/db/sql-writing/compose.test.ts": [
        "Studio's SQL writing function table holds exactly the functions the committed declarations name, each at its own slot",
      ],
      "tests/unit/db/migration-ddl/compose.test.ts": [
        "Studio's migration DDL function table holds exactly the functions the committed declarations name, each at its own slot",
      ],
      "tests/unit/lib/query-generators-compose.test.ts": [
        "Studio's SQL generator function table holds exactly the functions the committed declarations name, each at its own slot",
      ],
    },
    schema: ["/$defs/functionName"],
  },
  "M-32": {
    tests: {
      "tests/hooks/use-connection-form-package-engine.test.ts": [
        "a package engine's dialog binds no named function",
        "Test and Save refuse a value in a field whose rule names a check, with core's sentence naming the field, and send nothing",
        "a package engine's paste that names a reader is never read and its formats never named",
      ],
      "tests/components/ConnectionModal-package-form.test.tsx": [
        "the Host box draws the declared static hint and no derived one, and no import is offered",
      ],
      "tests/api/db/test-connection-package-engine.test.ts": [
        "Test Connection opens an admitted engine's session through its package, reads its health and closes it",
        "Test Connection's route refuses exactly the connections the dialog refuses for a provider package's engine, its named check included",
      ],
    },
  },
  "M-33": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a field rule for a field the engine does not take is refused as field-undeclared",
        "two field rules naming one field are refused as field-rule-duplicate at the second",
        "a field rule that states nothing is refused as field-rule-empty",
        "a character range whose minimum exceeds its maximum is refused as char-range-inverted",
        "an engine declaration's field rules and host readers are held to the rules the schema cannot state, at pointers into it",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "connection.fieldRules are the form's fieldRules, each pattern by its source and flags",
        "a form whose rules are read from the declaration refuses exactly what the connection form refuses",
      ],
      "tests/unit/lib/db-ui-config.test.ts": [
        "connectionFieldRefusal checks charRange after format",
        "the dialog refuses exactly what core refuses of a required secret",
      ],
      "tests/unit/lib/db/connection-field-rules.test.ts": [
        "its run-time graph reaches no React, component, provider or Node built-in module",
        "a field holding null holds no value: its required rule refuses it and no other check reads it",
      ],
      "tests/unit/db/connection-field-rules/provider-acceptance.test.ts": [
        "every connection the shared field rules refuse, its engine's provider refuses before it opens a socket",
        "each engine's base connection passes its provider's checks and reaches the loopback socket",
      ],
      "tests/api/db/test-connection-field-rules.test.ts": [
        "Test Connection's route refuses exactly the connections the dialog refuses, with the dialog's sentence, over every engine's field rules",
        "every connection the dialog lets through reaches the tunnel and the build on Test Connection's route",
      ],
      "tests/unit/lib/api/test-connection.test.ts": [
        "a connection its engine's field rules refuse is refused with the rule's sentence before the tunnel opens or anything is built, and its statement was not sent",
      ],
      "tests/unit/seed/types.test.ts": [
        "a seed of an admitted package's engine is parsed by its declared fields and rules",
        "a field rule's check and a seed check of a package refuse at load, since Studio binds no package function",
      ],
    },
    schema: ["/$defs/fieldRule"],
  },
  "M-34": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a field rule's pattern longer than 512 characters is refused as out-of-range",
        "a field rule's pattern with a flag other than u is refused as value-not-allowed",
        "a pattern that does not compile is refused as pattern-invalid",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "connection.fieldRules are the form's fieldRules, each pattern by its source and flags",
      ],
    },
    schema: ["/$defs/boundedPattern"],
  },
  "M-36": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a host hint named in another form is one no-variant refusal",
        "a host reader on an engine without a host field is refused as host-reader-without-host",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "every function a declaration names is, through the census's own resolver, the very function the connection form runs",
        "connection.hostHint, hostIdentity and import are the form's, the import with its label",
      ],
      "tests/components/ConnectionModal.test.tsx": [
        "draws no Port box, lets the Account span the row, and shows the host Studio connects to",
      ],
      "tests/components/ConnectionModal-snowflake.test.tsx": [
        "a second paste naming another account drops the first account's token, database and schema",
      ],
    },
    schema: ["/$defs/connection/properties/hostHint", "/$defs/connection/properties/hostIdentity"],
  },
  "M-37": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an import without its importer is refused as missing-key, and a label longer than 128 characters as out-of-range",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "every function a declaration names is, through the census's own resolver, the very function the connection form runs",
      ],
      "tests/components/ConnectionModal-kubeconfig.test.tsx": [
        "the entry declares it, and its loader resolves to the browser importer itself",
      ],
      "tests/unit/lib/connection-import-declaration.test.ts": ["is declared by exactly the listed entries"],
      "tests/unit/lib/kubernetes/kubeconfig-import.test.ts": [
        "never throws, whatever the text",
        "a context that cannot be imported is refused by its place, never by a value",
      ],
    },
    schema: ["/$defs/connectionImport"],
  },
  "M-38": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a refused entry without its sentence is refused as missing-key",
        "two refused entries naming one field are refused as refused-field-duplicate at the second",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "connection.refused is the engine's REFUSED_CONNECTION_FIELDS row, each field with its sentence, in the order core checks them",
        "core refuses a connection that sets a refused field with the sentence its declaration states",
      ],
      "tests/unit/lib/db/open-check.test.ts": ["the first set field in the row's order answers its sentence"],
    },
    schema: ["/$defs/refusedField"],
  },
  "M-39": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a connection string scheme that is not a lower-case URI scheme is refused as pattern-mismatch",
        "a scheme on an engine whose connection string reads no paste is refused as scheme-without-paste",
        "an engine's shown scheme that its URL form does not list is refused as scheme-outside-url-form",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "connection.connectionString.scheme is the row's scheme",
        "ENGINE_URI_SCHEMES is the scheme of each declaration that states one",
      ],
      "tests/components/ConnectionSignature.test.tsx": [
        "shows one scheme per engine that has one",
        "every signature URI is read by the dialog's paste reader as its own engine, a package engine's declared URL form included",
      ],
    },
    schema: ["/$defs/connectionStringOffer/properties/scheme"],
  },
  "M-40": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a paste reader named in another form is one no-variant refusal",
        "a paste states a reader or a URL form, and a URL form's scheme is one of its formats",
        "a paste with no format is refused as too-few, and one naming a format twice as duplicate",
        "a paste format longer than 128 characters is refused as out-of-range",
        "a paste without its catch-all flag is refused as missing-key",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "connection.connectionString names a URL TLS reader, a paste reader and a seed check exactly where the row has one, the paste with its catch-all and formats in order",
        "every function a connection string row holds is, through the census's own resolver, the very slot its declaration names",
        "a parser walking core's paste order over the readers the declarations name parses and detects as the parser does",
        "the Paste URL box's formats are the declarations' formats in the engine picker's order",
      ],
      "tests/unit/db/connection-string/census.test.ts": [
        "each row is its declaration's connection string composed with Studio's function table",
      ],
      "tests/unit/db/connection-string/paste.test.ts": [
        "every row that reads a paste names at least one format",
        "the box's list is the rows' formats in the order the engine picker lists them, and nothing else",
      ],
    },
    schema: ["/$defs/connectionStringPaste"],
  },
  "M-41": {
    tests: {
      "tests/unit/db/connection-string/paste.test.ts": [
        "a catch-all row comes after every row that claims its own spellings",
        "each declared overlap names two rows in the order, the first walked first, and its text is claimed by both",
        "every pasted fixture has one claimant or a declared pair, and the first is the engine it parsed as",
      ],
      "tests/unit/db/connection-string/declared-url-form.test.ts": [
        "a form with three schemes reads each with its own default port and TLS word, and a catch-all form is offered a paste after every other reader",
        "the served walk over the bundled catalog is the bundled rows, reader for reader, in their order",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "core's paste order walks exactly the engines whose declaration names a paste reader, every catch-all after the rest",
      ],
    },
  },
  "M-42": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a URL TLS reader or a seed check named in another form is one no-variant refusal",
        "a URL TLS reader on an engine whose connection string reads no paste is refused as url-tls-without-paste",
        "an engine declaration's connection string is held to the rules the schema cannot state, at pointers into it",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "every function a connection string row holds is, through the census's own resolver, the very slot its declaration names",
      ],
      "tests/unit/db/connection-string/census.test.ts": [
        "each row is its declaration's connection string composed with Studio's function table",
      ],
      "tests/unit/lib/connection-string-parser.test.ts": [
        "an unrecognised sslmode does not become disable",
        "maps the JDBC/Heroku ssl=true form to verify-system, not to require",
        "refuses to map ssl-mode=PREFERRED",
        "an unrecognised Encrypt does not become disable",
      ],
    },
    schema: ["/$defs/connectionStringOffer/properties/urlTls"],
  },
  "M-43": {
    tests: {
      "tests/unit/db/engine-declarations.test.ts": [
        "every function a connection string row holds is, through the census's own resolver, the very slot its declaration names",
      ],
      "tests/unit/db/connection-string/census.test.ts": [
        "each row is its declaration's connection string composed with Studio's function table",
      ],
      "tests/unit/seed/types.test.ts": [
        "refuses an account connect() refuses, naming the entry and the field and never the value",
        "leaves root, and a user written as a reference, to the editor and to the check at open",
        "refuses anything but a list of strings in the table's words, not zod's",
        "a seed of an admitted package's engine is parsed by its declared fields and rules",
        "a field rule's check and a seed check of a package refuse at load, since Studio binds no package function",
      ],
    },
    schema: ["/$defs/connectionStringOffer/properties/seedCheck"],
  },
  "M-44": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a commit keyword that is not one word is refused as pattern-mismatch",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "editor.commitKeyword and editor.consentDeadline are the engine's EXECUTION_UI row",
        "executionUiFor answers, for every engine, the spec its declaration states",
        "every member of an execution UI row has its member in the declaration",
      ],
      "tests/unit/db/execution-ui/census.test.ts": [
        "each row is its declaration's commit keyword and consent deadline, read from the generated execution UI record",
      ],
      "tests/unit/db/execution-ui/shared.test.ts": ["the postgres golden names it in the rolled-back notice"],
    },
    schema: ["/$defs/editor/properties/commitKeyword"],
  },
  "M-45": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a consent deadline chip longer than 128 characters or a sentence longer than 2000 is refused as out-of-range",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "editor.commitKeyword and editor.consentDeadline are the engine's EXECUTION_UI row",
        "executionUiFor answers, for every engine, the spec its declaration states",
      ],
      "tests/unit/db/execution-ui/census.test.ts": [
        "the commit keyword and consent deadline rows are the ones today's code has",
        "each row is its declaration's commit keyword and consent deadline, read from the generated execution UI record",
      ],
    },
    schema: ["/$defs/consentDeadline"],
  },
  "M-46": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a fence alias that is not a lower-case tag is refused as pattern-mismatch, one listed twice as duplicate, and a seventeenth as too-many",
        "a fence alias equal to an engine id of the manifest is refused as fence-alias-engine-id",
        "a fence alias an earlier engine declares is refused as fence-alias-duplicate at the later",
        "a generic fence tag declared as an alias is refused as fence-alias-generic",
        "an engine id that is a generic fence tag is refused as engine-id-generic",
        "an engine declaration's fence aliases are held to the rules the schema cannot state, at pointers into it",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "editor.fenceAliases are the aliases the bundled fence tags map to the engine",
        "the bundled fence tags are the declarations' ids and aliases, and the generic fence tags the schema's",
        "the generic fence tags are Studio's",
        "a reader built from the declarations names and admits every fence tag as fenceTagEngine and isQueryFenceTag do",
      ],
      "tests/unit/lib/sql/fence-tags.test.ts": [
        "an alias names the engine it is an alias for",
        "a generic tag and an absent one name no engine, so they contradict none",
        "the readers answer from the map they are handed: an id or alias it holds names its engine, anything else names none",
      ],
      "tests/unit/lib/catalog/client-fence-tags.test.ts": [
        "a client catalog's fence tags are each served engine's id and aliases, naming that engine, and none of an unavailable engine",
        "a tag two engines name, or a generic tag an engine names, is refused by name as a host defect",
      ],
      "tests/components/rich-text.test.tsx": ["a package engine's fence alias offers its apply control"],
      "tests/unit/lib/agent/plan-draft-dialect.test.ts": [
        "plan mode's draft reads a package engine's fence alias from the served catalog",
      ],
      "tests/isolated/agent-package-engine-grounding.test.ts": [
        "a plan-mode run on a package engine records the block its fence alias tags as its drafted statement",
      ],
      "tests/unit/db/engine-catalog.test.ts": [
        "an alias two declarations state, or one equal to another admitted engine id, is refused by name",
      ],
    },
    schema: ["/$defs/fenceTag", "/$defs/genericFenceTag"],
  },
  "M-48": {
    tests: {
      "packages/provider-sdk/tests/manifest/schema.test.ts": [
        "the manifest schema names no engine id: every editor name is a form, and no enum value is an engine id",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an explain format, a query dialect, a query language, a Monaco language or a formatter language of its form is admitted whatever it names",
        "an explain format, a query dialect, a query language, a Monaco language or a formatter language not of its form is refused as pattern-mismatch at its own pointer",
      ],
      "tests/unit/lib/provider-host/admission.test.ts": [
        "admission refuses a declared Monaco language, formatter language, explain format or query language Studio does not hold, by name at its pointer",
        "admission admits every such name a legacy declaration states",
      ],
      "tests/unit/lib/db/studio-held-names.test.ts": [
        "Studio's held names are its editor languages, the formatter languages its declarations state, its explain strategies and its query languages' tab types",
        "every name a committed declaration states is one Studio holds",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "editor.explainFormat is the format the engine's unconnected provider declares, null exactly where it supports no explain",
        "a variable a provider reads before it connects, set where the generator runs, changes no declaration",
        "the census reads each provider's capabilities in its stated environment, so a variable set where it runs changes none",
        "every declared explain format has Studio's strategy for it",
        "the declaration generator refuses, by engine and pointer, a declaration stating an explain format, query dialect, query language, Monaco language or formatter language Studio does not hold",
      ],
      "tests/unit/lib/explain/registry.test.ts": ["returns null for undefined (provider without explain support)"],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine is offered a plan exactly where it declares an explain format, a register row reviewed its grammar, Studio reads its text as SQL and its execute serves the editor",
        "a format whose statement only its own bundled provider reads is offered to no package engine",
      ],
      "tests/unit/db/record-capabilities.test.ts": [
        "a package record explains exactly where its record offers a plan, in the format it declares",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "a package engine's plan is the declared format's statement, sent through execute",
      ],
    },
    schema: ["/$defs/explainFormat"],
  },
  "M-50": {
    tests: {
      "tests/unit/lib/query-generators-from-entry.test.ts": [
        "Generate Query writes a package dialect's template from its entry",
        "the dialect arm reads the engine's entry, whatever dialect the capabilities name",
        "an own dialect stating no request templates writes nothing, by Studio's sentence",
        "a dialect row stating request templates offers no count, whatever its offersCountQuery states",
      ],
      "tests/hooks/use-tab-manager.test.ts": [
        "a package engine's tree click and Generate Query write its dialect's template",
        "an own dialect stating no request templates opens no tab, and says why",
      ],
      "tests/components/object-tree/package-engine.test.tsx": [
        "a package engine's row menu offers what its own dialect row states",
      ],
      "tests/components/schema-explorer/schema-explorer-dialect.test.tsx": [
        "the mobile menu offers what the engine's own dialect row states",
      ],
      "tests/components/studio/bottom-panel-export-formats.test.tsx": [
        "a package engine's SQL export formats follow its own dialect row",
      ],
      "packages/provider-sdk/tests/manifest/schema.test.ts": [
        "the manifest schema names no engine id: every editor name is a form, and no enum value is an engine id",
        "a dialect's generators admit only a JSON request template",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a request template naming a member twice, or its object member again, is refused as request-member-duplicate at the later name",
        "a request template may fill named members from path segments, and states an object member or segments",
        "a history mask with no flag is refused as too-few, and a flag that is not a long option as pattern-mismatch",
        "an explain format, a query dialect, a query language, a Monaco language or a formatter language of its form is admitted whatever it names",
        "an explain format, a query dialect, a query language, a Monaco language or a formatter language not of its form is refused as pattern-mismatch at its own pointer",
      ],
      "tests/unit/lib/provider-host/admission.test.ts": [
        "admission refuses a declared Monaco language, formatter language, explain format or query language Studio does not hold, by name at its pointer",
        "admission admits every such name a legacy declaration states",
        "a package's own query dialect and tab type are admitted as its data",
      ],
      "tests/unit/lib/provider-host/held-names.test.ts": [
        "the dialect is not a held name; the Monaco language and the query language are",
      ],
      "tests/unit/lib/db/studio-held-names.test.ts": [
        "Studio's held names are its editor languages, the formatter languages its declarations state, its explain strategies and its query languages' tab types",
        "every name a committed declaration states is one Studio holds",
        "the dialect is not a held name; the Monaco language and the query language are",
      ],
      "tests/unit/lib/provider-host/boot.test.ts": [
        "a package's own query dialect is admitted at boot and served with its row, its tabs opening under its name",
      ],
      "tests/unit/db/record-capabilities.test.ts": [
        "a record's own query dialect is answered as the name its entry states",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "editor.dialect is the provider's query dialect with its QUERY_DIALECTS row",
        "QUERY_DIALECTS is the dialect rows the declarations state, one per dialect, each opening tabs of its own name",
        "history keeps no value of a flag the declarations name, as it keeps none of the registry's",
        "every member of a dialect row has its member in the declaration",
        "the declaration generator refuses, by engine and pointer, a declaration stating an explain format, query dialect, query language, Monaco language or formatter language Studio does not hold",
      ],
      "tests/unit/lib/history-mask.test.ts": ["a dialect row answers its mask"],
      "tests/unit/db/kubernetes/history-mask.test.ts": ["the dialect declares exactly the console's credential flags"],
      "tests/hooks/use-query-execution.test.ts": [
        "a history entry keeps none of the flags its engine's catalog entry masks",
      ],
      "tests/unit/editor/tab-language-registry.test.ts": [
        "resolveTabType answers the registry record's tabType before reading the language",
      ],
      "tests/unit/db/dialect-gates-registry.test.ts": [
        "a record that offers profiling, code generation and a count is offered all three",
        "the row passed decides, whatever dialect the capabilities name",
      ],
      "tests/unit/lib/query-generators-dialect-templates.test.ts": [
        "a dialect row's generators write the object's name first and the listed members after it",
        "a segment member is written where its segment is present and not empty, and left out otherwise",
        "each committed dialect template answers what the generator functions it replaced answered",
        "a package engine's dialect row writes its requests through Studio's template reader, which names no engine",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a dialect's request templates are part of its row: a package stating Studio's is admitted, and one stating others or none is refused as query-dialect",
        "a package's dialect named as a bundled one with another row, or its tab type in another editor, is a catalog conflict",
      ],
    },
    schema: [
      "/$defs/queryDialectRow",
      "/$defs/queryDialect",
      "/$defs/historyMask",
      "/$defs/dialectRequests",
      "/$defs/requestTemplate",
      "/$defs/requestTemplateSegment",
      "/$defs/requestTemplateMember",
      "/$defs/requestMemberName",
    ],
  },
  "M-51": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a connect budget of null or within 30,000 to 300,000 ms is admitted",
        "a connect budget below 30,000 ms or above 300,000 ms is refused as out-of-range at the connection's connectBudgetMs",
        "a connect budget that is not a whole number is refused as wrong-type",
        "a connection without connectBudgetMs is refused as missing-key",
      ],
      "packages/provider-sdk/tests/calls/deadline.test.ts": [
        "the host's default connect budget is 70 s, inside the bounds the schema gives a declared one",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "connectBudgetFor answers, for every engine, the budget its declaration states, or the host's default where it states null",
      ],
      "tests/unit/db/connect-budget.test.ts": [
        "the host's default is the pools' 60 s acquire bound plus 10 s",
        "only BigQuery and Snowflake declare a connect budget of their own",
      ],
      "tests/unit/db/bigquery/connect-budget.test.ts": [
        "BigQuery's connect budget covers its connect's dataset list and probe job at the default statement timeout, plus 10 s",
      ],
      "tests/unit/db/snowflake/connect-budget.test.ts": [
        "Snowflake's connect budget covers its connect's two Studio statements at their deadline, plus 10 s",
      ],
    },
    schema: ["/$defs/connectBudget"],
  },
  "M-52": {
    tests: {
      "tests/unit/db/engine-declarations.test.ts": [
        "every claim of the policy and MCP segments is its member of the engine's legacy row in the grant register",
        "every claim of the connection, facets, agent and SQL text segments is the row of Studio's review record of it",
        "each claim the census reads back is a member of the schema's engine declaration, following each oneOf branch",
        "agent mode opens a workflow on exactly the engines the declarations' statement languages and readings and Studio's agent execution record give it",
        "each legacy engine's readOnlyEnforced grant is true exactly where the declaration's write reach is not open",
        "each declaration's policy and MCP segments hold exactly the claims the grant register's legacy rows review",
        "MCP serves statements on exactly the engines the declarations' claims and Studio's agent execution record give it",
      ],
      "tests/unit/db/engine-declaration-readers.test.ts": [
        "only the modules DECLARATION_READERS lists read an engine declaration or a projection of the declarations",
        "a listed reader reads a claim only where CLAIM_READERS lists it, so a declared claim reaches a gate only as Studio's grant of it",
        "the scan finds each way a module could read a declaration or a projection, and passes over a backticked path in a comment",
        "every claim record Studio keeps in core is written by hand, so no projection of the declarations can feed one",
        "the confirmation gate's claims are authored only in the SQL text, read only by its projection, its module, the SQL grammar, the two composers of the server's engine records and the grant reader, and counted by the gate only as its engine's grant, which only the legacy records read by id",
      ],
      "tests/unit/mcp/served-engines.test.ts": [
        "an engine agent mode does not execute on is not served, whatever its rows say",
      ],
      "tests/unit/db/claim-record-readers.test.ts": [
        "the grant reader imports no claim record whose rows moved to the grant register",
      ],
      "tests/unit/db/write-reach-capability.test.ts": [
        "each legacy engine's readOnlyEnforced grant answers what the read-only map answered before it was derived from the record, bar the flipped entries",
      ],
    },
    schema: ["/$defs/policyClaims", "/$defs/mcpClaims"],
  },
  "M-53": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a policy and an MCP segment at every claim's restrictive value are admitted",
        "an engine whose connection, facets, agent and SQL text claims are at their restrictive values is admitted",
        "a catalog read that claims no command, the claim's restrictive value, is admitted",
      ],
      "tests/unit/lib/api/run-confirmation.test.ts": [
        "a package run is classified under the declared grammar its register row reviewed: a read runs, a write asks, a production connection asks its name",
      ],
      "tests/unit/seed/types.test.ts": [
        "refuses readOnly: true on every engine whose write reach is open, naming the type and the field",
        "refuses mcp: true without read roots, at the mcp field, and loads it with them",
        "refuses only the engine the record answers false for",
        "fails a seed with mcp: true and no agent key, naming mcp and the type",
        "refuses either field on a %s seed, which takes no agent credential",
      ],
      "tests/isolated/factory.test.ts": [
        "a databend connection with readOnly: true is refused before anything is built (Databend design 5.7)",
        "libredb takes no agent credential and refuses %s before it connects",
      ],
      "tests/unit/lib/db/provider-cache-key.test.ts": [
        "a non-admin (deny) DuckDB handle keys apart from an admin (allow) one, so they never share a handle",
        "an owner appends a framed segment, no owner is byte-identical, and duckdb and libredb ignore the owner",
      ],
      "tests/unit/db/refuses-denied-file-access.test.ts": [
        "SQLite refuses a handle opened with file access denied, and DuckDB confines one",
      ],
      "tests/api/agent/runs.test.ts": [
        "an OPC UA run that sends statements is refused on a connection without read roots, before a run exists",
      ],
      "tests/unit/mcp/served-engines.test.ts": [
        "an engine MCP is not offered for is not served, whatever its MCP read row says",
        "an agent engine whose MCP read row is false is not served, though every other record lets it through",
      ],
      "tests/unit/mcp/annotations.test.ts": [
        "answers not read-only and not destructive, closed-world, for a reach holding an engine whose row is true",
      ],
      "tests/integration/mcp/context.test.ts": [
        "refuses a connection with no agent credential in Studio's words, naming the connection",
      ],
      "tests/unit/lib/governance/admission.test.ts": [
        "every engine that opens a local file stays ENGINE_UNSUPPORTED, named in GOVERNANCE_ALLOWED_ENGINES or not",
        "a postgres definition without database is skipped as SERVER_LEVEL_NOT_ALLOWED",
      ],
      "tests/unit/lib/db/provider-files.test.ts": [
        "one of Studio's own files is refused by name with the reserved sentence and the connection's own type",
        "either path naming one of Studio's own storage files is refused by name, with the field and the connection's type, before any provider is built",
      ],
      "tests/unit/lib/db/tunnel-decision.test.ts": [
        "%s: a tunnel that is on is refused exactly when its row names a reason",
      ],
      "tests/unit/lib/agent/agent-manifest.test.ts": [
        "%s opens operations and planning, and refuses a statement workflow in agent mode",
        "the operations arm refuses an engine whose grants hold no agent reading",
      ],
      "tests/unit/lib/query-events/redact.test.ts": [
        "every redaction vector produces its redacted text and fingerprint",
      ],
      "tests/unit/components/results-grid-masking-exemption.test.ts": [
        "the rules themselves are untouched: with no declaration the same column is still masked",
      ],
      "tests/unit/lib/agent/composed-catalog-admission-drive.test.ts": [
        "an overlay that does not declare its catalog read a command gets the ordinary refusal",
        "an overlay that claims a command-shaped catalog read on an engine whose register row does not grant it gets the ordinary refusal",
      ],
      "tests/isolated/factory-package-engines.test.ts": [
        "a package engine with no register row is admitted and refused as a granted one, whatever it declares",
      ],
    },
  },
  "M-54": {
    tests: {
      "tests/unit/db/claim-grants.test.ts": [
        "a write reach request is capped at the grant, and read open where no record exists",
        "a claim whose restrictive value is true is granted true where the request or the record is, or no record exists: %s, request %p, record %p",
        "a claim whose restrictive value is false is granted true only where both the request and the record are: %s, request %p, record %p",
        "a denied file access refusal requested keeps its own sentence, one offered against a record's refusal takes the record's, and one offered where no record exists takes core's own",
        "a single-writer file request equal to its grant is read as granted, and any other request leaves the engine refused at every open, by name",
        "an agent credential form request equal to the record, pair for its null row, is read as the record's, and any other, or one with no record, as none",
        "a masking exemption request equal to the record's row is granted, and any other, or one with no record, is read as null",
        "a claim value outside its vocabulary is refused by name, naming the claim and the engine",
        "each engine's readOnlyEnforced grant is true exactly where the granted write reach is not open",
        "each legacy engine's grants are frozen to their leaves, held for exactly the shipped engines",
        "the host path fields granted are the union of the request and the record, and every host path field among the seed-only fields where no record exists",
        "a server level request is read per gate: true at governance admission where either is or no record exists, true at the choice of database only where both are: request %p, record %p",
        "a refused tunnel request keeps its own sentence, one offered against a refusing record takes the record's, and one offered where no record exists takes core's own",
        "a seed agent credential request equal to the record's row is granted as that row, and any other, or one with no record, is read as null",
        "a value outside its vocabulary in Studio's record is refused naming the record, the claim and the engine, never as the engine's request",
        "an admitted package with no grant record reads every claim at its restrictive value",
        "a SQL text claim is granted from the engine's register row only for the grammar that row reviewed, and at its restrictive value otherwise",
        "catalogReadCommandShaped is granted only where the declaration requests it and the row reviews it",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package record's grants are its register row for its name, version, digest and engine, and the restrictive value of every claim where no row exists",
        "a package record's SQL text grants are its register row's for the grammar the row reviewed, and restrictive without a row or for another grammar",
      ],
      "tests/unit/lib/db/record-grant-readers.test.ts": [
        "an admitted package's engine is read at its register row's grant on every db and open reader, and at each claim's restrictive value where no row exists",
      ],
      "tests/unit/lib/agent/record-grant-readers.test.ts": [
        "an admitted package's engine is read at its register row's grant by the statement review, the agent readings, the language grant and the engine pack resolvers, and at each claim's restrictive value where no row or another digest's row exists",
      ],
      "tests/unit/mcp/record-grant-readers.test.ts": [
        "an admitted package's engine is read at its register row's grant by the annotations, the statement arms, both open checks and availability, and at each claim's restrictive value where no row exists",
      ],
      "tests/unit/seed/types.test.ts": [
        "the seed schema reads each refusal's grant from the engine record its type names, not Studio's table",
      ],
      "tests/unit/seed/connection-filter.test.ts": [
        "the projection reads the superseding fields from the engine record its type names",
      ],
      "tests/unit/lib/governance/admission.test.ts": [
        "the gate reads the connection's record's grants: an engine whose record grants exposure keeps the row's MCP opt-in, and one whose record does not leaves it off",
        "a row is skipped as its engine record's grants say: a local file, and a server-level definition",
      ],
      "tests/unit/lib/db/claim-grant-refusal.test.ts": [
        "assertClaimsGranted refuses an engine whose claims leave a refusal at open, naming the type, and passes one with none",
      ],
      "tests/isolated/claim-grant-open-refusal.test.ts": [
        "each of the factory's four entry points refuses an engine left refused at open before any cache lookup, tunnel or build",
      ],
      "tests/unit/db/engine-declaration-readers.test.ts": [
        "every claim record Studio keeps in core is written by hand, so no projection of the declarations can feed one",
      ],
      "tests/unit/db/sql-grammar/statement-redaction.test.ts": [
        "every legacy record's statement redaction is its granted redaction, a command reader bound through the grammar function table",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "every claim of the connection, facets, agent and SQL text segments is the row of Studio's review record of it",
        "every claim of a declaration is read through a named grant",
      ],
    },
  },
  "M-55": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a statement read on an engine not exposed to MCP is refused as statement-read-unexposed",
        "an agent credential required of an engine whose seeds take none is refused as agent-credential-form-missing",
        "a seed agent credential whose form is not the one the agent credential form request names is refused as agent-credential-seed-form-differs, a request of none excepted",
        "read roots required of an engine whose seeds cannot declare them are refused as read-roots-field-undeclared",
        "a denied file access refusal on an engine that reads no file-access posture is refused as denied-file-access-unread",
        "an engine declaration's claims are held to the rules the schema cannot state, at pointers into it",
        "a policy and an MCP segment at every claim's restrictive value are admitted",
      ],
      "tests/unit/db/claim-grants.test.ts": [
        "an engine read as requiring an agent credential its seeds take none of is closed to MCP",
        "an engine read as requiring an agent credential whose granted credential is null, or whose granted form is none, is closed to MCP",
      ],
    },
  },
  "M-56": {
    tests: {
      "tests/unit/db/engine-declarations.test.ts": [
        "connection.readsTrustMaterial is the engine's READS_TRUST_MATERIAL row",
      ],
      "tests/security/provider-trust-material.test.ts": [
        "READS_TRUST_MATERIAL names db2 alone, the engine whose TLS the probe found outside Node's trust store",
        "a caller's trust in the execution context never reaches a provider",
      ],
    },
    schema: ["/$defs/connection/properties/readsTrustMaterial"],
  },
  "M-58": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an agent credential form outside the claim's values is refused as value-not-allowed, and null as wrong-type beside it",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "every claim of the policy and MCP segments is its member of the engine's legacy row in the grant register",
        "the generated unions are Studio's own types",
      ],
      "tests/unit/db/agent-credential-capability.test.ts": [
        "%s: the legacy row's agent credential form is the form its provider declares, null where it declares none",
      ],
      "tests/isolated/factory-package-read-only-session.test.ts": [
        "an agent credential a package engine's grant does not take is refused by name before its package opens, on both read-only sessions",
      ],
    },
    schema: ["/$defs/agentCredentialFormClaim"],
  },
  "M-59": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a masking exemption or inline edit refusal whose pattern or reason is empty or past its bound is refused as out-of-range",
        "a masking exemption whose column pattern does not match whole names only is refused as masking-exemption-unanchored",
        "a masking exemption or inline edit refusal pattern that does not compile is refused as pattern-invalid",
      ],
      "tests/unit/db/masking-exemption-guard.test.ts": ["an unanchored pattern reaches into a rule it was never about"],
    },
    schema: ["/$defs/maskingExemption"],
  },
  "M-60": {
    tests: {
      "tests/unit/db/engine-declarations.test.ts": [
        "every fact of the safeguards segment is its provider's own declaration",
        "each declaration's safeguards segment holds exactly the facts the census reads back to the providers",
        "a declared write reach that misses a path is refused by name by the census, and the generator writes the authored safeguards whatever the provider declares",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "the machine redaction, billed compute and the write paths are no claims, each refused as unknown-key where it is not a member",
        "an engine declaration's safeguards and its new claims are held to their rules, at pointers into it",
      ],
    },
    schema: ["/$defs/safeguards"],
  },
  "M-61": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a write path that is not one of the three reaches, or whose gate or proof is not a .ts module under src with an export name, is refused as no-variant at the path",
        "a write reach claim that is not the summary of the engine's write paths is refused as write-reach-summary-differs",
        "an absent editor write path that names no proof is refused as editor-write-path-unproven",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "the validator admits a write reach claim exactly where it is Studio's summary of the write paths",
      ],
      "tests/unit/db/write-reach-proofs.test.ts": ["every write-reach gate and proof names a real export"],
    },
    schema: ["/$defs/writePaths", "/$defs/writePathProof"],
  },
  "M-62": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a metadata-only answer with no operation or an operation with no column is refused as too-few, and a kind outside name, count and flag as value-not-allowed",
        "a metadata operation or column name outside its pattern is refused as pattern-mismatch",
        "a metadata operation named twice is refused as metadata-operation-duplicate, at the later one",
        "a column named twice in one metadata operation is refused as metadata-column-duplicate, and the same column in two operations is admitted",
        "a masking exemption or inline edit refusal pattern that does not compile is refused as pattern-invalid",
      ],
      "packages/provider-sdk/tests/calls/metadata-only.test.ts": [
        "an answer whose columns are one stated operation's columns in order is held to that operation, the first stated where two share them",
        "an answer with a column out of order, an extra or a missing column, or no first result is refused at its columns as metadata-only-answer-unreadable, naming no column the answer wrote",
        "a cell that is neither null nor of its column's kind, an accessor or a hole is refused at its pointer naming the declared column, the getter never called and no value in the refusal or its sentence",
        "a page whose every cell fits is answered as fresh frozen rows, null admitted in every kind",
      ],
      "packages/provider-sdk/tests/calls/metadata-only-bounds.test.ts": [
        "the metadata-only rows check reads each cell once by its own descriptor, so rows that share one array cost what distinct rows cost, in a bounded child",
        "a cell nested with shared arrays is refused at its pointer without being walked, in a bounded child",
      ],
      "tests/unit/lib/provider-host/core/console.test.ts": [
        "a package's read-only answer is held to its declared metadata-only columns and kinds, and refused whole otherwise",
      ],
      "tests/unit/lib/provider-host/core/contract-session.test.ts": [
        "a read-only statement session states its declaration's metadata-only operations, and no other session does",
      ],
    },
    schema: ["/$defs/metadataOnlyOperation", "/$defs/inlineEditRefusal"],
  },
  "M-64": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a maintenance spec whose label, title or description is empty or past its bound is refused as out-of-range",
        "a maintenance spec for an operation the maintenance facet does not list is refused as maintenance-spec-unlisted",
        "a maintenance operation given two specs is refused as maintenance-spec-duplicate, at the later one",
        "a listed maintenance operation with no spec is refused as maintenance-spec-missing, at the operation",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "facets.maintenanceSpecs is its provider's own maintenance specs, one for each operation its facet lists, in the facet's order",
        "maintenanceControl and declaredEntityOperations answer from each declaration what they answer from its provider, for every operation, placement and kind",
        "each declaration's maintenance specs hold exactly Studio's spec members and the operation they name",
        "a provider's maintenance spec missing for a listed operation, or given for an unlisted one, is refused by name by the census",
      ],
      "tests/api/db/maintenance.test.ts": ["non-admin user returns 403"],
      "tests/components/admin/OperationsTab.test.tsx": [
        "confirming sends exactly one request for the whole database",
        "kill button opens confirmation dialog",
      ],
    },
    schema: ["/$defs/maintenanceSpec", "/$defs/facets/properties/maintenanceSpecs"],
  },
  "M-65": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a maintenance spec that places its operation nowhere is refused as maintenance-spec-unplaced, and kill's is admitted",
        "a typed confirmation is admitted only on a spec placed over the whole database alone, with a title and a description, and refused elsewhere as maintenance-typed-confirmation-unasked",
        "a typed target is admitted only on a spec placed on a row alone, and refused elsewhere as maintenance-typed-target-unasked",
        "a maintenance preview no per-row control shows is refused as maintenance-preview-unplaced",
        "an engine declaration's maintenance specs are held to their rules, at pointers into it",
      ],
      "tests/api/db/maintenance.test.ts": [
        "an operation that takes no target refuses a request that names one",
        "an operation that requires a target refuses a request without one",
        "kill keeps its session-id target, which neither placement describes",
      ],
      "tests/components/admin/OperationsTab.test.tsx": [
        "a typed-target control sends nothing until the row's own name is typed exactly, then sends once",
        "a whole-database card with a typed confirmation still asks for the connection's name, not a row's",
      ],
    },
  },
  "M-67": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an agent overlay member Studio's declaration has no place for is refused as unknown-key",
        "an engine that speaks a statement language with no agent overlay is refused as agent-overlay-missing",
        "an agent overlay on an engine that speaks no statement language is refused as agent-overlay-unspoken",
        "an SQL engine with no dialect is refused as agent-dialect-missing",
        "a dialect on an engine of another family is refused as agent-dialect-unspoken",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "the server registry holds each engine module's overlay, member by member",
        "every data member of each declared dialect is what the server registry's dialect holds, null where it is unsupported",
        "every engine's server facet, through runServerPack, is its family's with exactly the derivations its declaration names",
        "each engine's family and client dialect, through the client registry, are its declared language and the client view of its declared dialect",
        "the SQL catalog and composer requirements and the composed capture hold on exactly the engines whose declared dialect supplies them",
        "each declaration's agent overlay holds exactly the members of the schema's overlay and SQL dialect",
        "an agent overlay member the declaration has no place for, a grounding given as a value, and a pattern flag it does not take are refused by name by the generator",
        "agent mode opens a workflow on exactly the engines the declarations' statement languages and readings and Studio's agent execution record give it",
      ],
    },
    schema: ["/$defs/agentOverlay", "/$defs/agent/properties/overlay"],
  },
  "M-68": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an estimating plan that is neither an EXPLAIN prefix nor the session mode is refused as no-variant",
        "a statistics reading without a catalog read is refused as statistics-without-catalog-read",
        "a catalog capture without a catalog read is refused as catalog-capture-without-catalog-read",
        "a kind word given twice is refused as capture-kind-word-duplicate, at the later one",
        "an estimating prefix that executes the plan is refused as plan-estimate-prefix-executes",
        "a profile type pattern that does not compile is refused as pattern-invalid",
        "an engine declaration's agent overlay is held to its rules, at pointers into it",
      ],
      "tests/unit/lib/agent/engine-overlays.test.ts": [
        "an engine that reads statistics also reads its catalog, since the statistics read is a catalog kind",
        "an engine that captures its catalog also composes every kind it captures",
      ],
    },
    schema: ["/$defs/sqlDialect", "/$defs/catalogRead", "/$defs/planEstimatePrefix", "/$defs/captureKindWord"],
  },
  "M-69": {
    tests: {
      "tests/unit/db/operations/statement-guard.test.ts": [
        "only the plan-execution schema admits EXPLAIN ANALYZE",
        "the query read admits the statement the server composed, though its verb is no read",
        "the same text with no admission is refused as it always was",
        "an admission a caller wrote itself is refused, as any text a model sends would be",
        "only the query read takes an admission: plan inspection and the profile keep the strict read input",
        "only the catalog read mints an admission, for the catalog statement itself or for its statistics kind",
      ],
      "tests/unit/lib/agent/composed-catalog-admission-drive.test.ts": [
        "the identical command written by the model is refused before it is sent, as it always was",
        "an overlay that claims a command-shaped catalog read on an engine whose register row does not grant it gets the ordinary refusal",
      ],
      "tests/unit/lib/agent/elasticsearch-catalog-read.test.ts": [
        "each composed command is admitted by identity, and refused as model text",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "every claim of the connection, facets, agent and SQL text segments is the row of Studio's review record of it",
      ],
      "tests/unit/db/claim-grants.test.ts": [
        "catalogReadCommandShaped is granted only where the declaration requests it and the row reviews it",
        "for every shipped engine, the granted catalogReadCommandShaped is its declaration's request and its register row's review",
      ],
    },
  },
  "M-73": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "TLS modes in the provider contract's order, %s, are admitted",
        "a TLS mode outside the provider contract's modes is refused as value-not-allowed at its own pointer",
        "a TLS mode listed twice is refused as duplicate at the second",
        "a TLS mode listed after one the provider contract orders after it is refused as tls-mode-order, at each such mode",
        "a TLS mode out of order is refused in one sentence naming its pointer and no mode",
        "a TLS offer stated as the word %s is refused as wrong-type",
        "a TLS offer with no modes member is refused as missing-key, and one with another member as unknown-key",
      ],
      "tests/unit/provider-sdk/call-surface-parity.test.ts": [
        "the manifest's TLS modes are Studio's published SSL modes, in its order",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "connection.tls lists TLS modes exactly where the dialog offers the SSL panel",
      ],
      "tests/unit/lib/db/connection-form.test.ts": [
        "a composed form offers the SSL / TLS panel exactly where its engine lists any TLS mode, one or several",
      ],
      "tests/unit/lib/db/provider-field-census.test.ts": [
        "every engine that lists TLS modes lists each of the provider contract's modes, in its order, and an engine lists none exactly where the dialog offers no SSL / TLS panel",
      ],
      "tests/unit/db/engine-projections-removal.test.ts": [
        "the connection forms built with the fixture engine hold its entry, and with it removed are exactly a fresh build from the remaining set and the committed module",
      ],
      "packages/provider-sdk/tests/net/request.test.ts": [
        "an https origin whose caller states no verification is refused",
      ],
    },
    schema: ["/$defs/tlsMode", "/$defs/tlsOffer"],
  },
  "M-76": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an agent reading whose monitoring panel the engine does not offer is refused as agent-reading-panel-not-offered",
        "the health reading and a reading whose panel the engine offers are admitted",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "each declaration is admitted by the schema's engine declaration and its rules",
      ],
      "tests/unit/db/engine-facets/census.test.ts": [
        "every agent reading is the kind of a panel the row offers, or health",
      ],
    },
    schema: ["/$defs/agentReading"],
  },
  "M-84": {
    tests: {
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package record's grants are its register row for its name, version, digest and engine, and the restrictive value of every claim where no row exists",
        "a register row for another version or digest of the same package grants nothing",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "a package engine whose register row grants its own words answers its error through core's scrub, and one without a row answers Studio's sentence naming its code",
        "a package engine whose register row grants its own words answers its warnings through core's scrub",
      ],
      "tests/api/db/test-connection-package-engine.test.ts": [
        "a granted package's open failure answers a not-sent connection error with its scrubbed words, as a code-only one answers Studio's sentence",
        "a package engine whose register row grants its write reach opens a read-only connection, and one without a row is refused before the open",
      ],
      "tests/unit/lib/provider-host/boot.test.ts": [
        "an admitted package's engine record carries its lock entry's verified digest",
        "a bundled package's manifest grants are its engine's register row, and a bundled lock entry with grants is refused",
        "a bundled manifest grant the register's code rules refuse stops the boot, naming the package",
        "an operator package's manifest grants are not read, and boot names the package once",
        "each claim an operator grant loosens is named once at boot",
        "a lock grant whose key the handed register already holds is thrown as duplicate-key",
      ],
      "tests/unit/lib/provider-host/providers-lock.test.ts": [
        "a lock entry's grant is read for its own name, version and digest, and a version-1 lock with one is refused",
        "a lock grant outside the register row schema or its entry's engines is refused as PROVIDER_LOCK_INVALID by pointer, never by value",
        "the bundled providers directory's lock is refused by pointer where an entry holds a grant, and an operator's lock with one is read",
      ],
      "tests/unit/scripts/bundled-providers.test.ts": ["the bundled lock carries no grant"],
      "tests/unit/scripts/library-providers.test.ts": [
        "the staged engines carry the grants of each bundled package's manifest",
      ],
      "tests/unit/db/register-package-row-census.test.ts": [
        "each first-party engine's grant states the digests of its own grammar and language data",
        "a first-party grant that differs from its own manifest or breaks the register's rules fails the census by package, engine and member",
      ],
      "tests/unit/db/manifest-grant-form.test.ts": [
        "the manifest's grant form is the grant register's row form, member for member",
      ],
      "tests/unit/codeowners.test.ts": [
        "every claim-bearing path has an owner under the last matching rule",
        "a removed, narrowed or shadowed rule leaves a claim-bearing path unowned, and a pattern outside the read subset is refused by its line",
      ],
      "tests/unit/db/grant-register-legacy-rows.test.ts": ["the committed register holds legacy rows only"],
      "tests/unit/lib/db/library-admission.test.ts": [
        "a bundled package's manifest grant is its engine's grant in the library",
      ],
      "packages/grant-register/tests/reader.test.ts": [
        "a package row is answered only for its exact name, version, digest and engine",
      ],
      "tests/unit/db/claim-record-readers.test.ts": [
        "only the grant reader imports the grant register, and the scan finds each way a module could import it",
      ],
    },
    schema: ["/$defs/engineDeclaration/properties/grants"],
  },
  "M-85": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine declaration states its statement language data or null, and the data's name equals its agent statement language",
        "a statement language's agent part states its request form as data: a bound in characters, the closed key set, each key's value rule, the keys each read requires or refuses, and each refusal's code and sentence, and names no function",
        "a statement language's agent part states its text as data: the copy, the investigation's words, the posture, the grounding and the advice, each a text or its parts with the values Studio fills, and names no function",
        "a statement language's agent part states its MCP statement tool as data or null: the tool's name, whether its engines hold a table and its words, each a text or its parts with the values Studio fills, and names no function",
        "a declared text naming a value Studio does not fill into it is refused by name at the fill's pointer",
        "an agent text holds no control character and no character that makes text read other than it is written",
        "an agent part on an engine whose agent mode sends no statement is refused at the agent part",
        "the MCP tool's least timeout is bounded, and a contained text is one to eight code points",
        "each member a declared language adds after M-8's amendment may be absent, and where present is checked",
      ],
      "packages/provider-sdk/tests/manifest/declared-request-form.test.ts": [
        "a refused group refuses a name containing one of its texts anywhere, after its names and prefixes",
      ],
      "tests/unit/lib/agent/declared-language-admission.test.ts": [
        "a data-declared language's statement is admitted or refused by its declared request form, with its declared sentence and code, and never quoted",
      ],
      "tests/unit/lib/agent/declared-language-pack.test.ts": [
        "a data-declared language's client, server and MCP facets are composed from its data, with no module of its own",
        "a declared text naming a placeholder Studio does not fill is refused by name",
        "a declared MCP tool whose name a module language's tool or another declared language's tool holds is refused by name when the registries are composed",
        "a declared language's plan may be prose with its own plan posture",
        "a declared MCP tool states its least timeout, whether its answers carry warnings and whether it withholds the database setting, and each member absent or at its fixed value composes today's facet",
      ],
      "tests/unit/lib/agent/posture.test.ts": [
        "plan mode on an engine granted a declared language shows the plan posture its catalog entry carries",
      ],
      "tests/unit/lib/agent/declared-language-drive.test.ts": [
        "a crafted data-declared language on a legacy engine is fenced on the MCP path with its declared sentence and offered as its statement tool",
      ],
      "tests/isolated/agent-package-engine-drive.test.ts": [
        "agent mode and a statement plan state a package engine's writtenIn sentence under its language grant, and neither under a digest one byte off",
      ],
      "tests/unit/db/language-digest.test.ts": [
        "the agent part's text is digested with the rest of the data: any changed byte, fill or part boundary changes the digest, and member order does not",
        "the agent part's MCP statement tool is digested with the rest of the data: any changed name, flag, byte, fill or part boundary changes the digest, and member order does not",
      ],
    },
    schema: [
      "/$defs/statementLanguageData",
      "/$defs/statementLanguageAgent",
      "/$defs/agentRequestForm",
      "/$defs/agentLanguageText",
      "/$defs/agentText",
      "/$defs/agentMcpTool",
      "/$defs/agentMcpText",
      "/$defs/agentMcpLeastTimeout",
      "/$defs/agentTextPlanPosture",
      "/$defs/agentRequestRefusedNames",
      "/$defs/agentTextWrittenIn",
    ],
  },
  "M-86": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine declaration states its statement language data or null, and the data's name equals its agent statement language",
        "a statement language's confirmation states its operations, its reader kind, whether it decides alone, whether the safety analysis may read it and its byte bound, and names no function",
        "the statement language name is a form, not Studio's list",
        "statement language data named after the SQL family is refused at its name, since an engine that speaks SQL states null",
        "a reader kind that names no operation lists no operation",
        "an engine declaration's statement language data is refused at its own pointer under validateEngine",
        "no statement language data refusal carries the name or the operation it refuses",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "every declaration states its statement language data, as data or as null, and only the statement language module projects it",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "a package engine's declared language data, reviewed by its row with decidesAlone granted, runs a SQL write, answers 413 past its stated byte bound, and one changed byte reads the statement as SQL",
      ],
    },
    schema: [
      "/$defs/statementLanguageData",
      "/$defs/statementConfirmation",
      "/$defs/operationReaderKind",
      "/$defs/operationName",
    ],
  },
  "M-87": {
    tests: {
      "packages/grant-register/tests/reader.test.ts": [
        "a package row granting readsSqlText false or decidesAlone true with no language digest is refused by name",
        "a package row granting a statement language other than SQL with a null digest is refused by name",
        "the statement language is a name of the form, and no row is refused for naming a language Studio has no module for",
      ],
      "tests/unit/db/claim-grants.test.ts": [
        "the language and decidesAlone are granted for declared language data only under the digest the row reviewed",
        "an engine with no SQL text is granted readsSqlText false and decidesAlone under its reviewed language digest alone, and nothing under a changed byte, a null digest, a row reviewing a grammar or a row granting neither",
      ],
      "tests/unit/lib/query-events/build.test.ts": [
        "an engine whose record holds no grammar keeps no statement and no error text and reads its kind as OTHER, and grants that say a row reviewed its grammar are a host defect",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package record's statement language, decides-alone and text-not-SQL grants are its register row's only for the statement language data the row reviewed, and one changed byte of that data grants none of them",
      ],
      "tests/unit/db/grant-register-legacy-rows.test.ts": [
        "every legacy row's language digest equals the digest of its declaration's statement language data, null for null",
      ],
      "tests/unit/lib/agent/fixture-language-served.test.ts": [
        "the out-of-tree fixture's own language, granted by a planted row, is served on the confirmation gate, in agent mode and on MCP with no composer change",
        "with the row's digest off by one byte it is served on none",
      ],
      "tests/unit/db/destructive-commands.test.ts": [
        "the browser's gate compiles a package engine's row from its entry's confirmation part",
      ],
    },
  },
  "M-88": {
    tests: {
      "tests/unit/mcp/served-engines.test.ts": ["a package engine granted exposure by its row is served"],
      "tests/unit/mcp/statement-arms.test.ts": [
        "a package language granted by its row composes its arm with no composer change",
        "the SQL arm serves a package engine that takes a read-only execute",
        "a declared MCP tool's least timeout refuses a smaller timeout_ms before anything is acquired, and its withheld database is left out of list_connections",
      ],
      "tests/integration/mcp/run-statement-package-engine.test.ts": [
        "a package engine's statement is served by its language's tool through its read-only statement session",
        "a declared language's warnings reach notes only under an own-words grant",
        "a package SQL engine's read is served by run_read_query through its read-only statement session, each page a statement Studio wrote",
      ],
      "tests/unit/mcp/execution-fence.test.ts": [
        "a package engine whose row reviews no grammar is fenced under the default grammar and its query events keep none of its statement text",
      ],
      "tests/unit/lib/agent/declared-language-drive.test.ts": [
        "a package's own language, granted by its row, is composed from the installed catalog and drives a run with no composer change",
        "a package engine whose row reviews no grammar is fenced under the default grammar and its query events keep none of its statement text",
      ],
      "tests/isolated/agent-package-engine-drive.test.ts": [
        "an agent-mode run in a package's own declared language is driven from its ledger, grounds and sends its statements through the package's read-only statement session",
      ],
      "tests/unit/lib/agent/fixture-language-served.test.ts": [
        "the out-of-tree fixture's own language, granted by a planted row, is served on the confirmation gate, in agent mode and on MCP with no composer change",
      ],
    },
  },
  "M-89": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine declaration states its object model: its container levels, path shapes and name spelling, its kinds with their columns, source, edit flags and row actions, and its agent walk and schema diff scopes, every member required",
        "an engine of a package that offers objects.tree is refused as object-model-missing unless its declaration states its object model",
        "a repeated container level id or object kind id is refused at the later one's pointer",
        "a container level list other than none, schema, catalog, or catalog then schema is refused at the levels' pointer",
        "a second row action stating activates for a kind an earlier activating action names is refused at its activates",
        "a maintenance spec naming a kind the object model does not state is refused at its pointer",
        "a masked kind the object model does not state is refused at its pointer",
        "a row action, a child kind, an attached kind or a catalog capture kind word naming a kind the object model does not state is refused at its pointer",
        "a maintenance spec kind or a catalog capture kind word of an engine that states no object model is refused at its pointer",
        "an engine declaration's object model is refused at its own pointer under validateEngine",
        "an object model refusal carries no value of the manifest",
      ],
      "packages/provider-sdk/tests/manifest/schema.test.ts": [
        "the object model is bounded: two container levels, 64 object kinds, 16 row actions, and 64 kinds in each kind list",
      ],
      "tests/unit/db/object-model-declarations.test.ts": [
        "each legacy provider's object model, projected into its declaration, is admitted by the SDK's schema and every object model rule, under each connection variant reachable without a server",
        "the variants reach exactly the engines whose model depends on the connection, and skip exactly the engines that refuse a variant's connection",
        "each shipped provider's bridged session states the projection of its capabilities' object model, under each connection variant",
        "every object kind reader answers the same over each projected model as over its provider's capabilities",
        "the host's tree request check admits exactly the levels and kinds the object kind readers admit, over every projected model",
        "a planted projection fails each object model rule by name at its pointer",
        "the projection reads every member of the schema's object model and of each kind, and every member a provider answers is read or classified",
      ],
      "packages/provider-sdk/tests/calls/request.test.ts": [
        "a containers parent deeper than the object model's levels is refused as request-level-not-stated at its pointer",
        "a container no path shape of the object model's levels admits is refused at its pointer, under exact and prefixes alike",
        "a kind the object model does not state is refused as request-kind-not-stated at its pointer, an inherited name included, without throwing",
        "a describe's path is not read, and every refusal names a pointer and never a value of the request",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served tree call naming a level or a kind its engine's object model does not state is refused before any frame",
      ],
      "tests/unit/lib/provider-host/core/objects.test.ts": [
        "a tree call naming a level or a kind the session's object model does not state is refused as a record before the call, and the provider is never called",
        "a session that offers objects.tree and states no object model is a host defect, named, and a session that does not offer it is refused first",
      ],
      "tests/unit/lib/provider-host/core/contract-session.test.ts": [
        "a package session states the object model its declaration states",
      ],
      "tests/isolated/editor-cache-package-engines.test.ts": [
        "a package engine's session states its declaration's object model, and a tree call naming a kind it does not state is refused before the package is called",
      ],
      "tests/unit/lib/provider-host/legacy-bridge.test.ts": [
        "the bridged session states the object model its provider's capabilities answer",
        "a bridged tree call naming a kind its provider's object model does not state is refused before the provider is called",
      ],
      "tests/unit/lib/provider-host/access.test.ts": [
        "a refusal of a level or a kind the session's object model does not state is Studio's own refusal, outcome not-sent, in Studio's words with no value of the request",
      ],
      "tests/unit/db/object-kinds.test.ts": [
        "every object kind reader takes the session's model, not a built provider's capabilities",
      ],
      "tests/unit/lib/api/object-tree.test.ts": [
        "the editor's tree reads every read on one bridged session, and its object model is that session's",
      ],
      "tests/unit/db/container-walk.test.ts": [
        "a walk reads its depth and its kind-naming containers from its source's object model",
      ],
      "tests/api/db-objects.test.ts": [
        "a list or describe naming a kind the connection's object model does not state is refused before any provider call, outcome not-sent, in Studio's words",
        "the source route reads the object model the bridge states for the provider: an unstated kind is refused by name and the edit flag is the model's",
        "a containers parent deeper than the connection's object model states is refused at the edge, outcome not-sent",
      ],
      "tests/unit/lib/api/object-route-model-readers.test.ts": [
        "no object route or its helpers reads a provider's capabilities, but the edit routes parked with 10c5's edit",
        "a planted call is found in every spelling, and a comment or a string naming the member is not a call",
      ],
    },
    schema: ["/$defs/engineDeclaration/properties/objects", "/$defs/objectModel"],
  },
  "M-90": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a tool rule naming a tool its workflow does not offer is refused at its pointer",
        "a tool written as an absence is no naming, its no in any letter case and a sentence's first word among them",
        "a tool description or an omission advice naming a tool the investigation does not offer is refused at its pointer",
        "an MCP description over the bound or without its engines part is refused at its pointer",
      ],
      "tests/unit/lib/provider-host/admission.test.ts": [
        "admission refuses a declared tool rule naming a tool its workflow does not offer as PROVIDER_SCHEMA_INVALID at the rule's pointer",
        "admission refuses an over-long or engine-less MCP description as PROVIDER_SCHEMA_INVALID at its pointer",
      ],
      "tests/unit/lib/agent/tool-offer-census.test.ts": [
        "Studio's offered tools of each workflow equal the SDK's vocabulary",
      ],
      "tests/unit/mcp/descriptions.test.ts": [
        "the SDK's MCP description bound, its fills at their longest and the notice fit the 2,048 characters a statement tool's description keeps",
      ],
    },
  },
  "M-91": {
    tests: {
      "tests/unit/lib/catalog/engine-order.test.ts": [
        "the picker lists external engines and then embedded ones, each by display name under the base-sensitivity collator, ties by id",
        "a package engine's place is its display name's: no manifest member places it",
      ],
      "tests/components/ConnectionModal-picker.test.tsx": [
        "the picker lists the catalog's external engines and then its embedded ones, each by display name",
        "a new connection names no engine until one is chosen",
        "a package engine is listed in its place",
      ],
      "vscode-extension/test/unit/backend/engine-catalog.test.ts": [
        "offers every external engine, in the picker's order, when no list is set (criterion 2)",
      ],
    },
    schema: [
      "/$defs/engineDeclaration/properties/displayName",
      "/$defs/engineLocation",
      "/$defs/engineDeclaration/additionalProperties",
    ],
  },
  "M-92": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine's presentation is optional, its icon takes only the closed shape form, and its colour only an identity token",
        "a presentation's labels are bounded display text: every required label, each within its bound, with no control or direction character",
      ],
      "tests/unit/lib/engine-presentation.test.ts": [
        "the presentation colours are the theme's identity tokens, and each is drawn by a class Studio writes out whole",
        "a package engine's declared icon and colour are drawn, and an engine that declares none is drawn with the neutral pair",
        "an engine that declares only its icon or only its colour is drawn with the neutral one of the other",
      ],
      "tests/api/db/provider-meta.test.ts": [
        "a package engine's declared labels are answered, and none where it declares none",
      ],
    },
    schema: ["/$defs/engineDeclaration/properties/presentation", "/$defs/presentation"],
  },
  "M-93": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine's cautions are optional, and each slot is a declared count value",
      ],
      "tests/unit/lib/provider-host/admission.test.ts": [
        "admission refuses a caution whose slot names no declared value as PROVIDER_SCHEMA_INVALID at its pointer",
      ],
      "packages/provider-sdk/tests/calls/cautions.test.ts": [
        "a named caution is the declared sentence with its counts written in, and the one-count sentence for exactly one",
      ],
      "packages/provider-sparkplug/tests/unit/cautions.test.ts": [
        "a window that saw no message answers the quiet-plant caution with its seconds, in the legacy words",
      ],
    },
    schema: ["/$defs/engineDeclaration/properties/cautions", "/$defs/caution", "/$defs/cautionValue"],
  },
  "M-94": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an agent walk scope of none reads no container, and is refused beside a container it names, a rule for when no default is marked, a schema diff that reads the agent walk, or a model with no kind the tree lists",
      ],
      "packages/provider-sparkplug/tests/unit/manifest.test.ts": [
        "the manifest states an agent walk scope of none, since every read-only session answers no container and no object",
      ],
      "packages/provider-sparkplug/tests/integration/agent-provider.test.ts": [
        "under a readOnly policy the tree answers no container and no object, and describe and source are refused",
      ],
    },
    schema: ["/$defs/agentWalkScope"],
  },
  "M-95": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a paste's URL form is one to eight schemes, each a lower-case scheme, a port from 1 to 65535 and a TLS mode or null, with a parameter name or null",
        "a paste states a reader or a URL form, and a URL form's scheme is one of its formats",
        "a URL form listing a scheme twice, in one form or in two engines of one manifest, is refused as url-form-scheme-duplicate at the later scheme",
        "a URL form on an engine that lacks a field it fills is refused as url-form-field-undeclared",
        "a URL form's TLS mode the engine does not list is refused as url-form-tls-mode-unlisted",
        "a URL TLS reader beside a URL form is refused as url-tls-with-url-form",
      ],
      "tests/unit/db/connection-string/declared-url-form.test.ts": [
        "a package engine's declared URL form fills the form: the default port, the secret from its query parameter or the URL's password, and the fixed TLS mode",
        "a form with three schemes reads each with its own default port and TLS word, and a catch-all form is offered a paste after every other reader",
        "a form reads the user and the path only where it says so, and never decodes a part it does not read",
        "a declared form claims only its own schemes, and a text that is no URL parses to null",
        "a package engine whose paste names a reader gets no row",
      ],
      "tests/unit/db/connection-string/compose.test.ts": [
        "a declaration stating a URL form composes Studio's reader over it and binds no function",
      ],
      "tests/unit/db/connection-string/paste.test.ts": [
        "a served engine whose paste states a URL form names its formats, in the picker's order",
      ],
      "tests/hooks/use-connection-form.test.ts": [
        "a paste a package engine's declared form claims is read in the browser and sent nowhere",
      ],
      "vscode-extension/test/unit/backend/connection-parse.test.ts": [
        "reads a package engine's declared URL form, and answers the label of its served entry",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a URL form's scheme a bundled paste reader claims, as its own, as an alias or as the catch-all, refuses the package as paste-scheme",
        "two packages whose URL forms list one scheme are both refused as paste-scheme, whatever the order",
        "a URL form listing a scheme no reader claims is kept, and a named reader is not read by the rule",
      ],
    },
    schema: ["/$defs/connectionStringUrlForm"],
  },
  "M-96": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine's schema refresh pattern is optional, compiles, and holds no group a runtime does not read",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine's schema refresh pattern is its declared source, and null where it states none",
      ],
      "tests/unit/db/record-capabilities.test.ts": [
        "a package engine's object tree is re-read after the statements its declared pattern matches, in any case, and after none where it states none",
        "a record that declares each capability answers it, and one that declares none answers what its absence reads as",
      ],
    },
    schema: ["/$defs/schemaRefreshPattern", "/$defs/editor/properties/schemaRefresh"],
  },
  "M-97": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an object model may state whether the engine declares foreign keys",
      ],
      "tests/unit/db/record-capabilities.test.ts": [
        "a package engine's foreign key claim is its declared model's, and absent where its model states none",
        "a record that declares each capability answers it, and one that declares none answers what its absence reads as",
      ],
      "tests/integration/mcp/inspect-schema-package-engine.test.ts": [
        "inspect_schema reads no foreign keys on a package engine whose model declares none, and says Studio reads none there",
      ],
    },
    schema: ["/$defs/objectModel/properties/declaresForeignKeys"],
  },
  "V-1": {
    tests: {
      "packages/provider-sdk/tests/values/tags.test.ts": [
        "the codec writes and reads exactly the schema's value tags",
        "a tag the schema does not name is refused on decode",
      ],
    },
    schema: ["/$defs/valueTag"],
  },
  "V-2": {
    tests: {
      "packages/provider-sdk/tests/values/codec.test.ts": [
        "every bigint from -2^63 to 2^64 - 1 round-trips as its decimal digits",
        "every Uint8Array and Buffer round-trips as canonical base64, byte for byte",
        "every valid Date round-trips as its toISOString text, the range ends included",
        "NaN, Infinity and -Infinity round-trip as their words",
        "a JSON value with no tagged kind passes through both ways unchanged",
      ],
    },
  },
  "V-3": {
    tests: {
      "packages/provider-sdk/tests/values/codec.test.ts": [
        "an object whose keys are exactly $ and v round-trips at any depth and is never read as a tag",
        "an object with $ alone or with a third key is not wrapped",
        "a __proto__ key stays an own key",
      ],
    },
  },
  "V-4": {
    tests: {
      "packages/provider-sdk/tests/values/codec.test.ts": [
        "every value outside the codec's domain is refused by kind, naming its JSON Pointer and never its value",
        "a bigint outside the 64-bit range is refused, naming its path",
        "an invalid Date is refused on encode",
        "a ValueCodecError is an Error with its own name",
      ],
    },
  },
  "V-5": {
    tests: {
      "packages/provider-sdk/tests/values/codec.test.ts": [
        "digits with a plus sign, a leading zero, an exponent, spaces or -0 are refused on decode",
        "base64 that is malformed, unpadded, URL-safe or non-canonical is refused on decode",
        "a timestamp that is not exactly toISOString's text is refused on decode",
        "an obj payload whose keys are not exactly $ and v is refused on decode",
        "an unknown tag or a payload of the wrong type is refused on decode, naming its path",
        "decode refuses a value JSON cannot produce",
      ],
    },
  },
  "V-8": {
    tests: {
      "packages/provider-sdk/tests/values/codec.test.ts": [
        "a value inside MAX_VALUE_DEPTH arrays and objects round-trips, and one level more is refused on encode and decode, naming its path",
        "a tagged value adds no level, so the bound counts the value's own arrays and objects",
      ],
      "packages/provider-sdk/tests/values/codec-depth.test.ts": [
        "a value nested far past any stack is refused by the depth rule in a bounded Node child, never a RangeError",
      ],
    },
  },
  "V-9": {
    tests: {
      "packages/provider-sdk/tests/values/codec.test.ts": [
        "an object member whose value is undefined is left out, and undefined anywhere else is refused",
        "the obj escape is decided on the members written",
      ],
    },
  },
  "E-1": {
    tests: {
      "packages/provider-sdk/tests/errors/kinds.test.ts": [
        "the kinds a provider raises and the kinds only core raises partition the record's kinds",
      ],
      "tests/unit/db/provider-error-kinds.test.ts": [
        "every error class Studio declares has a kind the contract places",
        "provider code constructs and extends only classes of the kinds a provider may raise",
        "provider code charges the read allowance only where the record names, so its refusal is the one core kind a provider passes on",
      ],
      "tests/unit/lib/db/error-record.test.ts": [
        "every class errors.ts exports has exactly one kind, and no two share one",
      ],
    },
  },
  "E-2": {
    tests: {
      "tests/unit/lib/db/error-record.test.ts": [
        "a TransportError answers connection, whatever its own kind field says",
        "a value that is no error class answers internal",
      ],
    },
  },
  "E-3": {
    tests: {
      "tests/unit/lib/db/error-record.test.ts": [
        "a missing or unknown kind or code is refused, naming the field",
        "a malformed sqlState or engineCode is refused, naming the field and not the value",
        "an unknown outcome or session state is refused",
        "an extra key is refused",
        "every generated record over the whole shape crosses JSON and the reader unchanged",
      ],
    },
  },
  "E-4": { tests: { "tests/unit/lib/db/error-record.test.ts": ["no record holds any text the error carries"] } },
  "E-5": {
    tests: {
      "tests/unit/db/provider-error-kinds.test.ts": ["provider code never writes an error's outcome"],
      "tests/unit/lib/db/error-record.test.ts": [
        "a refusal before send answers not-sent wherever it is raised",
        "every other class answers unknown",
        "Studio's refusal of an offset it did not see applied answers not-sent wherever it is raised",
      ],
      "tests/unit/db/errors.test.ts": [
        "is an OffsetUnsupportedError only Studio raises, outcome not-sent",
        "a failure the connect raises keeps its identity and answers not-sent",
        "a connect deadline becomes a ConnectionError that answers not-sent",
        "a failure the checkout raises is thrown as its mapped class and answers not-sent",
        "a checkout deadline becomes a ConnectionError naming the wait that answers not-sent, the deadline kept as its cause",
        "a TransactionLostError raised before anything was sent answers not-sent, and one raised without beforeSend answers unknown",
      ],
      "tests/integration/db/postgres-provider.test.ts": [
        "a pool checkout that fails answers its mapped class with outcome not-sent and sends nothing",
        "a begin whose pool checkout fails answers its mapped class with outcome not-sent, sends nothing and holds no transaction",
        "%s on a held transaction whose session already ended answers TRANSACTION_LOST with outcome not-sent and sends nothing",
      ],
      "tests/integration/db/mysql-provider.test.ts": [
        "a pool checkout that fails answers its mapped class with outcome not-sent, not an internal error",
        "a begin whose pool checkout fails answers its mapped class with outcome not-sent, not an internal error",
      ],
      "tests/integration/db/oracle-provider.test.ts": [
        "a pool checkout that fails answers its mapped class with outcome not-sent and sends nothing",
        "a begin whose pool checkout fails answers its mapped class with outcome not-sent and holds no transaction",
      ],
      "tests/unit/lib/provider-host/host-rules.test.ts": ["a checkout failure inside execute answers not-sent"],
      "tests/unit/lib/provider-host/access.test.ts": [
        "a call the caller left is answered as QueryCancelledError, not-sent before the call and unknown after it",
        "a call past its deadline is answered as StudioTimeoutRefusal, not-sent before the call and unknown after it",
      ],
    },
  },
  "E-7": {
    tests: {
      "tests/unit/db/driver-row-kinds.test.ts": [
        "each answer a driver row gives maps to one error kind, keeping the driver's SQLSTATE",
      ],
      "tests/unit/db/driver-errors.test.ts": [
        "answers every corpus input exactly as the shared mapping answered it before the move",
      ],
    },
  },
  "E-8": {
    tests: {
      "tests/unit/lib/api/retryable-readers.test.ts": [
        "every read of an answer's retryable is a recorded copy, so nothing resends on it",
      ],
    },
  },
  "E-9": {
    tests: {
      "packages/provider-sdk/tests/errors/provider-error.test.ts": [
        "providerError carries one provider kind as a frozen record under the registered symbol, and refuses anything else by member name",
      ],
      "tests/unit/lib/db/error-record.test.ts": [
        "a package's thrown record is read for its kind, outcome and codes, and anything else is internal",
      ],
    },
  },
  "S-1": {
    tests: {
      "packages/provider-sdk/tests/sql/grammar.test.ts": [
        "DEFAULT_SQL_GRAMMAR is the compatibility reading",
        "DEFAULT_SQL_GRAMMAR is frozen to its leaves, so no importer changes it for another",
      ],
      "tests/unit/sql/grammar.test.ts": [
        "the module that resolves a grammar by engine id exports only its two readers",
      ],
      "tests/unit/db/sql-grammar/shared.test.ts": ["the shared blocks are NO_EXTRA_WORDS and REDACTED_VALUE"],
    },
  },
  "S-3": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a SQL text segment with every grammar fact stated, a command redaction and update target words is admitted",
        "an engine declaration may state sqlText, sqlWriting and migrationDdl as null",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine whose sqlText is null has no statement grammar, and a register row reviewing a grammar grants it the restrictive value of every SQL text claim",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "a package engine with no SQL text facts whose register row states a grammar digest is asked about every statement, and its query events keep no statement text",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "sqlText.readsSqlText is the engine's SQL_GRAMMAR row's",
        "sqlText.grammar is the row's grammar, each fact the row leaves out at its reading when left out and each trailing limit clause by its source and flags",
        "every member of a grammar row has its member in the declaration",
      ],
    },
    schema: ["/$defs/sqlText", "/$defs/grammarFacts"],
  },
  "S-4": {
    tests: {
      "packages/provider-sdk/tests/manifest/schema.test.ts": [
        "the manifest schema names no engine id: every editor name is a form, and no enum value is an engine id",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "sqlText.grammar is the row's grammar, each fact the row leaves out at its reading when left out and each trailing limit clause by its source and flags",
        "a grammar read from the declaration reads every statement of the census corpus as the row's grammar does",
      ],
      "tests/components/QuerySafetyDialog.test.tsx": ["absent: a RESET and a listed key ask nothing"],
      "tests/unit/sql/spans.test.ts": [
        "absent, with backslashAlwaysEscapes true: the backslash escapes the quote and the run does not close",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an explain format, a query dialect, a query language, a Monaco language or a formatter language of its form is admitted whatever it names",
        "an explain format, a query dialect, a query language, a Monaco language or a formatter language not of its form is refused as pattern-mismatch at its own pointer",
      ],
      "tests/unit/lib/provider-host/admission.test.ts": [
        "admission refuses a declared Monaco language, formatter language, explain format or query language Studio does not hold, by name at its pointer",
        "admission admits every such name a legacy declaration states",
      ],
      "tests/unit/editor/editor-language-registry.test.ts": [
        "the SQL formatter refuses, by name, a formatter language sql-formatter does not format",
      ],
    },
    schema: ["/$defs/grammarFacts/properties/confirmConfigKeys", "/$defs/formatterLanguage"],
  },
  "S-5": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a trailing limit clause longer than 512 characters is refused as out-of-range",
        "a trailing limit clause whose flags are not i or iu is refused as value-not-allowed",
        "a trailing limit clause that does not compile is refused as pattern-invalid",
        "an engine declaration's trailing limit clauses are held to the rules the schema cannot state, at pointers into it",
        "a clause pattern holding an inline modifier group or a named group is refused as pattern-not-portable, though it compiles here",
      ],
      "tests/unit/sql/spark-grammar.test.ts": [
        "a trailing OFFSET follows the row bound, and LIMIT before OFFSET reads as bounded",
      ],
    },
    schema: ["/$defs/clausePattern"],
  },
  "S-7": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a redaction of no listed kind, a name quote outside the vocabulary and a reader that is not a function name are each one refusal at the redaction",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "sqlText.redaction is the row's redaction, a command reader named by its slot",
        "every function a grammar row or a statement redaction holds is, through the census's own resolver, the very slot its declaration names",
      ],
      "tests/unit/lib/query-events/redact.test.ts": [
        "the vectors hold every literal form for postgres, mysql, mssql and oracle, and MongoDB and Redis commands",
      ],
      "tests/unit/lib/query-events/build.test.ts": [
        "an event of a package engine keeps no statement and no error text in any capture mode, and reads its statement as OTHER",
        "a query event keeps the statement under the record's granted redaction, for a legacy engine and for a package engine its row grants sql",
        "a package engine whose row reviews its grammar and grants none keeps ? when redacted and the masked text in full, as a legacy none engine does",
        "what an event keeps of its text is read from its engine's record's grants, a legacy engine's id included",
      ],
      "tests/unit/db/sql-grammar/statement-redaction.test.ts": [
        "every legacy record's statement redaction is its granted redaction, a command reader bound through the grammar function table",
        "a command redaction granted to an engine no legacy provider serves is refused as a host defect",
      ],
      "packages/grant-register/tests/reader.test.ts": [
        "a package row granting a command redaction is refused by name, and a legacy row's is admitted",
      ],
      "tests/unit/db/claim-grants.test.ts": [
        "a package row may grant redaction sql or none, and a command reader requested by a package is read as none",
      ],
    },
    schema: ["/$defs/statementRedaction", "/$defs/nameQuote"],
  },
  "S-8": {
    tests: {
      "tests/unit/sql/confirmation-claim-review-gate.test.ts": [
        "mongodb and redis text is not read as SQL",
        "snowflake's session forms stay exempt",
        "a grammar Studio did not review asks about every statement",
        "a form the engine's register row grants is exempt, and a form only its row lists asks",
      ],
      "tests/isolated/sql-text-claim-grants.test.ts": [
        "each SQL text gate answers Studio's grant of its claim from the register, not the record or the declaration",
      ],
      "tests/unit/db/destructive-commands.test.ts": ["an engine with no granted language is read by Studio's default"],
      "tests/unit/sql/dangerous-query.test.ts": [
        "the browser's gate reads a package engine's statements under its served grammar, and asks about every statement where none is served",
      ],
      "tests/unit/db/grant-register-legacy-rows.test.ts": [
        "each legacy row's confirmation claims are the ones its engine's shipped rows make: text-not-SQL exactly where its declaration states readsSqlText false, its declaration's exempt forms, and decides-alone exactly where its statement vocabulary row decides alone, each with a one-sentence review note",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "each declaration's SQL text claims are its legacy row's: readsSqlText, the exempt forms, the redaction and the grammar's SHA-256",
      ],
      "tests/unit/db/engine-declaration-readers.test.ts": [
        "the confirmation gate's claims are authored only in the SQL text, read only by its projection, its module, the SQL grammar, the two composers of the server's engine records and the grant reader, and counted by the gate only as its engine's grant, which only the legacy records read by id",
      ],
      "tests/unit/lib/api/run-confirmation.test.ts": [
        "a package engine no register row reviews asks about every statement, a read included, and a production connection asks its name",
        "a package run is classified under the declared grammar its register row reviewed: a read runs, a write asks, a production connection asks its name",
        "a package's loosening claims are counted only as its register row grants them for the grammar it reviewed: a granted text-not-SQL claim and exempt form spare, ungranted ones still ask",
        "a package's explain claim is read both ways: an analyzed write and a planned write each ask, whatever it declares",
        "gateRun reads the record's confirmation reader: a legacy engine's verdict is confirmationVerdict's and a package engine's reads its declared grammar with the claims its record grants",
        "a package engine with no SQL text whose register row grants its language's claims under the language digest runs a read with no confirmation, and asks with the row's digest one byte off",
      ],
      "tests/unit/editor/statement-analysis.test.ts": [
        "the verdict of a package engine's reading asks about every statement under a grammar no register row reviewed, and reads none of it",
        "the verdict of a package engine's reading counts a granted text-not-SQL claim and a granted exempt form",
        "a statement of an engine with no SQL text is answered by its language row alone where its grants grant that, and asks otherwise",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "a package engine no register row reviews asks about every statement, a read included",
        "the statement is read under the package's declared grammar its register row reviewed, and a write asks for a confirmation",
      ],
    },
  },
  "S-9": {
    tests: {
      "tests/unit/db/engine-declarations.test.ts": [
        "sqlText.updateTarget is the row's, each word set in its order",
        "sqlText.completion names a segment formatter and a quoted qualifier reader exactly where the row has one",
        "every function a grammar row or a statement redaction holds is named by its engine's declaration",
      ],
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a package naming a completion reader is refused as value-not-allowed at that slot",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a package engine that names a completion reader is refused at either slot as value-not-allowed by its pointer",
      ],
    },
    schema: ["/$defs/updateTargetWords", "/$defs/completionReaders"],
  },
  "S-11": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an SQL writing segment with every hook named, a create table key, a bare spelling and every key float64 is admitted",
        "an engine declaration may state sqlText, sqlWriting and migrationDdl as null",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "sqlWriting.inlineEdit is the row's, each type name set in its order and float64 as all where every key is",
        "sqlWriting.export states the row's DDL types, standing-alone names, bare spellings, non-finite literals and insert form",
        "every member of an SQL writing row has its member in the declaration",
      ],
    },
    schema: ["/$defs/sqlWriting", "/$defs/inlineEditFacts", "/$defs/exportFacts"],
  },
  "S-12": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an inline edit type name that is not one lower-case word is refused as pattern-mismatch",
        "a declared type name that is not lower-case words separated by single spaces is refused as pattern-mismatch",
        "float64 type names that are neither a list nor all are one refusal at the member",
        "a type name under two families, or a bare spelling named twice, is refused as type-name-duplicate at the later",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "sqlWriting.inlineEdit is the row's, each type name set in its order and float64 as all where every key is",
        "sqlWriting.export states the row's DDL types, standing-alone names, bare spellings, non-finite literals and insert form",
      ],
      "tests/unit/db/sql-writing/golden.test.ts": ["SQL writing golden output"],
      "tests/unit/db/sql-writing/compose.test.ts": [
        "each row is its declaration's SQL writing composed with Studio's SQL writing function table",
      ],
    },
    schema: ["/$defs/keyTypeName", "/$defs/declaredTypeName", "/$defs/float64TypeNames"],
  },
  "S-13": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a DDL type, a bare spelling or a non-finite literal that would not stay on its line is refused as pattern-mismatch",
        "a DDL type or a bare spelling that is more than one type at the top level is refused as pattern-mismatch",
        "a create table key note that is not whole comment lines is refused as pattern-mismatch",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "sqlWriting.export.createTableKey carries the row's note where the row has a key",
      ],
    },
    schema: ["/$defs/sqlTypeSpelling", "/$defs/nonFiniteLiteral", "/$defs/commentLines"],
  },
  "S-14": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a type pattern longer than 512 characters is refused as out-of-range, and one not written with ^ and $ as pattern-mismatch",
        "a type pattern whose flags are not none, i, u or iu is refused as value-not-allowed",
        "a type pattern that does not compile is refused as pattern-invalid",
        "a wrapper pattern that does not capture exactly one group is refused as wrapper-group-count",
        "a wrapper pattern that backtracks without end on the empty string is still counted at once",
        "an engine declaration's SQL writing facts are held to the rules the schema cannot state, at pointers into it",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "sqlWriting.export.typeVocabulary is the row's, its bare type families grouped by kind and each pattern by its source and flags",
      ],
      "tests/unit/db/sql-writing/golden.test.ts": ["SQL writing golden output"],
      "tests/unit/db/sql-writing/compose.test.ts": [
        "each row is its declaration's SQL writing composed with Studio's SQL writing function table",
      ],
    },
    schema: ["/$defs/typeVocabulary", "/$defs/typePattern", "/$defs/typeFamilies"],
  },
  "S-15": {
    tests: {
      "tests/unit/lib/export/numeric-wrapper-bounds.test.ts": [
        "a wrapper whose capture is not shorter than the type ends the unwrapping, so the export reads the type as it is",
        "a wrapper whose group is absent ends the unwrapping",
      ],
    },
  },
  "S-16": {
    tests: {
      "packages/provider-sdk/tests/sql/sql-writing.test.ts": [
        "SHARED_SQL_WRITING_FUNCTIONS lists every function slot of sqlWriting, each name once in the functionName form and none a slot's own name",
      ],
      "tests/unit/db/sql-writing/compose.test.ts": [
        "a shared function is bound by its vocabulary name, never by an engine",
        "every committed declaration names a shared block or one of the engine-own functions",
      ],
      "tests/unit/db/sql-writing/from-entry.test.ts": [
        "a package engine's SQL writing in shared names is composed from its entry as the server composes it",
        "an entry naming a function Studio does not hold is refused by name",
      ],
      "tests/unit/lib/provider-host/sql-writing-names.test.ts": [
        "an SQL writing name outside Studio's shared functions is answered by its slot's pointer, in member order, and a shared name or null by none",
      ],
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a package naming an SQL writing function outside Studio's shared functions is refused as value-not-allowed at that slot",
      ],
      "tests/unit/lib/provider-host/boot.test.ts": [
        "a package naming an SQL writing function outside Studio's shared functions is logged with PROVIDER_SCHEMA_INVALID and serves no engine",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package naming shared blocks gets their composed SQL writing",
        "a package naming a SQL writing function outside the shared vocabulary is refused by its slot",
      ],
    },
    schema: ["/$defs/sqlWriting"],
  },
  "S-17": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a migration DDL segment that refuses table DDL, one that writes it with a transaction wrapper, and one whose CREATE TABLE is refused are admitted",
        "a migration DDL member of the other form, a missing one or an unknown one is one no-variant refusal at the segment",
        "a create table of no listed kind, or with a member of the other kind, is one no-variant refusal at the segment",
        "an engine declaration's migration DDL is refused at its own pointer under validateEngine",
        "an engine declaration may state sqlText, sqlWriting and migrationDdl as null",
        "a migration slot that is a declined change is admitted at every slot but columnDef",
        "a written migration DDL beside no SQL writing is refused at the segment",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "migrationDdl states the row's table DDL, its refusal line, its transaction wrapper and its reasons in order",
        "migrationDdl.createTable states the row's create table form",
        "every member of a migration DDL row has its member in the declaration",
      ],
      "tests/unit/db/migration-ddl/compose.test.ts": [
        "each row is its declaration's migration DDL composed with Studio's migration DDL function table",
        "a refused declaration composes to its refusal line, no wrapper and its reasons, naming no function",
      ],
      "tests/unit/db/migration-ddl/golden.test.ts": ["migration DDL golden files"],
    },
    schema: [
      "/$defs/migrationDdl",
      "/$defs/migrationDdlRefused",
      "/$defs/migrationDdlWritten",
      "/$defs/createTable",
      "/$defs/migrationSlot",
    ],
  },
  "S-18": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a migration DDL refusal that is not one comment line is one no-variant refusal at the segment",
        "a migration DDL reason that is not one line, or is listed twice, is one no-variant refusal at the segment",
        "a transaction wrapper statement that is not words ending in one semicolon is one no-variant refusal at the segment",
        "a declined change that is not one comment line with braces only in fills is one no-variant refusal at the segment",
      ],
      "tests/unit/db/migration-ddl/golden.test.ts": ["migration DDL golden files"],
    },
    schema: [
      "/$defs/migrationRefusal",
      "/$defs/wrapperStatement",
      "/$defs/transactionWrapper",
      "/$defs/ddlReason",
      "/$defs/migrationDeclineLine",
    ],
  },
  "S-19": {
    tests: {
      "packages/provider-sdk/tests/sql/migration-ddl.test.ts": [
        "SHARED_MIGRATION_DDL_FUNCTIONS lists every function slot of migrationDdl, each name once in the functionName form and none a slot's own name",
        "MIGRATION_DECLINE_FILLS lists every slot of migrationDdl but columnDef, and each fill once in the slot form",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a migration slot names a shared form or states a decline, and any other name is refused at its slot",
        "a declared engine may name its own migration function, which only a package's manifest is refused",
        "a declined change naming a fill its slot does not take is refused at the slot",
      ],
      "tests/unit/db/migration-ddl/compose.test.ts": [
        "a shared function is bound by its vocabulary name, never by an engine",
        "a declined change writes its line in the statement's place, after the statement at a CREATE TABLE key and as the one line of a column change",
        "a fill is replaced once with its line breaks made spaces, whatever the name holds",
        "a name that is neither shared at its slot nor the engine's own is refused by name",
      ],
      "tests/unit/db/migration-ddl/from-entry.test.ts": [
        "a package engine's migration DDL in shared names and declined changes is composed from its entry",
      ],
      "tests/unit/schema-diff/migration-generator.test.ts": [
        "a package engine naming every standard function writes the standard migration under its own id",
        "a package engine's declared key inside CREATE TABLE and declined changes are written where its statements would stand",
      ],
      "tests/components/SchemaDiff.test.tsx": ["a package engine's migration is generated from its served entry"],
    },
    schema: ["/$defs/migrationDecline"],
  },
  "S-20": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an SQL generator segment naming every form, one naming only its quoting, and a null one are admitted",
        "an SQL generator form named in another form is refused at the form",
        "an engine declaration's SQL generators are refused at their own pointer under validateEngine",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "sqlGenerators is null exactly where the engine has no SQL forms of its own, and states the row's count expression, COUNT(*) where it has none",
        "every name an SQL generator declaration states is its member's slot, and Studio's SQL generator function table binds it there to the function the engine's row runs",
        "every function an SQL generator row holds is named at its slot by its engine's declaration, and no slot the row leaves empty is named",
        "every member of an SQL generator row has its member in the declaration",
      ],
      "tests/unit/lib/query-generators-compose.test.ts": [
        "each SQL engine's generator row is its declaration's forms composed with Studio's SQL generator function table",
        "an engine whose declaration states no generator forms has no row",
      ],
      "tests/isolated/query-generator-parity.test.ts": [
        "every declaration answers exactly what the committed digests record",
      ],
    },
    schema: ["/$defs/sqlGenerators"],
  },
  "S-21": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a count expression that is not one aggregate call over every row is refused as pattern-mismatch, and one longer than 64 characters as out-of-range",
      ],
      "tests/isolated/query-generator-parity.test.ts": [
        "every declaration answers exactly what the committed digests record",
      ],
    },
    schema: ["/$defs/countExpression"],
  },
  "S-23": {
    tests: {
      "packages/provider-sdk/tests/manifest/schema.test.ts": [
        "the manifest schema names no engine id: every editor name is a form, and no enum value is an engine id",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an editor language with Studio's query language, Monaco language and accent is admitted, and a console language too",
        "an explain format, a query dialect, a query language, a Monaco language or a formatter language of its form is admitted whatever it names",
        "an explain format, a query dialect, a query language, a Monaco language or a formatter language not of its form is refused as pattern-mismatch at its own pointer",
        "an accent that is not one border hue class of Studio's palette, or is a status hue, is refused as pattern-mismatch",
        "an editor language that states a tab type or a console dialect id is refused as unknown-key",
        "an engine declaration's editor language is refused at its own pointer under validateEngine",
      ],
      "tests/unit/db/engine-declarations.test.ts": [
        "editor.language.queryLanguage is the query language the engine's unconnected provider declares",
        "a dialect-less engine's tabs take its query language's tab type, and a dialect engine's its dialect's name",
        "editor.language.monacoId is the Monaco language Studio's editor renders the engine's tabs in",
        "editor.language.accent and console are the EDITOR_LANGUAGES row's, a console registered under its own Monaco id",
        "EDITOR_LANGUAGES and DIALECT_EDITORS are the editor language facts the declarations state, one per language and one per tab type",
        "every member of an editor language row and of a tab type's editor row has its member in the declaration, or stays browser code",
        "the declaration generator refuses, by engine and pointer, a declaration stating an explain format, query dialect, query language, Monaco language or formatter language Studio does not hold",
      ],
      "tests/unit/lib/provider-host/admission.test.ts": [
        "admission refuses a declared Monaco language, formatter language, explain format or query language Studio does not hold, by name at its pointer",
        "admission admits every such name a legacy declaration states",
      ],
      "tests/unit/lib/db/studio-held-names.test.ts": [
        "Studio's held names are its editor languages, the formatter languages its declarations state, its explain strategies and its query languages' tab types",
        "every name a committed declaration states is one Studio holds",
      ],
      "tests/unit/editor/editor-language-registry.test.ts": [
        "each language takes an accent of its own, and none is a status hue",
      ],
      "tests/unit/editor/tab-language-inputs.test.ts": [
        "a package engine's tab type, Monaco id and accent come from its catalog entry",
      ],
    },
    schema: ["/$defs/editorLanguageFacts", "/$defs/queryLanguage", "/$defs/monacoLanguageId", "/$defs/editorAccent"],
  },
  "S-25": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine's paging is optional and one of the forms the host writes",
        "an unpaged ending is held to the rules the schema cannot state, at its pointer",
        "an unpaged ending whose closing $ is escaped is refused as pattern-end-escaped, and one closing on an escaped backslash is admitted",
        "a clause pattern holding an inline modifier group or a named group is refused as pattern-not-portable, though it compiles here",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine's host paging is its declared clause and endings under the grammar its register row reviewed, and null under any other",
        "a host-paged engine whose execute serves the editor offers the unbounded page",
      ],
      "tests/unit/db/host-paging.test.ts": [
        "the host's page writer bounds a SELECT under the engine's grammar and leaves every other statement as written",
        "a statement whose end matches an unpaged ending is left as written, its words inside a literal or before a comment read as the engine's grammar reads them",
        "an engine's host paging holds only where a register row reviewed its grammar and Studio reads its text as SQL",
      ],
    },
    schema: ["/$defs/sqlText/properties/paging", "/$defs/hostPaging", "/$defs/statementEndPattern"],
  },
  "S-26": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine's forms are optional: a Create Table form or null, and its inline row edit and test data each offered or not",
        "a Create Table form's types and key clause are bounded spellings, and its key type is one of its types",
      ],
      "tests/unit/db/record-capabilities.test.ts": [
        "a package engine's Create Table form, inline row edit and test data are its declared forms, and none where it states none",
        "a record that declares each capability answers it, and one that declares none answers what its absence reads as",
      ],
      "tests/components/CreateTableModal.test.tsx": [
        "a package engine's Create Table form writes the grammar its declaration states, under its declared SQL writing",
      ],
      "tests/components/DataImportModal.test.tsx": [
        "a package engine that declares a Create Table form is offered an import into a new table",
      ],
      "tests/hooks/use-inline-editing.test.ts": [
        "a package engine that declares its inline row edit is offered it, and its edit is written under its declared SQL writing with every key float64",
      ],
      "tests/unit/db/test-data-generation-capability.test.ts": [
        "a package engine is offered Generate Test Data exactly where its declaration offers it and a kind of its model accepts row writes, and never where it states no SQL writing",
      ],
    },
    schema: ["/$defs/writingForms", "/$defs/createTableForm", "/$defs/autoIncrementClause"],
  },
  "S-27": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine's read query forms are optional and hold its statements as one bounded line",
        "read query forms stated without paging are refused as read-query-forms-without-paging, at their pointer",
      ],
      "tests/unit/sql/read-query-forms.test.ts": [
        "the paging words of a package engine are the words of the clause it declares, for every clause the schema admits",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine's read query forms are its declared statements with its clause's paging words where Studio writes its pages, and null otherwise, logged once",
      ],
      "tests/unit/mcp/read-query-limits.test.ts": [
        "a package engine's refusals and paging words are its declared row's, and an engine that declares none is not served the tool",
      ],
    },
    schema: ["/$defs/sqlText/properties/readQueryForms", "/$defs/readQueryForms"],
  },
  "C-1": {
    tests: {
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "a provider whose implementation matches its declared calls is defined, and its record is frozen",
        "the manifest in the record is a deep-frozen copy, and the package's own object is left as it was",
        "a value that is not a provider module record is refused as module-not-a-record",
        "a manifest or record built against another contract is refused as contract-not-served",
        "no refusal and no message carries a value of the manifest or the implementation",
        "an accessor the check would read is refused as property-not-data, and its getter is never called",
        "an honours list longer than the request fields is refused as manifest-unreadable at the list, and no item is read",
        "an engine list longer than the schema's maxItems is refused as manifest-unreadable at the list, and no engine is read",
        "a maintenance or agent readings list longer than the schema's maxItems is refused as manifest-unreadable at the list, and no item is read",
        "a maintenance specs list longer than the schema's maxItems is refused as manifest-unreadable at the list, and no item is read",
      ],
      "packages/provider-sdk/tests/calls/honours-bounds.test.ts": [
        "a manifest honours list of the longest length is refused at the list, in a bounded child",
      ],
      "packages/provider-sdk/tests/calls/list-bounds.test.ts": [
        "an engine list of the longest length is refused at the list, in a bounded child",
        "a maintenance list of the longest length is refused at the list, in a bounded child",
        "a maintenance specs list of the longest length is refused at the list, in a bounded child",
        "an agent readings list of the longest length is refused at the list, in a bounded child",
      ],
      "packages/provider-sdk/tests/manifest/schema.test.ts": [
        "the engine list is bounded at 64, and each facet list by the size of its vocabulary",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a list longer than its maxItems is refused as too-many",
      ],
    },
    schema: [
      "/properties/engines/maxItems",
      "/$defs/facets/properties/maintenance/maxItems",
      "/$defs/facets/properties/maintenanceSpecs/maxItems",
      "/$defs/facets/properties/agentReadings/maxItems",
    ],
  },
  "C-3": {
    tests: {
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "a mandatory call that is missing or no function is refused as call-missing",
        "a calls segment of the implementation that is not a record is refused as impl-segment-not-a-record, and nothing under it is read",
        "an implementation key the contract does not define is refused as impl-key-unknown",
      ],
    },
  },
  "C-4": {
    tests: {
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "an offered facet the implementation lacks is refused as facet-unimplemented",
        "an implemented facet the manifest does not offer is refused as facet-undeclared",
        "the transaction facet is declared and implemented both ways, like every console facet",
        "the objects tree facet is declared and implemented both ways, like every console facet",
        "the maintenance facets are declared and implemented both ways, like every console facet",
        "an engine's maintenance is admitted where the package offers maintenance.run, and refused by name as engine-facet-call-not-offered where it does not",
        "a maintenance spec that previews is admitted where the package offers maintenance.preview, and refused by name where it does not",
        "the monitoring facets are declared and implemented both ways, like every console facet",
        "an engine's offered monitoring panel is admitted where the package offers monitoring.panel, and refused by name as engine-facet-call-not-offered where it does not",
        "an agent reading is admitted where the call that serves it is offered: a panel reading where the package offers monitoring.panel, and health on every package",
        "a panel reading is refused by name as engine-facet-call-not-offered, naming monitoring.panel, where the package does not offer it",
        "no definition check answers engine-facet-without-call, which left the vocabulary with the agent readings' calls",
      ],
      "packages/provider-sdk/tests/calls/vocabulary.test.ts": [
        "the console facets and execute's request fields are the schema's",
        "the objects facets are the schema's",
        "the maintenance facets are the schema's",
        "the monitoring facets are the schema's",
        "each agent reading names the monitoring panel that serves it, or none for health",
      ],
    },
    schema: ["/$defs/consoleCalls", "/$defs/objectsCalls", "/$defs/maintenanceCalls", "/$defs/monitoringCalls"],
  },
  "C-5": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a request field execute does not know, or one listed twice, is refused",
        "a manifest without its calls is refused as missing-key",
      ],
    },
    schema: ["/$defs/executeCall/properties/honours", "/$defs/executeRequestField"],
  },
  "C-6": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a proxy variable declared in runtime.env is refused as env-proxy-variable",
        "a lower-case proxy variable is refused by the name pattern",
      ],
      "tests/unit/provider-source-coupling-lint.test.ts": [
        "process.env is refused in provider source, in each form a provider reads it today",
      ],
      "packages/provider-sdk/tests/net/request-runtimes.test.ts": [
        "no proxy variable carries a request, in either case, on Bun, on Node and on Node with NODE_USE_ENV_PROXY=1",
      ],
      "packages/provider-sdk/tests/net/request.test.ts": ["the entry's source calls no fetch and imports no node:zlib"],
    },
  },
  "C-9": {
    tests: {
      "packages/provider-sdk/tests/calls/request.test.ts": [
        "a request field the session does not honour is refused before the call",
        "a session that honours every field and offers endScope takes each",
        "a request on a refined session is held to the narrowed calls",
        "a statement sent inside a transaction to a session without console.transaction is refused before the call",
        "a statement sent inside a transaction never carries a scope",
        "a session that offers console.transaction takes a statement inside its transaction with its params and offset",
        "a CallRefusalError carries every refusal and words each",
      ],
    },
  },
  "C-10": {
    tests: {
      "packages/provider-sdk/tests/calls/refinement.test.ts": [
        "a refinement that narrows the declared calls is admitted, and the session's calls are the narrowed ones",
        "a refinement that widens a declared value is refused as refinement-widens",
        "a refinement may withdraw console.transaction, and never offer it where the manifest does not",
        "a refinement may withdraw objects.tree, and never offer it where the manifest does not",
        "a refinement may withdraw maintenance.run and maintenance.preview, and never offer one the manifest does not",
        "a refinement may withdraw monitoring.panel and monitoring.poolStats, and never offer one the manifest does not",
        "an honours list longer than the declared one is refused as refinement-widens at the list, and no item is read",
        "a key a refinement cannot have is refused as refinement-key-unknown",
        "a calls segment the contract does not define is refused by name, and never read as the objects segment",
        "a refinement value of the wrong type, an accessor or a repeated field is refused as refinement-unreadable",
        "no refinement refusal carries a value of the refinement",
      ],
      "packages/provider-sdk/tests/calls/honours-bounds.test.ts": [
        "a refinement honours list of the longest length is refused at the list, in a bounded child",
      ],
    },
  },
  "C-11": {
    tests: {
      "packages/provider-sdk/tests/calls/freeze.test.ts": [
        "a context is frozen at every depth, and a write to any of it throws",
        "the signal and the environment reader are left as the host passed them, and the signal still aborts",
        "a request is frozen at every depth, except its typed arrays and dates",
        "a value that holds itself is frozen once",
        "an object outside the value codec's domain is refused by its pointer",
        "an accessor property is refused by its pointer, its getter never runs, and nothing is frozen",
        "a symbol-keyed property is refused by the pointer of the object that holds it, and nothing is frozen",
        "an invalid Date is refused by its pointer, as the value codec refuses it, and nothing is frozen",
        "the socket egress service is left as the host passed it, neither walked nor frozen",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "the egress service crosses serve by reference, as env does",
      ],
      "tests/security/package-egress-dial.test.ts": [
        "a refusal of the egress service reaches the client as core's configuration error, not-sent, in core's sentence, whatever the package's grant",
        "a refusal of the egress service the package changed in place reaches the client and the log in core's words, never in the package's",
      ],
    },
  },
  "C-12": {
    tests: {
      "tests/unit/lib/provider-host/core/console.test.ts": [
        "every call gets a fresh context and request, frozen at every depth",
        "a cancel of a run the provider does not know answers not cancelled",
      ],
    },
  },
  "C-13": {
    tests: {
      "packages/provider-sdk/tests/calls/results.test.ts": [
        "the batch and page budgets are one MiB and 32 MiB",
        "a row's size is the UTF-8 length of its encoded JSON text",
        "a pull's measure answers encodedRowBytes' count for every row within the page's limit",
        "a pull's measure answers one byte more than the page's limit for a larger row, and reads none of its cells past that limit",
        "a batch of more than one row that holds a row larger than the page is refused over bytes without a size",
      ],
      "packages/provider-sdk/tests/calls/measure-bounds.test.ts": [
        "a deeply nested row is measured within the page's byte limit, reading no more cells than a flat row of that size and one per level of its nesting, in a bounded child",
        "a row larger than the page is refused at the host's page limit without being read whole, in a bounded child",
        "a batch of more than one row holding such a row is refused over bytes without a size, in a bounded child",
      ],
      "packages/provider-sdk/tests/values/codec.test.ts": [
        "the encoded length refuses every value outside the codec's domain as encodeValue does, message and path",
        "the encoded length of every generated value is the UTF-8 length of its JSON text",
        "an encoded length past the limit answers one more than the limit, reading no member past it",
        "the encoded length refuses a value past the depth bound and a cyclic object as encodeValue does",
      ],
    },
  },
  "C-14": {
    tests: {
      "packages/provider-sdk/tests/calls/results.test.ts": [
        "a batch held to batch.maxBytes",
        "a row larger than the batch budget comes alone, and is refused only when no page can hold it",
      ],
    },
  },
  "C-15": {
    tests: {
      "packages/provider-sdk/tests/calls/results.test.ts": [
        "a page cut by size at page.maxBytes",
        "a page ends at its row limit or when the source is done",
        "a batch a source should not have answered is refused by name, and the source is closed once",
        "a failure to pull or to close is thrown, and neither is lost",
        "the limits a source is asked for are frozen and within the page",
        "each pull hands the source the pump's own measure, and a row the source sized with it is not measured again",
        "a row the source did not size with its pull's measure is measured by the pump",
        "a pull's measure called after its pull answered is refused by name",
        "a pump limit that is not a positive safe integer is refused before any pull",
      ],
      "packages/provider-sdk/tests/calls/pump-bounds.test.ts": [
        "a source that never progresses is refused after one pull, in a bounded child",
        "a source that never ends is cut at the page's byte budget, in a bounded child",
      ],
      "tests/unit/lib/provider-host/core/console.test.ts": [
        "the first result is pumped within the limits set from the answer, and every other result is closed once",
      ],
    },
  },
  "C-16": {
    tests: {
      "tests/unit/lib/provider-host/core/console.test.ts": [
        "the first result is pumped within the limits set from the answer, and every other result is closed once",
      ],
      "packages/provider-sdk/tests/calls/results.test.ts": [
        "each pull hands the source the pump's own measure, and a row the source sized with it is not measured again",
      ],
      "tests/unit/lib/provider-host/legacy-bridge.test.ts": [
        "the bridge sizes every row it answers with the pull's measure, and answers that same array",
        "a cell outside the value codec is measured in its JSON form and answered unchanged",
        "the page's row limit is the probe limit for a bound Studio wrote, and every returned row otherwise",
      ],
    },
  },
  "C-17": {
    tests: {
      "packages/provider-sdk/tests/calls/request.test.ts": [
        "a key scan request is checked against its declared shape",
        "objects.keyScan left out of the calls is not offered, and a session that offers it is called",
        "a console facet the session does not offer is refused before the call",
        "a console facet the session offers is called",
        "the transaction facet is refused by name to a session that does not offer it",
        "the objects tree facet is refused by name to a session that does not offer it",
        "a session that offers objects.tree is called",
        "the maintenance facets are refused by name to a session that does not offer them",
        "a session that offers maintenance.run and maintenance.preview is called",
        "a maintenance run is held to the operations and placements the session's maintenance offers, kill placed nowhere",
        "a maintenance preview is held to an operation whose spec previews on a row",
        "a maintenance request with empty text where it names something is refused by the field",
        "no maintenance request refusal carries a value of the request",
        "the monitoring facets are refused by name to a session that does not offer them",
        "a session that offers monitoring.panel and monitoring.poolStats is called",
        "a monitoring panel request is held to the panels the session's engine offers",
        "a slow queries or active sessions request's limit is held to a whole number from 1 to its list's ANSWER_LIST_MAX bound",
        "no monitoring request refusal carries a value of the request",
        "a containers parent deeper than the object model's levels is refused as request-level-not-stated at its pointer",
        "a container no path shape of the object model's levels admits is refused at its pointer, under exact and prefixes alike",
        "a kind the object model does not state is refused as request-kind-not-stated at its pointer, an inherited name included, without throwing",
        "a describe's path is not read, and every refusal names a pointer and never a value of the request",
        "the objects source facet is refused by name to a session that does not offer it",
        "a source request naming a kind the object model does not state or states without source, a path of no segment, or a path deeper than the model admits for its kind is refused at its pointer, and an empty segment is a name",
        "no source request refusal carries a value of the request",
        "every call refusal rule is worded in one sentence",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served maintenance call whose request the session's maintenance does not take is refused before any frame",
        "a monitoring call on a session without the facet, or for a panel its engine does not offer, is refused before any frame",
        "a served tree call naming a level or a kind its engine's object model does not state is refused before any frame",
      ],
    },
  },
  "C-18": {
    tests: {
      "packages/provider-sdk/tests/manifest/digest.test.ts": ["the package root does not export the testing surface"],
      "tests/unit/package-imports.test.ts": [
        "Studio's runtime source never imports the SDK's testing entry",
        "a planted runtime file that imports the testing entry fails by file and specifier",
      ],
    },
  },
  "C-19": {
    tests: {
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served module answers every call through one request frame and one answer frame",
        "the provider receives decoded copies, frozen at every depth, with the host's signal and environment reader by reference",
        "the egress service crosses serve by reference, as env does",
        "the host's own context and request are left as the host built them, and the host receives decoded copies of each answer",
        "a value the codec cannot carry, or a frame key the call does not define, fails the call before the provider is called",
        "an error a call or a source throws reaches the host as the same object",
        "a served source's provider receives the limit's numbers decoded and frozen with the host's measure by reference, and the frame carries the numbers only",
        "a served transaction call crosses its request and answer as frames, and a statement inside the transaction carries its session state back",
        "a served tree call crosses each action's request and answer as frames, and the provider receives decoded frozen copies",
        "a served maintenance call crosses its request and answer as frames, and the provider receives decoded frozen copies",
        "a served monitoring call crosses its request and answer as frames, and the provider receives decoded frozen copies",
        "a served health call crosses its context and answer as frames, and the host receives a decoded copy",
        "a value that is not a provider module record is refused with every refusal before anything is served",
        "the served implementation is an implementation of the module's manifest, with the module's facets",
      ],
    },
  },
  "C-20": {
    tests: {
      "packages/provider-sdk/tests/testing/frames.test.ts": [
        "a well-formed frame of every call and part is admitted",
        "a key a frame's shape does not define is refused as frame-key-unknown at its pointer",
        "a required key a frame lacks is refused as frame-key-missing",
        "a value of the wrong type or outside its vocabulary is refused as frame-value-unreadable",
        "a page bound is exactly one of its two forms",
        "a transaction request is one of its actions, and only begin carries requireReportedState",
        "a tree request is one of its actions, each with its own members",
        "a tree answer is exactly one of its five forms, each read as its closed shape",
        "a maintenance run request and answer are each read as their closed shape",
        "a maintenance preview request and answer are each read as their closed shape",
        "a monitoring panel request is the closed shape of the panel it names",
        "a monitoring panel answer is exactly one of its seven forms, each read as its closed shape",
        "a pool statistics answer and a health answer are each read as their closed shape",
        "a timestamp member admits a Date and nothing else",
        "a connection's keys are the contract's field names and each value a connection field value",
        "no frame refusal and no sentence carries a value of the frame",
        "every frame refusal rule is worded in one sentence",
        "a FrameRefusalError carries every refusal and words each",
      ],
    },
  },
  "C-21": {
    tests: {
      "packages/provider-sdk/tests/testing/round-trip.test.ts": [
        "a value the codec carries is admitted, with -0, a Buffer, a null-prototype object and Date and Uint8Array subclasses compared as the codec defines them",
        "a symbol-keyed property is refused as round-trip-changed at the pointer of the object that holds it",
        "a non-enumerable property is refused as round-trip-changed at its pointer",
        "an accessor is refused as round-trip-changed at its pointer, and the comparison never calls its getter",
        "an array's own property that is not an index is refused as round-trip-changed at the array",
        "a received value that differs from the sent one is refused at the pointer where it differs",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served tree call crosses each action's request and answer as frames, and the provider receives decoded frozen copies",
        "a served monitoring call crosses its request and answer as frames, and the provider receives decoded frozen copies",
        "a served health call crosses its context and answer as frames, and the host receives a decoded copy",
      ],
    },
  },
  "C-22": {
    tests: {
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "the session handle and each result source stay in the served instance's tables, and only their ids cross",
        "a closed or foreign session token is refused as session-not-open before any frame",
        "a closed result source is refused as result-not-open before any frame",
        "a close takes the session out of both tables even when the provider's close throws",
      ],
    },
  },
  "C-23": {
    tests: {
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a request field or a console facet the session does not offer is refused before any frame",
        "a transaction call or a statement inside a transaction on a session without console.transaction is refused before any frame",
        "a tree call on a session without objects.tree is refused before any frame",
        "a served tree call naming a level or a kind its engine's object model does not state is refused before any frame",
        "a served source call is refused before any frame where the session does not offer it or the model does not admit the request, crosses its request and answer as frames, and a malformed answer is refused on the host side with the core's refusals",
        "a maintenance call on a session without the facet is refused before any frame",
        "a monitoring call on a session without the facet, or for a panel its engine does not offer, is refused before any frame",
        "a refinement open answers narrows the served session's calls",
        "a served open whose maintenance narrowing names an operation its engine does not list is refused, and the session it opened is closed",
        "a served open is held to the maintenance of the engine its context names, which the module declares",
        "an open answer the host refuses closes its session, and an execute answer the host refuses closes its sources",
        "a close that fails beside a refused answer is thrown with the refusal first",
        "a served execute answer outside the SDK's types is refused on the host side with the core's refusals, and its sources are closed",
        "a served tree answer outside its action's form is refused on the host side with the core's refusals",
        "a served panel, pool statistics, health, maintenance run or preview answer outside the SDK's types is refused on the host side with the core's refusals",
      ],
    },
  },
  "C-24": {
    tests: {
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served result source pulled by pumpPage answers the provider's rows, one frame a batch",
      ],
      "packages/provider-sdk/tests/testing/serve-bounds.test.ts": [
        "a batch whose rows are a sparse list of the longest length is refused at its first hole, in a bounded child",
        "an execute answer whose results are a sparse list of the longest length is refused at its first hole, in a bounded child",
        "a served source that never ends is cut at the page's byte budget, in a bounded child",
      ],
    },
  },
  "C-26": {
    tests: {
      "packages/provider-sdk/tests/calls/deadline.test.ts": [
        "a call signal aborts at its deadline with a TimeoutError",
        "a call signal aborts with the caller's reason when the caller goes first",
        "a deadline already past answers a signal already aborted",
        "a deadline that is not a finite number is a host defect, refused before any signal is built",
        "a deadline further ahead than a timer can wait is refused before any signal is built",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "the provider's context carries the host's deadline and signal, and its signal aborts at the deadline",
      ],
    },
  },
  "C-27": {
    tests: {
      "packages/provider-sdk/tests/calls/deadline.test.ts": [
        "checkCallStart refuses a call whose deadline passed or whose signal aborted, naming each",
        "a CallRefusalError carries the signal's reason as its cause",
      ],
      "packages/provider-sdk/tests/calls/results.test.ts": [
        "the pump pulls no batch once the call's signal aborted or its deadline passed, and closes the source once",
        "a call signal that aborts during a page stops the pump before its next pull",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a call whose signal aborted or whose deadline passed is refused before any frame, and the provider is never called",
      ],
      "tests/unit/lib/provider-host/host-rules.test.ts": ["no statement starts once the call's signal aborted"],
      "tests/api/db/cancel.test.ts": ["a cancel whose caller already left calls nothing and answers 499"],
    },
  },
  "C-28": {
    tests: {
      "packages/provider-sdk/tests/calls/deadline.test.ts": [
        "the host's wait settles as the answer does when the answer comes first, and leaves no listener on the signal",
        "the host's wait ends at the signal, and the abandoned answer's outcome reaches the late handler once",
        "a signal aborted before the wait ends it at once, and the answer still reaches the late handler",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "an answer the host stopped waiting for reaches its late handler whole, and the host closes what it handed over once",
      ],
      "tests/unit/lib/provider-host/core/console.test.ts": [
        "an answer that arrives after the stop has its sources closed and is never pumped",
        "a failure after the stop reaches the late handler once and is never a detached rejection",
      ],
      "tests/unit/lib/api/editor-query.test.ts": [
        "a failure after the caller left is logged by kind and code, never its text",
        "the cancellation answer of a run whose cancel the host sent is its expected end, and is not logged",
        "any other late failure is still logged: another error after the cancel, or a cancellation with no cancel sent",
      ],
      "tests/unit/lib/provider-host/host-rules.test.ts": [
        "an answer the host abandoned keeps its handler",
        "every provider promise the host abandons keeps a rejection handler",
      ],
    },
  },
  "C-30": {
    tests: {
      "packages/provider-sdk/tests/calls/request.test.ts": [
        "a console facet the session does not offer is refused before the call",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a request field or a console facet the session does not offer is refused before any frame",
      ],
      "tests/api/db/cancel.test.ts": ["provider without cancelQuery returns 400"],
      "tests/api/db/rest-package-engine.test.ts": [
        "a package engine whose session does not offer console.cancel answers the cancel route's one refusal, cancelled false, calling nothing",
      ],
      "tests/unit/lib/provider-host/host-rules.test.ts": [
        "an engine that cannot cancel is reported still running, and nothing is called",
      ],
    },
  },
  "C-31": {
    tests: {
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "an error a call or a source throws reaches the host as the same object",
        "a call that throws fails only that call, and its session and the served instance keep serving",
      ],
      "tests/unit/lib/provider-host/host-rules.test.ts": [
        "a socket lost mid-statement answers CONNECTION_ERROR with outcome unknown",
      ],
    },
  },
  "C-32": {
    tests: {
      "packages/provider-sdk/tests/sdk-purity.test.ts": [
        "SDK source declares no top-level let or var",
        "SDK source creates no top-level Map, Set, WeakMap or WeakSet",
        "SDK source never reads process",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "two sessions of one served module reach only their own handles, and one session's error or close leaves the other serving",
        "two served instances of one module share no session",
      ],
    },
  },
  "C-35": {
    tests: {
      "tests/unit/lib/uncaught-exception.test.ts": [
        "the listener logs the line once, with no stack even under NODE_ENV=development, then exits with 70",
        "attaches one uncaughtException listener and nothing else",
        "logs an unhandled rejection that Node.js raised as an uncaught exception by that origin, then exits with 70",
      ],
      "tests/unit/uncaught-exception-documentation.test.ts": [
        "it says an unhandled promise rejection does not stop the server, unless Node.js raises it as an exception",
      ],
    },
  },
  "C-36": {
    tests: {
      "tests/unit/lib/shutdown-handler.test.ts": [
        "a cache close that never settles is cut after 15 s and the exit code is 143",
        "where Next.js owns the exit it runs the hooks, closes no provider cache and never exits",
      ],
    },
  },
  "C-38": {
    tests: {
      "tests/api/db/query-package-engine.test.ts": [
        "a package engine's declared language data, reviewed by its row with decidesAlone granted, runs a SQL write, answers 413 past its stated byte bound, and one changed byte reads the statement as SQL",
      ],
      "tests/unit/db/confirmation-gate-imports.test.ts": [
        "the confirmation gate imports no module of a statement language some engine declares as data",
        "the check names a gate module of a crafted declared language",
        "a statement language a provider package's manifest states is read as a declared language",
      ],
      "tests/unit/db/statement-language-row.test.ts": [
        "an engine's statement language row is its declared data where it declares some, Studio's code row for a legacy engine otherwise, and none for SQL",
        "a data row's decidesAlone counts only where the engine's grants grant it",
      ],
      "tests/unit/editor/statement-analysis.test.ts": [
        "answers run for a read",
        "answers confirm for a write",
        "refuses a connection-name ask on a nameless connection",
      ],
      "tests/unit/lib/api/run-confirmation.test.ts": [
        "a reader that throws asks, marked classificationFailed, and logs no text",
        "the gate reads the record's statement language row and never the connection's type, for a legacy and a package engine alike",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "an engine record offers no statementVocabulary and no consoleTextBound; its console bound is its statement language row's",
      ],
    },
  },
  "C-39": {
    tests: {
      "tests/integration/mcp/run-read-query.test.ts": [
        "without queryReadOnly is refused, and query() is never the fallback",
      ],
      "tests/isolated/factory.test.ts": [
        "refuses %s on an engine on the review record whose provider implements no read-only statement path, before connecting it, and query() is never the fallback",
      ],
      "tests/api/agent/handover.test.ts": [
        "refuses to replay on an engine the review record does not list, naming it, and never calls queryReadOnly",
      ],
      "tests/api/agent/handover-package-engine.test.ts": [
        "an auto-executed answer of a package engine is replayed on its read-only statement session, and a request never names the statement",
      ],
      "tests/unit/lib/provider-host/host-rules.test.ts": [
        "the host never falls back from the protected read path to the plain one: a read-only statement session without queryReadOnly is refused at its open, a plain statement on one is refused before the call, and query() is never called",
      ],
    },
  },
  "C-40": {
    tests: {
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "a mandatory call that is missing or no function is refused as call-missing",
        "an implementation key the contract does not define is refused as impl-key-unknown",
      ],
    },
    schema: ["/$defs/consoleCalls/required"],
  },
  "C-42": {
    tests: {
      "tests/unit/package-imports.test.ts": [
        "no workspace package imports or declares another provider package",
        "a planted package that imports or declares another provider package fails by file and name, the kit admitted in its tests only",
        "a provider package's build modules import no other provider package, and not the kit",
      ],
    },
  },
  "C-43": {
    tests: {
      "tests/unit/lib/provider-host/providers-lock.test.ts": [
        "the entries' order changes no result",
        "a lock with no entries names no package",
      ],
      "tests/unit/lib/provider-host/providers-dir.test.ts": [
        "an unset, empty or blank LIBREDB_PROVIDERS_DIR is no providers directory",
        "the bundled providers directory is read from LIBREDB_BUNDLED_PROVIDERS_DIR alone, once per process",
      ],
      "tests/unit/lib/provider-host/boot.test.ts": ["an unset directory admits nothing and boots"],
      "tests/unit/lib/provider-loader/registry.test.ts": [
        "a record enters the registry only through registerAdmitted, listed frozen in the order registered",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a fence alias or an engine id two claimants state refuses every admitted claimant, whatever their order",
      ],
    },
  },
  "C-44": {
    tests: {
      "tests/unit/lib/provider-host/core/open-once.test.ts": [
        "concurrent callers of one key share one open",
        "a failed open reaches every caller and frees its key",
        "a caller whose signal aborts stops waiting, and the others still get the open",
        "a caller whose signal already aborted starts nothing and joins nothing",
        "an open no caller waits for any more is admitted exactly once by its own start",
        "an open that fails with no caller left reaches the unclaimed hook once, never as a detached rejection",
        "a discard aborts the matching flights' signals and answers them",
      ],
      "tests/unit/lib/provider-host/core/open-once-bounds.test.ts": [
        "a caller's signal frees it from an open that never settles",
      ],
      "tests/isolated/factory.test.ts": [
        "two concurrent first calls for one connection build, connect and cache one provider",
        "a connect two concurrent callers share fails once for both, releases the tunnel once and caches nothing",
        "twelve concurrent first acquisitions of one connection and profile construct one provider",
        "two concurrent first tree reads of one connection open one metadata session, and a removal overtakes one in flight",
        "a removal of the connection closes an open it overtook and caches nothing",
        "a cache clear closes an open in flight and names one still opening at the cut",
        "an open that settles while the caches close is closed once, admits nothing and answers not-sent, in either cache",
        "a caller whose wait ends stops waiting with its reason, and the others still get the open",
        "an open every caller stopped waiting for is admitted once and served from the cache",
        "an open that fails after every caller stopped waiting is logged by its connection, kind and code, never its text",
        "a caller whose wait already ended builds and connects nothing",
      ],
      "tests/integration/db/factory-open-once.test.ts": [
        "two concurrent first writes for one DuckDB connection both reach the file",
      ],
      "tests/unit/lib/api/editor-open-bounds.test.ts": [
        "an open that never settles is cut at the call's open allowance, not-sent",
      ],
      "tests/api/db/query.test.ts": ["the provider opens under the request's own open wait"],
      "tests/api/db/cancel.test.ts": [
        "a cancel that leaves while its connection opens answers 499 not-sent and cancels nothing",
      ],
      "tests/api/db/query-open-wait.test.ts": [
        "a request that leaves while its connection opens is answered at once, and the open's later failure is logged by connection, kind and code",
      ],
      "vscode-extension/test/unit/backend-handlers.test.ts": [
        "query/run opens its provider under the run's own open wait, and a token cancelled while it opens answers QUERY_CANCELLED not-sent",
        "query/cancel takes its request's cancellation as its caller signal, while the provider opens and while the engine answers",
        "query/cancel with a token already cancelled sends no cancel",
      ],
      "tests/isolated/editor-cache-package-engines.test.ts": [
        "two concurrent first opens open one session",
        "a caller whose wait ends stops waiting, and an open no caller waits for is admitted once",
        "a removal or a cache clear closes an open it overtook, once, and caches nothing",
      ],
    },
  },
  "C-45": {
    tests: {
      "tests/unit/lib/provider-host/core/teardown.test.ts": [
        "a rollback settles before the close starts",
        "a rollback that never settles is cut at its deadline and the close still runs",
        "a close that never settles is cut at its deadline",
        "a step that fails is reported with its error and the next step still runs",
        "a step that fails after its cut changes nothing and is never a detached rejection",
        "a teardown leaves no timer pending once it answers",
      ],
      "tests/unit/lib/provider-host/core/teardown-bounds.test.ts": [
        "a close that never settles is cut by the teardown's own deadline",
      ],
      "tests/isolated/factory.test.ts": [
        "a shared provider in a transaction is rolled back before it is closed when the caches close",
        "a shared provider whose disconnect never settles is cut at 10 s and named",
        "a shared provider whose rollback never settles is cut at 5 s and still closed",
        "the providers not closed at shutdown are named with their author and Studio's version",
        "the close the factory registers for the shutdown names an owned provider whose rollback or disconnect timed out or failed, and a profiled one whose close failed",
        "the caches' close tears the metadata sessions down under the teardown's deadlines and names one not closed",
      ],
      "tests/isolated/editor-cache-package-engines.test.ts": [
        "teardown cuts a close that never settles at the deadline",
        "teardown cuts a close that never settles at the deadline, in a child with its own heap and timeout",
      ],
      "tests/isolated/factory-package-engines.test.ts": [
        "removeProvider by connection, by owner and by key closes a package engine's cached session with today's teardown deadlines",
        "clearProviderCache closes package sessions and names a close that never settles as not closed, by connection and package",
      ],
    },
  },
  "C-47": {
    tests: {
      "packages/provider-sdk/tests/calls/deadline.test.ts": [
        "a cleanup call gets a context of its own, ten seconds ahead and never aborted",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a refused open answer's session is closed with a context of its own, not the open's aborted one",
      ],
      "tests/unit/lib/provider-host/core/teardown.test.ts": ["the close deadline is the SDK's cleanup deadline"],
      "tests/unit/lib/api/editor-query.test.ts": [
        "the scope's end runs under a cleanup context of its own, ten seconds from its start, which the caller's leaving does not end",
      ],
    },
  },
  "C-55": {
    tests: {
      "tests/unit/lib/provider-host/core/open-once.test.ts": [
        "an open still pending at its deadline fails every waiting caller with the owner's expired error, and leaves the table",
        "the next caller after an open's deadline starts a new open",
        "a late settle of an expired open leaves the open that replaced it in the table",
        "a late failure of an expired open reaches the unclaimed hook once, never as a detached rejection",
        "an open that settled before its deadline is not expired by it afterwards",
        "a deadline already passed when the open starts expires it at once",
        "a discard still reaches an open its deadline ended while that open is pending, and no longer once it settled",
        "a discard reaches an expired open beside the open that replaced it under its key",
        "the deadline signal is read once per open, with its meta",
      ],
      "tests/unit/lib/provider-host/core/open-once-bounds.test.ts": [
        "an open that never settles is ended by its own deadline",
      ],
      "tests/isolated/factory.test.ts": [
        "an open still connecting at its engine's connect budget answers StudioTimeoutRefusal not-sent to every caller, one without a wait included",
        "the next call after an open's deadline builds and connects a new provider",
        "a provider whose connect settles after its open's deadline is closed once and never cached",
        "an execution-profile open ends at the same budget",
        "a cache clear names an open its deadline ended that is still connecting at the cut",
      ],
      "tests/api/db/query-open-wait.test.ts": [
        "a connection whose open never settles is opened afresh by the next request after its connect budget",
      ],
    },
  },
  "C-56": {
    tests: {
      "tests/unit/lib/api/test-connection.test.ts": [
        "a connect still pending at the engine's connect budget rejects with the test's ConnectionError, and its provider is closed once the connect settles",
        "a connect that fails after the deadline gets its provider closed too, and its failure goes nowhere",
        "a deadline that passed while the tunnel opened builds nothing",
        "a deadline that passed while the provider was built starts no connect, and closes what was built",
        "checks or a health read still pending at the deadline answer the test's ConnectionError, never a caution or a degraded success",
        "a health read whose deadline passed before its timer fired answers the test's ConnectionError and reads no health",
        "the deadline names the engine's own budget",
      ],
      "tests/unit/lib/api/test-connection-bounds.test.ts": [
        "a connect that never settles is cut at the test's deadline",
      ],
      "tests/api/db/test-connection.test.ts": [
        "a test with no answer within the engine's connect budget answers 503 CONNECTION_ERROR with the test's sentence, and closes its provider once the connect settles",
      ],
      "vscode-extension/test/unit/backend-handlers.test.ts": [
        "hands the core the connection, its record, the posture, the route and an unread failure record only, so the core's deadline bounds the test",
        "answers the core's deadline error as CONNECTION_ERROR with its sentence, its own status and code",
      ],
    },
  },
  "C-57": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "console calls that leave out transaction are refused as missing-key",
      ],
      "packages/provider-sdk/tests/calls/vocabulary.test.ts": [
        "the transaction actions are begin, commit, rollback and state",
      ],
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "the transaction facet is declared and implemented both ways, like every console facet",
      ],
      "packages/provider-sdk/tests/calls/transaction.test.ts": [
        "a transaction answer is a session state, and stateReported only for begin",
        "a missing or unknown session state is refused by name, and no getter is called",
        "stateReported on another action, a key a transaction answer cannot have, or no record at all is refused by name",
        "a statement answered inside a transaction carries its session state, and one without is refused by name",
        "no transaction answer refusal carries a value of the answer",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served transaction call crosses its request and answer as frames, and a statement inside the transaction carries its session state back",
      ],
      "packages/provider-sdk/tests/testing/frames.test.ts": [
        "a transaction request is one of its actions, and only begin carries requireReportedState",
      ],
    },
    schema: ["/$defs/consoleCalls/properties/transaction"],
  },
  "C-58": {
    tests: {
      "tests/unit/lib/provider-host/core/console-transaction.test.ts": [
        "the core asks the session on every call and keeps no state between calls",
        "a stopped transaction call's record settles once the call it stopped waiting for settles, answered or failed",
      ],
      "tests/unit/lib/provider-host/legacy-bridge.test.ts": [
        "a bridged session reads the provider's state on every call, and keeps none",
      ],
      "tests/unit/lib/api/editor-transaction.test.ts": [
        "a COMMIT the caller leaves answers QueryCancelledError outcome unknown and an unknown state, with no state read",
        "a COMMIT or ROLLBACK the provider fails answers its error by reference and the state read at once after it",
        "a state read after a failure that is stopped or fails answers unknown, and a failing read is logged by kind and code",
        "a state read answers the session's state, and a stopped read answers unknown",
        "an unknown state is answered as inTransaction null, never false",
      ],
      "tests/unit/lib/api/transaction-ownership.test.ts": [
        "the owner's own call settles the record by the state it answered",
        "the reconcile resolves a record by the state it read, and an end seen on an unknown state is recorded unknown",
        "a lease that lapses on an unknown state records unknown, never timed-out",
        "the watch records unknown for an unresolved record its read finds closed, and nothing for an open or unknown one",
        "a reload that takes the grant away records unknown for a record whose state is unknown",
        "a call Studio stopped waiting for keeps the record unresolved until it settles, whatever a read or answer finds open",
        "a read that finds no transaction while a call Studio stopped waiting for still runs keeps the record unresolved, and one after it settled releases it",
        "the watch records nothing while a call Studio stopped waiting for still runs, and looks again until it has settled",
        "the watch records nothing for a read a call Studio stopped waiting for began during, and looks again",
        "a state read taken before the record was claimed, changed or ended neither settles nor resolves it",
        "a call of the owner's in flight keeps every read from acting on the record, and its own answer settles it",
        "the watch looks again and records nothing while a call of the owner's is in flight, and once it answered a read that finds no transaction records timed-out once",
        "the watch records nothing for a read the record changed during, and looks again",
        "the watch's repeated looks stop once the record's lease has lapsed",
        "a reload that takes the grant away records unknown while a call of the owner's is in flight or stopped",
        "a claim over a record whose end was not recorded records that end unknown, once",
      ],
      "tests/api/db/transaction.test.ts": [
        "a statement whose caller leaves answers 499 with outcome unknown, and keeps the transaction and its owner",
        "a COMMIT whose caller leaves answers 499 with outcome unknown, and keeps the transaction and its owner",
        "an unknown state answers inTransaction null, and the next read that finds the transaction resolves it",
        "a script whose state read after its statements fails answers the statements' results with inTransaction null, and keeps the transaction and its owner unresolved",
        "while a BEGIN whose caller left still runs, the status read answers inTransaction null, and who holds the record",
        "governance: an unknown state records no terminal event, and a later read that finds no transaction records unknown, never timed-out or rolled-back",
        "governance: an unknown state the next read finds still open is resolved, and a later provider timeout records timed-out",
        "governance: a COMMIT that fails after it may have reached the database and leaves no transaction records unknown, never rolled-back",
        "governance: a COMMIT refused before it was sent that leaves no transaction records rolled-back",
        "governance: a COMMIT whose caller leaves records an open event, and the end a later read finds is recorded unknown",
        "governance: a read that finds the transaction open while a COMMIT whose caller left still runs keeps the state unknown, and the end found after it is recorded unknown",
        "governance: a ROLLBACK sent while a COMMIT whose caller left still runs is refused and sends nothing, and the end the read after the COMMIT settled finds is recorded unknown",
        "governance: a COMMIT sent while a ROLLBACK whose caller left still runs is refused and sends nothing, and the end the read after the ROLLBACK settled finds is recorded unknown",
        "a BEGIN, statement, COMMIT or ROLLBACK sent while a COMMIT whose caller left still runs is refused 409 by name and sends nothing, and once it settled the ROLLBACK is sent and answers by its own outcome",
        "a state read that began before the owner's newer BEGIN claimed the record neither releases nor settles it when it answers",
        "governance: a read that answers while the owner's COMMIT has committed but not yet answered keeps the record and records nothing, and the COMMIT records committed",
        "a BEGIN the owner sends on their own record that Studio stops waiting for holds the record's calls until it settles",
        "governance: a credential change while the owner's stopped COMMIT still runs records unknown, never rolled-back, and answers rolledBack false",
        "governance: a provider timeout that ends the transaction while a statement runs is recorded unknown once the statement answers",
        "governance: a typed COMMIT statement, alone or ending a script, records exactly one terminal event, unknown",
        "governance: a reload that tears down the owner's providers while their COMMIT still runs records unknown, never rolled-back",
        "governance: a BEGIN that opens a new transaction while the owner's statement still runs on the old record records the old one's end unknown",
        "governance: a read that finds no transaction while a BEGIN whose caller left still runs keeps the record, so the transaction it opens stays its caller's and its end is recorded unknown",
        "governance: a lease that lapses on an unknown state records unknown, never timed-out",
        "governance: a credential change on a transaction whose state is unknown records unknown unless a rollback answered",
        "a script unit that does not answer within its deadline is that unit's error inside the 200 answer, no further unit starts, and the transaction is kept with its state unknown until that unit settles",
        "governance: a script unit Studio stopped waiting for records the script's open row with its code, and the end found after it settled is recorded unknown",
      ],
      "tests/unit/lib/provider-host/core/console.test.ts": [
        "a stopped execute's record settles once the run it stopped waiting for settles, answered or failed",
      ],
    },
  },
  "C-60": {
    tests: {
      "tests/unit/lib/api/editor-query.test.ts": [
        "the run on a session that offers console.endScope is sent a scope of its own, and that scope is ended once after the run",
        "a provider that declares no transaction ender is sent no scope and asked to end none, and answers no openTransaction key",
        "the scope is ended when the statement throws, and the statement's error is answered",
        "a transaction the run left open and the provider rolled back is answered (D74)",
        "an end that fails is answered in the run's place, its error by reference, and the page record is released once",
        "the scope's end is sent before the answer body is built",
        "a page refused after the call ends its scope before the refusal is answered",
        "a run refused before its call ends no scope",
        "the scope's end runs under a cleanup context of its own, ten seconds from its start, which the caller's leaving does not end",
        "an end its cleanup deadline stops answers StudioTimeoutRefusal naming the end, outcome unknown",
        "an end the host refuses is answered as a defect of Studio's bridge, named by its rule",
        "a caller that leaves while the statement runs is answered at once, and the scope is ended once the statement has settled",
        "the end of a stopped run's scope that fails or is stopped is logged by kind and code, never its text",
      ],
      "tests/unit/lib/api/editor-scope-bounds.test.ts": [
        "an end that never answers is cut at the cleanup deadline, and the run answers StudioTimeoutRefusal naming it",
      ],
      "tests/api/db/query.test.ts": [
        "ends the transaction its own statement left open and says so",
        "ends the transaction a FAILING statement left open, which is where they come from",
        "leaves a provider that cannot name its own session exactly as it found it",
        "governance: a rollback that fails after the statement answered is answered in the statement's place and recorded as the run's error, as the finally always did",
      ],
      "vscode-extension/test/unit/backend-handlers.test.ts": [
        "answers a transaction the statement left open as rolled back (D74)",
        "ends the statement's own scope after the run, and answers an end that fails in the run's place",
      ],
      "tests/api/db/multi-query.test.ts": [
        "the script's scope is ended once through the host core's console.endScope, under a cleanup context the request's leaving does not end",
        "a script whose end does not answer within 10 s answers 504 naming the end",
        "a script the request leaves still ends its scope once the statement in flight settled",
        "every statement and the ender run under ONE scope, this request's own (D87)",
        "a provider that cannot end one is asked nothing and answers as before",
      ],
      "tests/unit/lib/provider-host/legacy-bridge.test.ts": [
        "only the legacy bridge calls a provider's endOpenQueryTransaction, so a run's open transaction ends through console.endScope alone",
      ],
    },
  },
  "C-61": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "calls that leave out objects, or objects that leave out tree, are refused as missing-key",
      ],
      "packages/provider-sdk/tests/calls/vocabulary.test.ts": [
        "the objects facets are the schema's",
        "the tree actions are containers, count, list, describe and describeMany",
      ],
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "the objects tree facet is declared and implemented both ways, like every console facet",
      ],
      "packages/provider-sdk/tests/calls/request.test.ts": [
        "the objects tree facet is refused by name to a session that does not offer it",
      ],
      "packages/provider-sdk/tests/calls/refinement.test.ts": [
        "a refinement may withdraw objects.tree, and never offer it where the manifest does not",
      ],
      "packages/provider-sdk/tests/testing/frames.test.ts": [
        "a tree request is one of its actions, each with its own members",
        "a tree answer is exactly one of its five forms, each read as its closed shape",
        "a containers answer may carry needsConfiguration as text, read as part of its closed shape",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served tree call crosses each action's request and answer as frames, and the provider receives decoded frozen copies",
        "a containers answer that says the inventory needs configuration crosses as a frame with its sentence",
      ],
      "tests/unit/lib/provider-host/core/objects.test.ts": [
        "a tree call naming a level or a kind the session's object model does not state is refused as a record before the call, and the provider is never called",
      ],
    },
    schema: ["/$defs/calls/properties/objects", "/$defs/objectsCalls/properties/tree"],
  },
  "C-62": {
    tests: {
      "packages/provider-sdk/tests/calls/answers.test.ts": [
        "a tree answer outside its action's form is refused as tree-answer-unreadable at its pointer, a key it cannot have named and no value carried",
        "needsConfiguration under a parent or beside a container, and more details than the request's limit, are refused as tree-answer-unreadable",
        "a getter in a tree answer is refused and never called, and an optional member present with no value reads as absent",
        "a well-formed answer of each action passes, an inherited key name included, without throwing",
        "a tree answer the check reads is answered as itself, by reference, and a refused one as its refusals alone",
        "a member of another arm of a union present with no value reads as absent, so the arm its defined keys name is read",
        "a tree answer whose reading throws is refused at the pointer being read, and the check never throws",
        "an answer list with an own key that is neither an index nor its length is refused at that key, by name",
        "each member of a tree answer is read once, so a trap that answers anew on a later reading never makes the check throw",
        "a tree answer list longer than its bound is refused at the list before any item is read, and its first hole is refused once and ends it",
      ],
      "packages/provider-sdk/tests/calls/answer-bounds.test.ts": [
        "a list within its bound whose every item is a hole is refused at its first hole alone, in a bounded child",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served tree answer outside its action's form is refused on the host side with the core's refusals",
      ],
      "tests/unit/lib/provider-host/core/objects.test.ts": [
        "a malformed tree answer is refused at the core as the package's defect",
        "a bridged session's tree answer is held to the same form, and a well-formed one is answered by reference",
        "on a session that withholds its inventory, a tree answer that lists a container or an object, or counts one, is refused as tree-answer-unreadable at its first entry, and an empty answer is answered",
      ],
      "tests/unit/lib/provider-host/core/contract-session.test.ts": [
        "a session opened under a read-only policy on an engine whose object model states an agent walk scope of none withholds its inventory, and no other session does",
      ],
      "tests/integration/mcp/inspect-schema-package-engine.test.ts": [
        "inspect_schema refuses a listed container as the package's defect where the engine's read-only session withholds its inventory",
      ],
      "tests/unit/lib/api/object-tree.test.ts": [
        "a tree answer the core refuses as tree-answer-unreadable is answered as a host defect naming the rule, with no check of the facade's own",
      ],
      "tests/api/db-objects.test.ts": [
        "a member of another arm of a count present with no value reads as absent, so the client gets the arm its values name",
      ],
      "tests/unit/db/object-kinds.test.ts": [
        "isCountUnavailable, isCountSampled and isIndexesUnavailable read an arm by its member's value, never by its presence",
      ],
      "tests/unit/lib/query-generators.test.ts": [
        "a piece's member of another arm present with no value reads as absent, so the arm its values name is written",
      ],
    },
  },
  "C-66": {
    tests: {
      "tests/isolated/factory-package-read-only-session.test.ts": [
        "a one-session package engine's read-only statement session opens through its package beside its editor's session, as a legacy engine's agent profile opens its own",
        "a package's read-only metadata session opens through its package under the read-only policy that sends no statement, once per key, beside the editor's, the metadata and the read-only statement sessions, and leaves with a removal and the caches' close",
        "a one-session package's agent and MCP reads that send no statement run on a read-only metadata session of their own, opened under the read-only policy beside its editor's session",
        "a refinement a one-session package answers on its read-only metadata session withdraws the calls it names on that session only, and its editor's session keeps them",
        "a package's read-only metadata session opens with the same credential, and neither is the editor's session",
      ],
      "tests/isolated/agent-package-engine-drive.test.ts": [
        "an agent-mode run on a one-session package engine grounds and sends its statements through a read-only statement session beside its editor's, as a legacy one-session engine's run opens its own",
        "a plan-mode run on a package engine is driven from its ledger through the served resolve, and grounds on its package's read-only metadata session, reading what the package answers there",
        "the operations workflow reads a package engine's granted readings on its package's read-only metadata session, and refuses every other by name",
        "a plan-mode run on a one-session package engine grounds on its read-only metadata session, never the editor's",
        "the operations workflow on a one-session package engine reads its granted readings on its read-only metadata session, never the editor's",
      ],
      "tests/integration/mcp/inspect-schema-package-engine.test.ts": [
        "inspect_schema reads a package engine's tables on its package's read-only metadata session, reading what the package answers there",
        "inspect_schema on a one-session package engine reads the tree its package answers under readOnly, not the editor's",
        "a package engine's schema read runs as the same credential",
      ],
      "tests/api/db/monitoring-package-engine.test.ts": [
        "monitoring, health, pool statistics, maintenance and its preview answer a package engine through its package, each refused by the session's offer where it offers none",
        "the editor's monitoring panel on a one-session package engine stays on the editor's session",
      ],
      "tests/isolated/factory-package-engines.test.ts": [
        "a package engine's metadata session opens once per key through its package, beside its editor session",
        "a package engine's metadata session opens with a pool of at most two that opens none until asked, shared and owned, and a one-session package reads on its editor session",
        "a package engine's metadata session leaves with a removal, the idle sweep and the cache close, and is kept while a read runs",
      ],
      "tests/unit/db/session-capacity.test.ts": [
        "the one-session engines are those whose declaration or manifest grant states servesOneSession, over every shipped engine",
        "an in-memory database serves one session on every engine that opens a local file",
        "a name the file admission reads as a file is a file, whatever it spells",
        "the class and the file admission read one in-memory name",
        "the class reads Studio's records and the connection, never a provider or a manifest",
      ],
      "tests/unit/db/compatibility.test.ts": [
        "each legacy row's one-session reason is a sentence",
        "names a reason for every engine whose legacy row grants a single-writer file",
      ],
      "tests/isolated/factory.test.ts": [
        "a tree read's provider is a session of its own beside the editor's, from the same connection and posture, with a pool of at most two that opens none until asked",
        "under governance each owner's metadata session is their own, with a pool of at most two beside a pool of poolMaxPerUser",
        "a connection that serves one session answers the editor's own provider and builds no other",
        "every refusal of the editor's open refuses a metadata open alike, before anything is built",
        "two concurrent first tree reads of one connection open one metadata session, and a removal overtakes one in flight",
        "a removal closes the metadata session with the editor's, by connection, by owner and by record key",
        "the idle sweep evicts an idle metadata session and keeps one with a run in flight",
        "the caches' close tears the metadata sessions down under the teardown's deadlines and names one not closed",
        "the SSH tunnel stays open while a metadata session still serves the connection",
        "a saved query timeout change reopens the metadata session",
      ],
      "tests/api/db-objects.test.ts": [
        "each tree route reads on the connection's metadata session, and the source and edit routes on the editor's",
        "a tree route answers while the editor's provider holds every read, without waiting for it",
        "handleObjectRequest opens the editor's provider for the source read and a request the record offers, and the metadata session's tree target for the tree reads, after the guard and the connection's resolution",
      ],
      "vscode-extension/test/unit/backend-handlers.test.ts": [
        "each tree call reads through the host core's tree call, on the provider of the connection's metadata session",
        "a tree call answers while the editor's provider holds every read, without waiting for it",
      ],
      "tests/unit/lib/api/editor-provider.test.ts": [
        "opens the connection's metadata session with the editor's connection and posture, and without a catalog runs on it",
        "a catalog runs on that database's session of the metadata session, and a connection without sessions refuses one",
        "the metadata tree target is the record's metadata session by its form, and a provider's target is one bridged session",
      ],
      "tests/api/db/maintenance.test.ts": [
        "a kill runs on the connection's metadata session, opened with the editor's connection and posture, and every other operation on the editor's provider",
        "a kill answers while the editor's provider holds every run, without waiting for it",
        "a kill's catalog runs on that database's session of the metadata session, and a catalog the connection cannot honour is refused as the editor's provider refuses it, with nothing run or audited",
      ],
      "tests/api/db/monitoring.test.ts": [
        "the dashboard reads every panel on the connection's metadata session, opened with the editor's connection and posture, and answers that session's maintenance",
        "a dashboard answers while the editor's provider holds every panel read, without waiting for it",
        "a dashboard's catalog reads on that database's session of the metadata session, and a catalog the connection cannot honour is refused in the editor's provider's words with no panel read",
      ],
      "tests/api/db/health.test.ts": [
        "the health read runs on the connection's metadata session, opened with the editor's connection and posture",
        "a health read answers while the editor's provider holds every read, without waiting for it",
        "a health read's catalog reads on that database's session of the metadata session, and a catalog the connection cannot honour is refused in the editor's provider's words",
      ],
      "tests/api/admin/fleet-health.test.ts": [
        "each row's health and overview are read on the connection's metadata session, opened under the posture its declarations were read with",
        "a row answers while the editor's provider holds every read, without waiting for it",
      ],
    },
  },
  "C-67": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "calls that leave out maintenance, or maintenance that leaves out run or preview, are refused as missing-key",
      ],
      "packages/provider-sdk/tests/calls/vocabulary.test.ts": [
        "the maintenance facets are the schema's",
        "the maintenance operations are the schema's",
      ],
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "the maintenance facets are declared and implemented both ways, like every console facet",
        "an engine's maintenance is admitted where the package offers maintenance.run, and refused by name as engine-facet-call-not-offered where it does not",
        "a maintenance spec that previews is admitted where the package offers maintenance.preview, and refused by name where it does not",
      ],
      "packages/provider-sdk/tests/calls/request.test.ts": [
        "the maintenance facets are refused by name to a session that does not offer them",
      ],
      "packages/provider-sdk/tests/calls/refinement.test.ts": [
        "a refinement may withdraw maintenance.run and maintenance.preview, and never offer one the manifest does not",
      ],
      "packages/provider-sdk/tests/testing/frames.test.ts": [
        "a maintenance run request and answer are each read as their closed shape",
        "a maintenance preview request and answer are each read as their closed shape",
        "a value of the wrong type or outside its vocabulary is refused as frame-value-unreadable",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served maintenance call crosses its request and answer as frames, and the provider receives decoded frozen copies",
      ],
      "tests/isolated/factory-package-engines.test.ts": [
        "a package engine's cached session carries the engine user its open answered",
      ],
      "tests/api/db/monitoring-package-engine.test.ts": [
        "a package engine's maintenance audit row names the engine user its open answered, and a row of an open that answered none has no such key",
      ],
    },
    schema: [
      "/$defs/calls/properties/maintenance",
      "/$defs/maintenanceCalls/properties/run",
      "/$defs/maintenanceCalls/properties/preview",
    ],
  },
  "C-68": {
    tests: {
      "packages/provider-sdk/tests/calls/refinement.test.ts": [
        "a maintenance narrowing is a list of the placements the server accepts, each read as a closed record of its operation and two booleans",
        "a maintenance narrowing longer than the operation vocabulary is refused as refinement-unreadable at the list, and no item is read",
        "sessionMaintenance refuses an operation the session's engine does not list as refinement-widens",
        "sessionMaintenance withdraws what the server refuses and adds nothing, as narrowMaintenance does",
        "no maintenance narrowing refusal carries a value of the refinement",
      ],
      "packages/provider-sdk/tests/calls/narrowing-bounds.test.ts": [
        "a maintenance narrowing of the longest length is refused at the list, in a bounded child",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served open whose maintenance narrowing names an operation its engine does not list is refused, and the session it opened is closed",
      ],
      "tests/unit/provider-sdk/call-surface-parity.test.ts": [
        "a session's maintenance is narrowMaintenance's answer for every shipped spec and every placement a server accepts",
        "a bridged session's maintenance is narrowMaintenance's answer for every shipped spec and every placement a connected server accepts",
      ],
    },
  },
  "C-71": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "calls that leave out monitoring, or monitoring that leaves out panel or poolStats, are refused as missing-key",
      ],
      "packages/provider-sdk/tests/calls/vocabulary.test.ts": ["the monitoring facets are the schema's"],
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "the monitoring facets are declared and implemented both ways, like every console facet",
        "an engine's offered monitoring panel is admitted where the package offers monitoring.panel, and refused by name as engine-facet-call-not-offered where it does not",
      ],
      "packages/provider-sdk/tests/calls/request.test.ts": [
        "a monitoring panel request is held to the panels the session's engine offers",
        "no monitoring request refusal carries a value of the request",
      ],
      "packages/provider-sdk/tests/testing/frames.test.ts": [
        "a monitoring panel request is the closed shape of the panel it names",
        "a monitoring panel answer is exactly one of its seven forms, each read as its closed shape",
        "a timestamp member admits a Date and nothing else",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served monitoring call crosses its request and answer as frames, and the provider receives decoded frozen copies",
        "a monitoring call on a session without the facet, or for a panel its engine does not offer, is refused before any frame",
      ],
    },
    schema: [
      "/$defs/calls/properties/monitoring",
      "/$defs/monitoringCalls/properties/panel",
      "/$defs/monitoringCalls/properties/poolStats",
    ],
  },
  "C-72": {
    tests: {
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "a mandatory call that is missing or no function is refused as call-missing",
        "a call inherited from a prototype is not read, so a class instance is refused as call-missing",
      ],
      "packages/provider-sdk/tests/calls/refinement.test.ts": [
        "a calls segment the contract does not define is refused by name, and never read as the objects segment",
      ],
      "packages/provider-sdk/tests/testing/frames.test.ts": [
        "a pool statistics answer and a health answer are each read as their closed shape",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served health call crosses its context and answer as frames, and the host receives a decoded copy",
        "a closed or foreign session token is refused as session-not-open before any frame",
      ],
    },
  },
  "C-78": {
    tests: {
      "packages/provider-sdk/tests/calls/vocabulary.test.ts": [
        "the console facets and execute's request fields are the schema's",
        "the read-only modes are execute and estimate-plan, frozen",
      ],
      "packages/provider-sdk/tests/calls/request.test.ts": [
        "a request field the session does not honour is refused before the call",
        "a read-only execute goes only to a session opened under the read-only policy to be sent statements, and such a session takes no other execute",
      ],
      "packages/provider-sdk/tests/calls/refinement.test.ts": [
        "a refinement that narrows the declared calls is admitted, and the session's calls are the narrowed ones",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a request field execute does not know, or one listed twice, is refused",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a read-only execute crosses to a session opened for read-only statements, and every other pairing is refused before any frame",
        "a read-only execute to a session whose module does not honour readOnly is refused by the field before any frame",
      ],
      "packages/provider-sdk/tests/testing/frames.test.ts": [
        "a read-only execute's budget and mode are read as a closed shape",
      ],
      "tests/unit/lib/provider-host/core/console.test.ts": [
        "a read-only execute is refused before the call on a session not opened for read-only statements, and a plain execute on one that is",
      ],
      "tests/unit/provider-sdk/call-surface-parity.test.ts": [
        "every member of today's read-only statement surface has a place in the console calls or with the host",
      ],
      "tests/unit/lib/api/read-only-execute.test.ts": [
        "the read-only execute runs a statement on a provider package's read-only statement session through one host core execute call, held to the budget it sends",
        "a row budget whose one-row-past page is no safe integer is refused on a provider package's session before the package is called",
      ],
      "tests/isolated/factory-package-read-only-session.test.ts": [
        "a package's read-only statement session whose open withdrew readOnly from its honours is closed and refused by name, and never cached",
      ],
      "tests/unit/lib/provider-host/open-context.test.ts": [
        "the policy is read-only where the caller's execution context asks for readOnly, and a read-only statement session's exactly where it asks for both readOnly and sendsStatements",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine offers a read-only statement session exactly where its package's console execute honours readOnly",
      ],
    },
    schema: ["/$defs/executeRequestField"],
  },
  "C-85": {
    tests: {
      "tests/unit/lib/provider-host/legacy-bridge.test.ts": [
        "a read-only statement session honours offset, runs the provider's prepare on a bounded page with a fresh copy of it, and sends the statement it prepared to queryReadOnly",
        "a bounded page the prepare did not apply with no offset sends the prepared statement and answers its page not applied",
        "an offset the provider's prepare did not apply is refused as Studio's own refusal, not-sent, and no read-only path is called",
        "a refusal or failure the prepare raises passes by reference, and no read-only path is called",
        "a read-only execute with an offset reaches the bridged read-only statement session through the host core",
      ],
      "tests/unit/db/errors.test.ts": ["is an OffsetUnsupportedError only Studio raises, outcome not-sent"],
      "tests/unit/db/operations/provider-text.test.ts": [
        "Studio's refusal of an offset is Studio's, and a provider's OffsetUnsupportedError is not",
      ],
      "tests/unit/db/operations/provider-text-census.test.ts": [
        "only the legacy bridge's read-only paging, the accessor's refusal of a package session's offset and the host's page writer's refusal of an offset on a statement it did not bound construct a StudioOffsetRefusal, and no provider module does",
      ],
      "tests/unit/lib/api/read-only-execute.test.ts": [
        "a paged read-only execute sends its page through one host core execute call and answers whether the provider applied it",
        "a paged read-only execute whose offset the provider's prepare did not apply is refused as Studio's own refusal before the read-only path is called",
        "a paged read-only execute on a provider package's session sends the caller's page, and an offset the session does not honour is refused before the call",
        "a host-paged package's bounded page is a statement Studio wrote, and an offset on a statement it did not write is refused before the call",
        "a host-paged package's bounded page of a text of more than one statement that leads with SELECT is sent as written, its page not applied, and refused a non-zero offset",
        "an every-row call is sent as written",
      ],
      "tests/unit/lib/api/package-paging.test.ts": [
        "the host writes a declared SQL engine's page and offers the next one only for a bound it wrote",
        "a statement the host did not rewrite is never offered a next page",
        "a non-zero offset on a statement the host did not rewrite is refused before anything is sent",
        "a text of more than one statement that leads with SELECT is sent as written, with no bound and no next page, and refused a non-zero offset",
        "a session-paged package is offered a next page only for a page its session says it applied",
        "a composed statement and the explain strategy's statement are sent as built",
        "a composed statement asked at a non-zero offset is refused before anything is sent",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "Load More on a host-paged package engine sends the next page as a statement Studio wrote, and the session is sent no offset",
        "Load All on a host-paged package engine is one page of 100,000 rows",
      ],
      "tests/unit/lib/api/editor-transaction.test.ts": [
        "a statement inside a host-paged package's transaction is sent as the statement Studio wrote, and an offset on one it did not write is refused not-sent",
      ],
      "tests/unit/lib/api/editor-script.test.ts": [
        "a host-paged package's last unit is sent with its last read bounded by Studio, every other unit as written",
        "a host-paged package's last unit inside a transaction is bounded by Studio where it holds one read",
      ],
      "tests/integration/mcp/run-read-query.test.ts": [
        "run_read_query's page, one row past max_rows from the offset, is applied by the read-only statement session through the host core, never by MCP",
        "the next page with offset 100 answers rows 101 to 150 and no more",
        "a query with its own LIMIT is cut without a next offset, and says how to page in SQL",
        "whose preparation refuses an offset is answered in the provider's words behind a notice naming it, and nothing runs",
        "an offset the provider's read path refuses with OffsetUnsupportedError is answered in its words behind the notice, as its prepare's refusal is",
        "a call whose deadline passed while its connection opened is answered with the timeout before its offset is read",
        "without queryReadOnly is refused, and query() is never the fallback",
      ],
      "tests/unit/db/operations/read-only-statement-callers.test.ts": [
        "no MCP module calls a provider's prepareQuery: run_read_query's page is applied by the read-only statement session",
        "only the agent's statement path, the hand-over route, MCP's statement path and the published library's session-backed provider open a read-only statement session, each under a profile that sends statements",
      ],
      "tests/integration/mcp/run-statement-package-engine.test.ts": [
        "an offset on a statement Studio did not rewrite is refused in the words of the case that applies, and nothing is sent",
      ],
    },
  },
  "C-87": {
    tests: {
      "tests/unit/lib/provider-loader/load.test.ts": [
        "a package's entry is imported from its file URL, and its default record is answered as it was exported",
        "a package's entry resolves its own dependencies from its own node_modules",
        "a record with a null prototype is answered as loaded",
        "a namespace with no default is refused as PROVIDER_LOAD_FAILED, default-missing",
        "an interop wrapper is refused as PROVIDER_LOAD_FAILED, interop-wrapper, and its inner default is never read",
        "a default that is not a plain record is refused as PROVIDER_LOAD_FAILED, not-a-record, and none of its code runs",
        "under Bun, a CommonJS entry's interop wrapper is unwrapped by Bun itself, so only an ES module entry reads alike on every runtime",
      ],
      "tests/unit/lib/provider-loader/node-runtime.test.ts": [
        "under Node, a CommonJS entry's interop wrapper is refused as interop-wrapper, in a bounded child",
        "under Node, a default record loads with its own dependency, in a bounded child",
      ],
    },
  },
  "C-88": {
    tests: {
      "tests/unit/lib/provider-loader/load.test.ts": [
        "an import that throws is refused as PROVIDER_LOAD_FAILED, import-threw, with the thrown value as its cause and no text of it in the refusal",
        "a missing entry file is refused as PROVIDER_LOAD_FAILED, import-threw",
        "a relative entry, a deadline outside 1 to 2147483647 ms and a port that is not a function are refused before any import",
      ],
      "tests/unit/lib/provider-loader/node-runtime.test.ts": [
        "under Node, an import that never settles is refused at its deadline and holds no exit, in a bounded child",
      ],
    },
  },
  "C-89": {
    tests: {
      "tests/unit/lib/provider-loader/load.test.ts": [
        "an import past its deadline is refused as PROVIDER_LOAD_FAILED, deadline-passed, and its late success reaches the port once and is never answered as loaded",
        "an import that rejects after its deadline reaches the port once with its cause, and leaves no unhandled rejection",
      ],
      "tests/unit/lib/provider-loader/node-runtime.test.ts": [
        "under Node with --unhandled-rejections=strict, a rejection after the deadline reaches the port once and the child exits 0, in a bounded child",
      ],
    },
  },
  "C-91": {
    tests: {
      "tests/unit/lib/provider-host/providers-lock.test.ts": [
        "an entry whose directory resolves outside the providers directory, a symbolic link included, is refused as PROVIDER_PATH_OUTSIDE",
        "a directory that resolves inside the providers directory through a link is read as its real path",
        "an entry the lock names that is not a regular file of the artifact is refused as PROVIDER_PATH_OUTSIDE",
        "a providers directory named through another spelling of itself reads as its real path does",
        "the lock's name, version, engine id and entry forms are the provider contract's",
      ],
      "tests/unit/lib/provider-host/providers-dir.test.ts": [
        "the providers directory, everything in it and its lock, by real path too, are reserved in any letter case, normalization form or spelling",
      ],
      "tests/unit/lib/db/provider-files.test.ts": [
        "a file or host path naming the providers directory, a path in it or its lock is refused by name before any provider is built",
      ],
      "tests/unit/scripts/providers-lock.test.ts": [
        "the lock the command writes is admitted unchanged, and a later edit to the artifact is refused",
        "the lock command writes an operator's grants for a package of the directory, and refuses one for any other",
        "a grants file the register's reader refuses writes nothing",
      ],
      "tests/unit/launcher-utils.test.ts": ["the launcher dispatches providers lock before any download"],
      "tests/unit/check-lib-lock.test.ts": [
        "the packed package's providers lock writes a lock Studio's reader admits, with no checkout and no download",
      ],
    },
  },
  "C-92": {
    tests: {
      "tests/unit/lib/provider-host/providers-lock.test.ts": [
        "an artifact that holds a symbolic link or junction is refused as PROVIDER_PATH_OUTSIDE, and the link is never followed",
        "an artifact that holds a named pipe or a link to a device is refused at once, and neither is opened",
      ],
      "tests/unit/lib/provider-host/provider-artifact.test.ts": [
        "a name outside letters, digits and . _ - @ + ~ is refused as PROVIDER_DIGEST_MISMATCH",
        "more files or deeper directories than the limits are refused as PROVIDER_DIGEST_MISMATCH, and the limits are 10000 files and 32 levels",
      ],
    },
  },
  "C-93": {
    tests: {
      "tests/unit/lib/provider-host/provider-artifact.test.ts": [
        "the digest is SHA-256 over each file's SHA-256 and path, one line each in path order",
        "a fixed artifact has the same digest on every platform",
        "an artifact holding an executable file has the same digest on every platform",
        "no mode bit moves the digest",
        "an empty directory moves no digest",
        "the digest lists each import after the files, one line each in order, and an empty record leaves the files' digest",
      ],
      "tests/unit/lib/provider-host/providers-lock.test.ts": [
        "an artifact whose files differ from the lock digest is refused as PROVIDER_DIGEST_MISMATCH",
        "a byte changed in any file of an artifact is refused at the next read, and nothing is kept between reads",
        "a missing or unreadable artifact is refused as PROVIDER_DIGEST_MISMATCH, naming why",
        "the digest covers the import record, so a record edited without its files is refused as PROVIDER_DIGEST_MISMATCH",
      ],
    },
  },
  "C-94": {
    tests: {
      "tests/unit/lib/provider-host/providers-lock.test.ts": [
        "a package.json whose name, version or engine ids differ from its entry is refused naming the field",
      ],
      "tests/unit/lib/provider-host/provider-artifact.test.ts": [
        "the identity is read from package.json and libredb-provider.json at the artifact's root, each within its byte limit",
        "a manifest whose engines or runtime.entry are not in their form is refused naming the manifest, and its other members are never read",
      ],
    },
  },
  "C-95": {
    tests: {
      "tests/unit/lib/provider-host/providers-lock.test.ts": [
        "an entry serving an engine id the bundled catalog serves is refused as PROVIDER_ID_COLLISION",
        "two entries serving one engine id are both refused as PROVIDER_ID_COLLISION, each naming the other, before any of their files is read",
        "an entry serving an engine id a package of the bundled providers directory serves is refused as PROVIDER_ID_COLLISION, naming that package, before any of its files is read",
        "an entry with the name of a package of the bundled providers directory is refused as PROVIDER_ID_COLLISION, naming that package, before any of its files is read",
      ],
    },
  },
  "C-96": {
    tests: {
      "tests/unit/lib/provider-host/providers-lock.test.ts": [
        "no refusal carries a value read from the package beyond its name and version",
        "the refusal codes are one closed list, and every refusal names a code and a rule of its lists",
        "reading and writing a lock run no code of a package",
        "a refused package carries its lock entry's engine ids",
      ],
      "tests/unit/lib/provider-host/admission.test.ts": [
        "no refusal carries a value read from the package beyond its name and version",
        "the admission codes join the closed list, each with its closed rules, and the loader's reasons are the loader's",
      ],
    },
  },
  "C-97": {
    tests: {
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a manifest for another contract major is refused before the schema validator runs",
        "a CommonJS entry is refused as PROVIDER_MODULE_FORMAT and its top level never runs",
        "a dependency only an ancestor node_modules holds is refused as closure-outside and its top level never runs",
        "a bare require is refused as closure-outside even when the package's own node_modules holds the folder, since the resolver moves on past it",
        "a bare import is refused as closure-outside even when the package's own node_modules holds the folder, since Bun's resolver moves on past it",
        "a package holding a TypeScript file of any kind, a declaration file among them, is refused as PROVIDER_MODULE_FORMAT",
        "a .node file in the artifact is refused as PROVIDER_NATIVE_UNSUPPORTED",
        "a package passing admission is answered with Studio's record of its implementation and its file's manifest, which registerAdmission registers through registerAdmitted",
        "admission refuses no claim request and grants none",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package record's grants are its register row for its name, version, digest and engine, and the restrictive value of every claim where no row exists",
      ],
    },
  },
  "C-98": {
    tests: {
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a manifest for another contract major is refused before the schema validator runs",
        "the admitted manifest is deep-frozen",
        "HOST_CONTRACT is the contract the schema serves and the SDK's PROVIDER_CONTRACT",
        "a validator for another contract is a host defect, refused before any file is read",
        "a manifest the schema refuses is refused as PROVIDER_SCHEMA_INVALID, naming the first rule and its pointer and never a key",
        "a manifest or package.json changed after the lock read is refused as PROVIDER_DIGEST_MISMATCH before any import",
        "an unreadable manifest is refused naming its errno, and an error without one is raised",
      ],
    },
  },
  "C-99": {
    tests: {
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a package naming functions of its own in every slot outside sqlWriting and migrationDdl, none of which Studio's tables hold, is admitted",
        "a package naming an SQL writing function outside Studio's shared functions is refused as value-not-allowed at that slot",
        "a package naming a migration DDL function outside Studio's shared functions is refused as value-not-allowed at that slot",
        "admission reads no table of Studio's keyed by engine id",
      ],
    },
  },
  "C-100": {
    tests: {
      "tests/unit/lib/provider-host/admission.test.ts": [
        "an engine id already served is refused",
        "a lock entry named @libredb/studio is refused as PROVIDER_ID_COLLISION",
        "two admissions that overlap never register two packages serving one engine id, or one name twice",
      ],
    },
  },
  "C-101": {
    tests: {
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a CommonJS entry is refused as PROVIDER_MODULE_FORMAT and its top level never runs",
        "an .mjs entry and a .js entry under a package.json of type module are admitted",
      ],
    },
  },
  "C-102": {
    tests: {
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a dependency only an ancestor node_modules holds is refused as closure-outside and its top level never runs",
        "a bare require is refused as closure-outside even when the package's own node_modules holds the folder, since the resolver moves on past it",
        "a bare import is refused as closure-outside even when the package's own node_modules holds the folder, since Bun's resolver moves on past it",
        "a package holding a TypeScript file of any kind, a declaration file among them, is refused as PROVIDER_MODULE_FORMAT",
        "an entry importing ./types.d beside a types.d.ts is refused before the import, so the declaration file's import never runs",
      ],
      "tests/unit/lib/provider-host/provider-closure.test.ts": [
        "a built-in and a relative file inside the artifact are inside, named by an import or a require",
        "a relative import that leaves the artifact, or holds %, ?, # or a backslash, is outside",
        "every bare specifier, named by an import or a require, is outside whatever node_modules folder the package holds",
        "an absolute path, a URL, another scheme and a subpath import are outside",
        "the answer reads only the record, so it is the same on every platform",
        "a name only Bun treats as a built-in is outside the closure under every runtime",
        "a name of the list that a later Node.js release Studio runs on no longer serves is outside in both forms",
        "the built-in list is Node.js's, the same under Node.js and Bun",
      ],
      "tests/unit/lib/provider-host/node-builtins.test.ts": [
        "the committed built-in list equals Node.js's builtinModules at the engines floor",
      ],
      "tests/unit/lib/provider-host/node-builtins-runtimes.test.ts": [
        "every name admission admits, bare and node: forms both, is a built-in of each Node.js release Studio runs on",
      ],
      "tests/unit/lib/provider-host/providers-lock.test.ts": [
        "a lock entry's import record is closed and capped, each import in its forms and listed once",
        "a verified package carries its import record as the lock wrote it, frozen",
      ],
      "tests/unit/scripts/providers-lock.test.ts": [
        "the command records every static import of each module file, sorted and once each, and Studio's read admits the lock",
        "the command refuses a module file its parser cannot read, a specifier outside its form, too many imports and a lock over its byte limit, writing nothing",
        "the scanner records the same imports under Node and under Bun",
        "every lock the command writes is admitted by the reader, at each cap",
      ],
    },
  },
  "C-103": {
    tests: {
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a .node file in the artifact is refused as PROVIDER_NATIVE_UNSUPPORTED",
        "a manifest declaring native packages is refused as PROVIDER_NATIVE_UNSUPPORTED",
      ],
    },
  },
  "C-104": {
    tests: {
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a record whose manifest differs from its file is refused",
        "a record the SDK's check refuses is refused as PROVIDER_RECORD_INVALID, naming the rule",
        "an implementation or a segment that is a Proxy is refused, and none of its traps runs",
        "a loader refusal is the package's PROVIDER_LOAD_FAILED with the loader's reason, its cause kept out of the sentence",
        "a package passing admission is answered with Studio's record of its implementation and its file's manifest, which registerAdmission registers through registerAdmitted",
      ],
    },
  },
  "C-105": {
    tests: {
      "tests/unit/lib/provider-host/boot.test.ts": [
        "a refused package leaves Studio running without its engines, named once by code",
        "an unreadable lock exits 1 with a named line",
        "an unset directory admits nothing and boots",
        "a package whose entry throws at import is refused with its code, its cause logged on the same line call and out of the sentence",
        "an import that settles after its deadline is logged once by its package and never registered",
        "a package a set rule refuses is absent from the loader's registry, which names exactly the packages the catalog serves",
        "the boot's validator is compiled once from the SDK's schema module, whose digest is the SDK's",
        "admission runs once per process: a second call reads nothing and keeps the installed catalog",
        "each package is admitted under the 10 s import deadline, in lock order, one after another",
        "boot admits the bundled directory's packages before the operator's, and refuses an operator package serving a bundled package's engine",
        "a bundled providers lock refused as a whole exits 1 with a line naming the bundled lock",
        "a set rule refuses every claimant across both directories, a bundled package included",
      ],
      "tests/unit/lib/provider-host/providers-dir.test.ts": [
        "the bundled providers directory is read from LIBREDB_BUNDLED_PROVIDERS_DIR alone, once per process",
      ],
      "tests/unit/instrumentation.test.ts": [
        "register() admits providers once, after the host core and before governance and the samples",
        "a boot a check refuses admits no provider",
        "a providers lock that cannot be read stops register before governance, the banner and the samples",
      ],
      "tests/unit/provider-sdk/manifest-types.test.ts": [
        "the schema text module is the schema's bytes, line for line, and its SHA-256 is MANIFEST_SCHEMA_SHA256",
      ],
    },
  },
  "C-106": {
    tests: {
      "vscode-extension/test/unit/backend-start.test.ts": [
        "the backend admits its bundled packages before it serves, and serves their engines",
      ],
      "vscode-extension/test/integration/planted-package.test.ts": [
        "a planted package in the backend's bundled directory is admitted, listed, opened and queried",
      ],
      "tests/components/SchemaDiff.test.tsx": ["a package engine's migration is generated from its served entry"],
      "tests/unit/lib/query-generators-from-entry.test.ts": ["an entry with no generator offers none, by name"],
      "tests/unit/lib/export/result-export.test.ts": [
        "an engine whose entry states no SQL writing writes every format but SQL, and refuses the SQL forms by name",
      ],
      "tests/hooks/use-tab-manager.test.ts": [
        "an engine whose SQL forms Studio does not run opens no tab, and says why",
      ],
      "tests/components/object-tree/row-menu.test.tsx": [
        "Generate Query and Generate Count Query are drawn disabled with Studio's sentence where the engine's statements are refused",
      ],
      "tests/components/schema-explorer/TableItem.test.tsx": [
        "the mobile menu draws the refused generators disabled with the sentence (%s)",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "an admitted engine is a known type to the server and its connection fields come from its declaration",
        "the library's DatabaseType guard is unchanged",
        "a refused package's engine is unavailable naming every code that refused it, and a bundled id stays bundled",
        "a type a client sends that is an Object.prototype key is unknown, never an inherited member",
        "the catalog composes once: a second install is refused by name, and nothing installed answers the bundled catalog",
        "the composed catalog holds no engine knowledge the declaration did not state: only its SQL writing in shared names, no grammar or generator row, and its connection form, connection string and migration DDL only as its declared client facts",
        "a package naming shared blocks gets their composed SQL writing",
        "composing a set that still conflicts, or an engine both served and unavailable, is a host defect",
        "a field rule naming a check refuses a value with core's sentence naming the field, and passes an empty field",
        "a fence alias or an engine id two claimants state refuses every admitted claimant, whatever their order",
        "an engine id that is a bundled fence alias refuses the admitted claimant, so no fence tag names two engines",
        "an editor fact stated otherwise than Studio's catalog refuses the admitted claimant, and one two packages state differently refuses both",
        "a set rule refusal carries the package's name, version and rule and no value of its declaration",
        "a package whose granted statement language name a module language, a bundled language or another package holds is refused as PROVIDER_CATALOG_CONFLICT",
        "a statement language a package's row does not grant, or SQL, is no catalog conflict",
        "a package whose MCP tool name a module tool, a bundled language or another package holds is refused as PROVIDER_CATALOG_CONFLICT",
        "an MCP tool a package's row does not grant, or a language with no MCP tool, is no catalog conflict",
        "a URL form's scheme a bundled paste reader claims, as its own, as an alias or as the catch-all, refuses the package as paste-scheme",
        "a package record's grants are its register row for its name, version, digest and engine, and the restrictive value of every claim where no row exists",
      ],
      "tests/unit/lib/db/server-catalog-cross-bundle.test.ts": [
        "a catalog installed by the boot bundle is the one a route bundle reads",
      ],
      "tests/unit/lib/provider-host/boot.test.ts": [
        "the VS Code backend's boot admits Studio's bundled providers directory alone, and reads no operator directory",
        "packages the catalog's set rules refuse are logged with PROVIDER_CATALOG_CONFLICT and serve none of their engines",
        "packages granted one statement language name are logged with PROVIDER_CATALOG_CONFLICT and none is admitted",
        "packages granted languages of one MCP tool name, or of a module language's tool, are logged with PROVIDER_CATALOG_CONFLICT and none is admitted",
      ],
      "tests/unit/mcp/statement-arms.test.ts": [
        "the module languages' MCP tools boot hands the set rules are the tools the facet registry composes for them",
      ],
      "tests/unit/db/claim-grants.test.ts": [
        "an admitted package with no grant record reads every claim at its restrictive value",
      ],
      "tests/unit/lib/catalog/library-catalog.test.ts": [
        "the library composes the bundled catalog",
        "the library's catalog holds the listed packages' engines as declared data, equal to a server bundling the same packages",
        "only src/workspace and src/exports import the library's catalog",
      ],
      "tests/unit/lib/db/library-admission.test.ts": [
        "the library admits its bundled packages on the first open of one of their engines, and never before",
        "a library bundled providers lock refused as a whole is thrown by name, and leaves no boot begun or unfinished",
        "a bundled engine's open beside an admission in flight reads the enabled set the admission leaves, never a pending boot",
      ],
      "tests/unit/lib/provider-host/session-backed-provider.test.ts": [
        "a package engine's provider reaches the host core call of each member: its statement, its tree with counts and descriptions, its source, its key scan, its health, each panel and its maintenance",
      ],
    },
  },
  "C-107": {
    tests: {
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine offers the editor statement exactly where its execute serves the editor's session",
      ],
      "tests/unit/lib/api/editor-provider.test.ts": [
        "refuses an editor statement on a record that offers none, before every field, by name and not-sent",
      ],
      "tests/api/db/keys-scan-package-engine.test.ts": [
        "a package engine that offers the key scan is walked, and one that does not is refused before any open",
      ],
      "tests/integration/mcp/run-statement-package-engine.test.ts": [
        "a one-session package engine whose execute serves only the read-only statement session answers its language's tool through a read-only statement session beside its editor's",
        "a package engine's statement is served by its language's tool through its read-only statement session",
      ],
      "tests/api/db/rest-package-engine.test.ts": [
        "the transaction route refuses every action on an engine whose execute serves only the read-only session, by name, not-sent, before any open",
        "the multi-query route refuses a script on an engine whose execute serves only the read-only session, by name, not-sent, before any open",
        "cancel runs on a package engine's session through the console's cancel",
        "a transaction runs on a package engine's session through the console's transaction calls",
        "a script inside a package engine's transaction runs each unit through the host core's execute",
        "the transaction route refuses a catalog and an unbounded page a package engine's record does not offer, by name, not-sent, before any open",
        "a multi-statement script runs on a package engine's session",
        "the multi-query route refuses an engine stating no SQL text, a catalog and an unbounded page its record does not offer, by name, not-sent, before any open",
        "cancel, disconnect, a transaction and a multi-statement script run on a package engine's session",
        "under governance a package engine's transaction is rolled back through its own session when its owner's credential changed",
        "disconnect removes every cache entry of a package engine's record, and no other record's",
        "under governance a second user's cancel opens that user's own session and cancels nothing of the first's, and a disconnect closes the caller's sessions only",
        "the profile route refuses a package engine by the record's offer, and the statement analysis an engine that states no SQL text, by name",
        "provider-meta answers a package engine from its record",
        "provider-meta refuses a package engine's connection that core's open check refuses, by name, before anything is answered",
      ],
      "tests/api/db/statement-analyze-package-engine.test.ts": [
        "the statement analysis answers a package engine from its record: the statement at the cursor under its declared grammar, the gate's verdict under its grants, and nothing opened",
        "the statement analysis refuses a package engine's connection that core's open check refuses, by name, before anything is analysed",
      ],
      "tests/api/db/monitoring-package-engine.test.ts": [
        "monitoring, health, pool statistics, maintenance and its preview answer a package engine through its package, each refused by the session's offer where it offers none",
        "the maintenance routes refuse a package engine by the record's or the session's offer, by name, not-sent, and never answer 501",
        "fleet health reads a package engine's health",
        "the monitoring, health and pool statistics routes refuse a package engine by the record's or the session's offer, by name, not-sent, and never answer 501",
      ],
      "tests/api/db/objects-source-package-engine.test.ts": [
        "the source route answers a package engine's source through its package",
        "a package engine whose session does not offer objects.source is refused by the record's offer, by name",
      ],
      "tests/api/db/objects/package-engine-tree.test.ts": [
        "each tree route answers a package engine's tree through its package",
        "a package engine whose session does not offer objects.tree is refused by the session's offer, not 501",
        "the edit plan, the edit apply and the key scan refuse a package engine by the record's offer before any open",
      ],
      "tests/unit/seed/resolve-connection-package-engines.test.ts": [
        "an inline connection or a seed of a refused package's engine is refused as PROVIDER_UNAVAILABLE naming the code",
        "an admitted engine's connection, inline or seed, resolves with its record through the served resolve every request that names a connection reads, and a bundled engine's with its legacy record",
        "resolveServedConnection answers a package engine's connection with the record the server catalog answers, by reference",
        "the served resolve is the one resolve the module exports",
      ],
      "tests/api/db/test-connection-package-engine.test.ts": [
        "Test Connection opens an admitted engine's session through its package, reads its health and closes it",
        "Test Connection answers PROVIDER_UNAVAILABLE naming the refusal code for a refused package's engine",
        "Test Connection runs one test for a legacy and a package engine, told apart only by the record's offers",
      ],
      "tests/isolated/factory-package-engines.test.ts": [
        "a package engine's record keys its editor session by the frame editorCacheKey answers",
        "an engine whose package was refused answers PROVIDER_UNAVAILABLE naming the refusal at each factory entry point, before any cache, tunnel or build",
        "an admitted package's engine is refused at each factory entry point that answers a legacy provider, its session opening through the factory's editor session",
      ],
      "tests/unit/lib/provider-host/session-backed-provider.test.ts": [
        "a package offering console.cancel is cancelled from the library: cancelQuery sends its cancel the run id query sent, and supportsQueryCancel answers as getCapabilities does",
      ],
      "tests/unit/lib/api/error-body.test.ts": [
        "PROVIDER_UNAVAILABLE answers 503 naming the codes and the quoted type, PACKAGE_ENGINE_UNSUPPORTED answers 501",
      ],
      "tests/unit/mcp/availability.test.ts": [
        "answers the server catalog's refusal for an engine only a refused package names, and the exposure sentence for an admitted one no row offers to MCP",
        "a package engine's connection is available, refused by tool by its grants where no row exists",
      ],
      "tests/unit/mcp/statement-arms.test.ts": [
        "lists a refused package's engine with the server catalog's refusal and an admitted one with the exposure refusal, its type as written and no read tool, reading no per-engine fact",
      ],
      "tests/integration/mcp/context.test.ts": [
        "both open checks refuse a refused package's engine as PROVIDER_UNAVAILABLE naming the code, and read an admitted one's grants from its record",
        "both open checks open a package engine's connection through its package",
      ],
      "tests/integration/mcp/inspect-schema-package-engine.test.ts": [
        "inspect_schema reads a package engine's tables on its package's read-only metadata session, reading what the package answers there",
      ],
      "tests/integration/mcp/unavailable-seed.test.ts": [
        "list_connections lists it with the exposure refusal",
        "inspect_schema and every statement tool answer that refusal and acquire nothing",
      ],
      "tests/integration/seed/seed-pipeline.test.ts": [
        "a package engine's seed whose package was refused at boot is listed unavailable and refused as PROVIDER_UNAVAILABLE",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "an engine whose execute serves only the read-only session refuses an editor statement before any open",
        "a query on an admitted engine answers the package's rows through the host core",
        "the query route runs one gate and one run for a legacy and a package engine, told apart only by the record's offers",
        "a refused package's engine and an unknown type answer as the server catalog answers them",
        "explain, database, catalog and unlimited are refused by name before any open",
      ],
      "tests/api/agent/classify.test.ts": ["classify answers a package engine's connection"],
      "tests/api/agent/runs.test.ts": [
        "a run on a package engine with no register row plans, and its execution is refused as not reviewed, by name",
        "a run on a package engine granted its own declared language opens its investigation in agent mode where its package honours readOnly, persisting the language",
      ],
      "tests/isolated/agent-package-engine-drive.test.ts": [
        "a plan-mode run on a package engine is driven from its ledger through the served resolve, and grounds on its package's read-only metadata session, reading what the package answers there",
        "the operations workflow reads a package engine's granted readings on its package's read-only metadata session, and refuses every other by name",
        "an agent-mode run in a package's own declared language is driven from its ledger, grounds and sends its statements through the package's read-only statement session",
      ],
      "tests/api/db/provider-meta.test.ts": [
        "a package engine's declared labels are answered, and none where it declares none",
      ],
    },
  },
  "C-109": {
    tests: {
      "tests/isolated/factory-package-engines.test.ts": [
        "a package engine's metadata session opens with a pool of at most two that opens none until asked, shared and owned, and a one-session package reads on its editor session",
        "a package engine granted a local file is refused a reserved path before its open, by each of core's sentences",
      ],
      "tests/isolated/factory-package-read-only-session.test.ts": [
        "a package's read-only statement session opens through its package under the read-only statement policy, once per package and frame, beside the editor's session",
        "a package engine the factory opens no read-only statement session for is refused by name before its package opens, in the gates' order",
        "a package's read-only statement session opens with the agent credential its grant's form takes",
        "a connection string beside an agent credential is refused for a package record, not-sent",
        "an agent credential half a package engine's declaration names no field for is refused by name, never dropped",
        "both read-only sessions of a connection through an SSH tunnel open at the tunnel's local end as the agent credential",
        "a required secret left blank beside an agent credential opens both read-only sessions as the agent, and the editor's session is refused",
        "a package engine granted a local file is refused a reserved path before its open, by each of core's sentences",
      ],
      "tests/security/package-local-file.test.ts": [
        "only the one open function's package arm builds a package's open context, and only the contract session calls a package's open",
        "a package engine's file connection is refused Studio's storage file at the route, not-sent, before its open",
        "a refusal of a package engine's file names its rule and never the path: no answer and no log line holds it",
      ],
      "tests/unit/lib/provider-host/session-backed-provider.test.ts": [
        "a package engine granted a local file is refused a reserved path at connect, not-sent, before its package's open is called",
      ],
      "vscode-extension/test/unit/backend-handlers.test.ts": [
        "connection/open and connection/test refuse a package engine's reserved path before its package's open is called",
      ],
      "tests/security/seed-agent-credential-leak.test.ts": [
        "a package engine's seed agent secret reaches its package's two read-only sessions, and no managed list, MCP answer, log line or audit event",
      ],
      "tests/unit/lib/agent/declared-language-drive.test.ts": [
        "a package's own language, granted by its row, is composed from the installed catalog and drives a run with no composer change",
      ],
      "tests/isolated/editor-cache-package-engines.test.ts": [
        "an engine an admitted package serves opens through the package's open with core's context, and no legacy class is built",
        "each open check refuses before the package's open is called and before any file is read",
        "a refinement the host refuses fails the open as the package's defect, and Test Connection's one open is never cached",
        "every call of a package session is handed core's egress service built from the process's decision",
      ],
      "tests/unit/lib/provider-host/open-context.test.ts": [
        "the open context carries the deadline, the connect budget and only the fields the declaration admits",
        "a field value outside the contract's value forms is refused by field, never by value",
        "tls is the connection's ssl only for a mode the declaration lists, and refused by name otherwise",
        "trust material is read only for a declaration that reads it, and egress is core's decision",
        "the environment reader answers a declared name from the process and refuses any other by name, never reading it",
        "the pool is core's default for a shared session and the owner's share for an owned one",
        "the pool is the metadata session's smaller pool when the open asks for it, shared and owned",
        "the policy is read-only where the caller's execution context asks for readOnly, and a read-only statement session's exactly where it asks for both readOnly and sendsStatements",
        "the open context carries the seed's id exactly where the connection is the operator's seed of that id",
        "the open context carries a socket egress service built from the process's egress decision, which refuses as core's not-sent configuration error",
        "a tunnelled package open is handed the local end and the far end, never the record's address as the far end",
        "a record granted a local file is handed the file core admitted, as an absolute path or the in-memory name, and a record not granted one is handed none",
      ],
      "tests/isolated/open-engine.test.ts": [
        "a package record's opened session carries the socket egress service its open was handed, and openedSession keeps it",
      ],
      "tests/security/package-egress-dial.test.ts": [
        "a package's dial through the egress service is refused for a private address under the flag, and for a link-local address always",
        "a refusal of the egress service reaches the client as core's configuration error, not-sent, in core's sentence, whatever the package's grant",
      ],
      "tests/integration/seed/seed-pipeline.test.ts": [
        "a package engine's seed lists, resolves and opens through its package",
      ],
      "tests/unit/lib/provider-host/core/contract-session.test.ts": [
        "a refinement narrows the calls and the maintenance; a widening one is refused and the handle is closed under a cleanup context",
        "an open answer with no handle throws by name, and one that arrives after the stop is closed once and never answered",
        "a close of a handle Studio does not admit that fails or is cut reaches the late port, and the open still answers",
        "an open refused at its start calls nothing",
        "a cleanup close of a handle Studio does not admit, and a teardown, are handed the socket egress service of the session's open",
      ],
      "tests/api/db/test-connection-package-engine.test.ts": [
        "the open checks refuse before the budget starts",
        "Test Connection opens a granted package engine through its tunnel and closes it",
      ],
      "tests/unit/lib/db/open-check.test.ts": [
        "a package's host and port are checked before its open, by name and not-sent",
        "a package engine whose declaration offers a tunnel and whose grant leaves it offered is not refused for a tunnel that is on",
      ],
      "tests/security/provider-tunnel-decisions.test.ts": [
        "a package engine's tunnel is opened, keyed, released and closed by core as a legacy engine's is",
        "a tunnelled package's dial through the egress service meets the egress rule at the local forward exactly as a tunnelled legacy socket dialer's",
      ],
    },
  },
  "C-111": {
    tests: {
      "tests/unit/lib/provider-host/core/objects.test.ts": [
        "a package session's key scan is called only with a request its shape admits",
      ],
      "tests/api/db/rest-package-engine.test.ts": [
        "cancel runs on a package engine's session through the console's cancel",
        "a transaction runs on a package engine's session through the console's transaction calls",
        "a package engine whose session does not offer console.transaction answers the transaction route's one refusal, calling nothing",
        "cancel, disconnect, a transaction and a multi-statement script run on a package engine's session",
      ],
      "tests/unit/lib/api/editor-query.test.ts": [
        "the cancel runs on any session its target states, a package's and the bridge's alike, and one that does not offer console.cancel is answered not offered without a call",
      ],
      "tests/unit/lib/api/editor-script.test.ts": [
        "each unit of a script on a package entry's console target is one host core execute on the session itself with the request's run id and scope, counted on the entry, and the scope is ended once through the session's console.endScope under its declared environment",
      ],
      "tests/unit/lib/api/session-target.test.ts": [
        "a provider's console target is one bridged session with no environment and no marks, and an entry's is its session by form, the package's counting each call on the entry",
        "a package entry's console target runs each unit of a script on its session, every row for a unit but the last and the request's limit for the last, its warnings answered by the record's grant of its own words",
      ],
      "tests/api/db/monitoring-package-engine.test.ts": [
        "the monitoring, health and pool statistics routes refuse a package engine by the record's or the session's offer, by name, not-sent, and never answer 501",
        "the maintenance routes refuse a package engine by the record's or the session's offer, by name, not-sent, and never answer 501",
        "a maintenance run a package engine's session refuses before the call answers Studio's not-sent error, logged as Studio's own, with no audit row",
      ],
      "tests/unit/lib/api/object-tree.test.ts": [
        "the tree facades read any session the target states, a package's and the bridge's alike, under its environment and timeout, counting each read on the entry",
        "a target whose session does not offer objects.tree is refused when the facade is built, before any read",
      ],
      "tests/unit/lib/api/provider-monitoring.test.ts": [
        "the monitoring facades read any session the target states, a package's and the bridge's alike, under its environment and timeout, counting each call on the entry",
        "a target whose session does not offer monitoring.panel is refused the dashboard by name before any call, not-sent, while its health is still read",
      ],
      "tests/unit/lib/api/provider-maintenance.test.ts": [
        "the maintenance facade reads any session the target states, a package's and the bridge's alike, under its environment and timeout, counting each call on the entry, its maintenance read when the call is made",
      ],
      "tests/unit/db/engine-facets/maintenance.test.ts": [
        "both refusals are not-sent, for a legacy record and a package's alike, since neither is raised after a call",
      ],
      "tests/api/db/objects/package-engine-tree.test.ts": [
        "a package engine whose session does not offer objects.tree is refused by the session's offer, not 501",
      ],
      "tests/unit/db/record-capabilities.test.ts": [
        "a package engine's cancel, transaction and object tree offers are its session's declared calls",
      ],
      "tests/api/db/objects-source-package-engine.test.ts": [
        "a refinement that withdraws objects.source is refused after the open by the session's offer, not-sent, and the package is not called",
      ],
      "tests/unit/lib/provider-host/core/contract-session.test.ts": [
        "an open answer becomes a session whose members are exactly the calls it offers, each calling the package with its handle first",
        "the host core's execute, cancel, endScope, tree, source, panel, pool statistics and health run on the session unchanged",
      ],
      "tests/isolated/editor-cache-package-engines.test.ts": [
        "a call the package does not offer is refused before the call",
        "a console execute on a package session answers the package's rows through the host core",
      ],
      "tests/unit/lib/provider-host/access.test.ts": [
        "a refused offset of a session that refuses it is Studio's own offset refusal, not-sent",
        "refused params of a session that refuses them are FacetNotOfferedError, not-sent",
        "a facet the session does not offer is FacetNotOfferedError naming the call, not-sent",
        "a statement sent inside a transaction to a session that does not offer console.transaction is FacetNotOfferedError naming console.transaction, not-sent",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "bound params and an offset the package does not honour are refused before the call, not-sent",
        "a query whose caller leaves sends the package's cancel through the host core",
      ],
    },
  },
  "C-112": {
    tests: {
      "tests/api/db/keys-scan-package-engine.test.ts": [
        "a package's page is checked, and its sentences reach the client as its record grants them",
        "a package's own key scan error is answered as Studio's sentence naming its code where no row grants its words, through core's scrub where one does, and logged once",
      ],
      "tests/integration/mcp/run-statement-package-engine.test.ts": [
        "a package's open or execute failure is answered by its grant and logged once",
        "a package's read-only answer outside its declared metadata-only columns is answered as the package's defect naming the rule, and logged naming where, never the value",
      ],
      "tests/api/db/rest-package-engine.test.ts": [
        "the cancel route answers a package's open failure as not-sent, its cancel failure by its grant, and a malformed cancel answer as the package's defect",
        "the transaction route answers a package's open failure as not-sent, its transaction and statement failures by its grant, logged once, and a malformed transaction answer as the package's defect",
        "the multi-query route answers a package's open failure as not-sent, a unit's failure by its grant inside the script's answer, logged once, and a malformed end of scope answer as the package's defect",
      ],
      "tests/api/db/monitoring-package-engine.test.ts": [
        "a package's open failure and each monitoring read's failure answer the one answer, code-only and granted, logged once, and a malformed answer answers the package's defect",
        "a package's open failure and each maintenance call's failure answer the one answer, code-only and granted, logged once, and the run's and the preview's sentences reach the client as Studio's sentence where no row grants the words",
        "a package's table count sentence reaches the client as Studio's sentence where no row grants its words, logged once, and through core's scrub where one does",
      ],
      "tests/unit/db/operations/provider-text.test.ts": [
        "a key page's skipped and read outcome sentences are answered as the record grants the engine's words",
        "a tree answer's sentence is scrubbed where the record grants its words and Studio's sentence where it does not, logged once",
        "a maintenance run's message and a preview's summary, refusal and note are scrubbed where the record grants its words and Studio's sentence where it does not, logged once, and every legacy record grants its words scrubbed",
        "scrubMonitoringData reads the overview's table count sentence and the cache advice under the record's grant: Studio's sentence where it grants none, logged once each, through core's scrub where it does, and a panel error through core's scrub on either grant",
        "a source document's sentences are scrubbed where the record grants its words and Studio's sentence where it does not, Studio's own bound sentence kept, logged once",
      ],
      "tests/api/db/objects-source-package-engine.test.ts": [
        "a code-only package's sentences in a source document reach the client as Studio's sentence, and a granted one's through core's scrub, Studio's own bound sentence kept",
        "the source route answers a package's open failure as not-sent, a malformed source answer as the package's defect and the package's own error as a source read, never as a tree read",
      ],
      "tests/api/db/objects/package-engine-tree.test.ts": [
        "a code-only package's sentences in a tree answer reach the client as Studio's sentence, and a granted one's through core's scrub",
        "a tree route answers a package's open failure as not-sent and a malformed tree answer as the package's defect",
      ],
      "packages/provider-sdk/tests/calls/answers.test.ts": [
        "an execute answer's result list, first row count, execution time, warning list or warning outside the SDK's types is refused as execute-answer-unreadable at its pointer, a getter never called",
        "an execute answer's refusal sentence names the pointer and the key, never a value",
        "an optional execute answer member present with no value reads as absent, as it does in a tree answer",
        "an execute answer whose reading throws is refused at the pointer being read, and the check never throws",
        "an execute answer list longer than its bound is refused at the list before any item is read, and its first hole is refused once and ends it",
        "a monitoring panel answer outside its panel's form, or a list past the request's limit, is refused as panel-answer-unreadable at its pointer, a key it cannot have named and no value carried",
        "a pool statistics or health answer outside the SDK's types is refused by its rule at its pointer, a count held to a safe integer",
        "a maintenance run answer whose rows have no fields, a key outside them or a value outside the value codec, and a preview outside its form, are refused by their rules",
        "a getter in any of the five answers is refused and never called, an optional member present with no value reads as absent, and an inherited key name does not throw",
        "a cancel answer that is not a plain record of one boolean cancelled is refused as cancel-answer-unreadable at its pointer, a getter never called",
        "an end of scope answer whose openTransaction is outside none and rolled-back, or that holds another key, is refused as end-scope-answer-unreadable, no value named",
        "a well-formed cancel and end of scope answer pass, and a reading that throws is refused, never thrown",
      ],
      "packages/provider-sdk/tests/calls/answer-bounds.test.ts": [
        "a list within its bound whose every item is a hole is refused at its first hole alone, in a bounded child",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served execute answer outside the SDK's types is refused on the host side with the core's refusals, and its sources are closed",
        "a served panel, pool statistics, health, maintenance run or preview answer outside the SDK's types is refused on the host side with the core's refusals",
        "a served cancel or end of scope answer outside its form is refused at its frame, and the core's check refuses the same answer",
      ],
      "tests/unit/lib/provider-host/core/console.test.ts": [
        "a malformed execution time, row count or warning list is refused at the core as the package's defect",
        "a refused execute answer closes every source once and pulls none, and a page record carries the checked members, its warnings a fresh frozen list",
        "closing a refused answer never throws past the refused record: an element that is no object or an accessor is never read or closed",
        "a malformed cancel answer is refused at the core as the package's defect, and the cancel a stopped run sends is not read",
        "a package's read-only answer is held to its declared metadata-only columns and kinds, and refused whole otherwise",
      ],
      "tests/unit/lib/provider-host/core/console-scope.test.ts": [
        "a malformed end of scope answer is refused at the core as the package's defect, and a well-formed one answers its outcome",
      ],
      "tests/unit/lib/provider-host/core/objects.test.ts": [
        "a malformed tree answer is refused at the core as the package's defect",
      ],
      "tests/unit/lib/provider-host/core/monitoring.test.ts": [
        "a malformed panel, pool statistics or health answer is refused at the core after the call, for a package's session and a bridged one alike",
      ],
      "tests/unit/lib/provider-host/core/maintenance.test.ts": [
        "a malformed maintenance run or preview answer is refused at the core after the call",
      ],
      "tests/unit/lib/api/provider-maintenance.test.ts": [
        "a run or a preview whose answer the core refused is thrown as a defect of Studio's bridge, never answered as a run not sent",
        "a package's failure of a maintenance run or preview reaches the caller as packageFailureAnswer answers it, a run whose answer the core refused thrown as the package's defect, and a legacy record's failure as the same object",
      ],
      "tests/unit/lib/api/provider-monitoring.test.ts": [
        "a package's failure of a panel, pool statistics or health read reaches the caller as packageFailureAnswer answers it, a dashboard's failed panel holding Studio's sentence where the package's words are code-only, and a legacy record's failure as the same object",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "a package's error answers Studio's sentence naming its code, and its words go to the log only",
        "a package's warnings reach the client only as Studio's sentence with their count, each logged once through core's scrub",
        "a package's warnings of another shape than the contract's are refused at the core as the package's defect, each at its pointer, their members never read or logged",
        "a package engine whose register row grants its own words answers its error through core's scrub, and one without a row answers Studio's sentence naming its code",
        "a granted package's open failure answers a not-sent ConnectionError with its scrubbed words",
        "a package's open answering a refinement it cannot have is answered as a not-sent connection error on both grants, the refusal logged as the package's",
        "a HostDefectError of what a granted package answered is logged as the package's defect",
        "a package engine whose register row grants its own words answers its warnings through core's scrub",
        "a warning outside the contract's shape is refused at the core as the package's defect on both grants, its members never answered",
        "warnings that are not a list are refused at the core as the package's defect, and the warnings a client is told of are the ones Studio walked, on both paths",
        "an execution time or a row count outside the contract's types is refused at the core as the package's defect, on both paths",
        "a malformed end of scope answer is the package's defect, never read as no open transaction",
      ],
      "tests/api/db/test-connection-package-engine.test.ts": [
        "a granted package's open failure answers a not-sent connection error with its scrubbed words, as a code-only one answers Studio's sentence",
        "a health failure answers the degraded success with Studio's sentence naming its code, and the session is still closed",
        "an open that fails answers Studio's sentence naming its code, not-sent, and a close that fails does not change the answer",
        "a host defect during a package engine's test is logged as Studio's, and the package's own error as the package's",
        "a refused health answer reads as a degraded test naming the package's defect, logged once",
        "a package engine's caution passes core's scrub of the connection",
      ],
      "tests/unit/lib/api/package-errors.test.ts": [
        "a package's cancel failure is answered by its grant, and a refused cancel or end of scope answer as the package's defect on both grants",
        "a package's transaction failure is answered by its grant, and a refused transaction answer as the package's defect on both grants",
        "packageFailureAnswer answers a legacy record's failure as raised, a Studio failure as itself, a package's host defect as its defect on both grants, and a package's open failure as a not-sent connection error by grant",
        "a package's authentication failure on open answers AUTH_ERROR not-sent, in Studio's sentence where no row grants its words",
        "the log line of a refusal of what the package answered names the package as its author, never Studio",
        "a code-only package's defect names each rule it broke once, and the close failures of a refused answer go to its one log line only, through core's scrub",
        "a granted package's refused member name reaches its client and the log only through core's scrub, on an execute and a tree read",
        "a value the package rejects with is the package's failure, whatever its message says",
        "answers nothing for no warning, and Studio's sentence naming the count for one, logged once",
        "a tree answer the core refused is the package's defect on both grants, and a package's tree error is answered by its grant",
        "a health, panel, pool statistics, run or preview answer the core refused is the package's defect on both grants, and a package's own error of each is answered by its grant",
      ],
    },
  },
  "C-114": {
    tests: {
      "tests/unit/lib/provider-host/admission.test.ts": [
        "a .node file in the artifact is refused as PROVIDER_NATIVE_UNSUPPORTED",
      ],
      "tests/unit/lib/provider-host/provider-closure.test.ts": [
        "every bare specifier, named by an import or a require, is outside whatever node_modules folder the package holds",
        "a name only Bun treats as a built-in is outside the closure under every runtime",
        "the built-in list is Node.js's, the same under Node.js and Bun",
      ],
      "tests/unit/scripts/providers-pack.test.ts": [
        "an output that imports a bare name, holds a native addon or a TypeScript file is refused by name, writing nothing",
        "an output that calls createRequire is refused by name",
        "an output that reads require other than to call it with a string, or calls import() or require() with anything but a string, is refused by name",
        "the pack step and the lock command read one runtime-load rule",
      ],
      "tests/unit/scripts/providers-lock.test.ts": [
        "a package whose module names createRequire is refused by module, line and form, writing nothing",
        "a module calling a member named require or a computed import() is refused the same way",
        "one refused package leaves the whole lock unwritten",
        "the lock's rule judges a module of 200,000 runtime loads within its time",
      ],
      "tests/unit/scripts/build-lock-module.test.ts": [
        "the built module refuses a package by the C-114 rule under Node.js",
      ],
      "tests/unit/scripts/providers-key.test.ts": [
        "the key command refuses a directory the lock refuses and a manifest the validator refuses, writing nothing to standard output",
      ],
      "tests/unit/check-lib-lock.test.ts": [
        "the packed package's providers lock writes a lock Studio's reader admits, with no checkout and no download",
      ],
    },
  },
  "C-115": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "objects that leave out source are refused as missing-key, and a source offer outside the vocabulary as value-not-allowed",
        "a package that offers objects.source states an object model, and each kind's source language and source edits agree with its source",
        "a kind with source in a package that does not offer objects.source is refused at its hasSource",
      ],
      "packages/provider-sdk/tests/calls/vocabulary.test.ts": ["the objects facets are the schema's"],
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "the objects source facet is declared and implemented both ways, like the tree",
      ],
      "packages/provider-sdk/tests/calls/refinement.test.ts": [
        "a refinement may withdraw objects.source, and never offer it where the manifest does not",
      ],
      "packages/provider-sdk/tests/calls/request.test.ts": [
        "a source request naming a kind the object model does not state or states without source, a path of no segment, or a path deeper than the model admits for its kind is refused at its pointer, and an empty segment is a name",
      ],
      "packages/provider-sdk/tests/calls/answers.test.ts": [
        "a source answer outside the SDK's closed form is refused as source-answer-unreadable at its pointer, a key it cannot have named and no value carried",
        "a source answer naming another path or kind than its request, no part, more parts than the SDK's bound, an empty text or a sentence past the character bound is refused, and a text past the bound is not",
        "a getter in a source answer is refused and never called, an optional member present with no value reads as absent, and a well-formed answer of each part form passes",
      ],
      "packages/provider-sdk/tests/calls/source.test.ts": [
        "a source document holds at most eight parts, and a part's text or a sentence at most a million UTF-16 code units",
        "applySourceBound cuts a text at the bound, drops a surrogate pair whole and marks only a text it cut",
        "boundSourceAnswer cuts each readable part past the character bound and joins a provider's own reason, and leaves every other part as answered",
        "boundSourceAnswer reads a part's form as checkSourceAnswer does and drops each member it holds with no value, so a readable part with an own undefined sentence is cut",
      ],
      "packages/provider-sdk/tests/testing/frames.test.ts": [
        "a source request and a source answer cross as their closed shapes, each part one of its three forms",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served source call is refused before any frame where the session does not offer it or the model does not admit the request, crosses its request and answer as frames, and a malformed answer is refused on the host side with the core's refusals",
      ],
      "tests/unit/lib/provider-host/core/contract-session.test.ts": [
        "a package session that offers objects.source binds it with its handle first and states its declaration's object model",
      ],
      "tests/unit/provider-sdk/call-surface-parity.test.ts": ["the object source document is Studio's own shape"],
      "tests/unit/db/object-kinds.test.ts": [
        "object-kinds states no source bound, reason or bound helper, so every reader imports the SDK's",
      ],
      "tests/unit/lib/provider-host/core/objects.test.ts": [
        "the source call runs only where the session offers objects.source, under the call's deadline",
        "a source call naming a kind the model does not state or states without source, or a path the model does not admit, is refused as a record before the call, and the provider is never called",
        "a session that offers objects.source and states no object model or holds no source function is a host defect, named",
        "a source call answers the provider's document cut by the SDK's bound helper, a new document with the request and context frozen, and a part with its own undefined unavailable read as the check read it",
        "a malformed source answer is refused at the core as source-answer-unreadable at its pointer, and the provider's error reaches the caller as the same object",
        "a source call the caller stops waiting for answers a stop at once, its later failure reaches the late handler once, and a later answer is dropped",
      ],
      "tests/unit/lib/provider-host/legacy-bridge.test.ts": [
        "a bridged session offers objects.source exactly where the provider defines readObjectSource, and its source call reads the method with the provider as receiver, a fresh path and the source bound",
      ],
      "tests/unit/db/object-model-declarations.test.ts": [
        "each shipped provider's bridged session offers objects.source exactly where it defines readObjectSource, under each connection variant",
      ],
      "tests/unit/lib/provider-host/access.test.ts": [
        "a source request refused by the object model is Studio's model refusal, not-sent, in Studio's words",
      ],
      "packages/provider-mqtt/tests/unit/source.test.ts": [
        "an empty or blank payload is answered as the engine's statement, never an empty part, and its document passes the served source call's checks",
      ],
      "tests/unit/db/netconf/provider.test.ts": [
        "a key read the device answers with no data is the engine's statement, never an empty part, through the host core's source call",
      ],
      "tests/api/db/objects-source-package-engine.test.ts": [
        "the source route answers a package engine's source through its package",
      ],
      "tests/api/db-objects.test.ts": [
        "a source path deeper than the connection's object model admits is refused before any provider call, outcome not-sent, in Studio's words",
        "a readable part with its own undefined unavailable, a text past the bound and a provider truncation sentence holding the connection's secret is cut, marked and scrubbed through the host core",
      ],
    },
    schema: ["/$defs/objectsCalls/properties/source"],
  },
  "C-117": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an engine states its key scan's shape exactly where its package offers objects.keyScan, and leaving both out is admitted",
      ],
      "packages/provider-sdk/tests/calls/request.test.ts": ["a key scan request is checked against its declared shape"],
      "packages/provider-sdk/tests/calls/answers.test.ts": ["a key scan page is checked against its declared shape"],
      "packages/provider-sdk/tests/calls/define-provider.test.ts": [
        "objects.keyScan left out of a manifest's calls is not offered, and where offered its function is required",
      ],
      "packages/provider-sdk/tests/calls/refinement.test.ts": [
        "a refinement may withdraw objects.keyScan and never widen a manifest that leaves it out",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "a served key scan crosses its request and answer as frames, held to the session's offer and its engine's shape",
      ],
      "tests/unit/lib/provider-host/core/objects.test.ts": [
        "a package session's key scan is called only with a request its shape admits",
        "a package session's key scan page is refused for what it answered, and a stopped call settles once",
      ],
      "tests/api/db/keys-scan-package-engine.test.ts": [
        "a package engine that offers the key scan is walked, and one that does not is refused before any open",
        "a package walk's request is refused before the call by the checks a legacy walk of its shape meets",
      ],
      "tests/components/sidebar/package-engine-tree.test.tsx": [
        "a package engine that offers the key scan and no tree has the Keys panel as its sidebar",
      ],
    },
    schema: ["/$defs/keyScanShape", "/$defs/objectsCalls/properties/keyScan", "/$defs/objectModel/properties/keyScan"],
  },
  "C-118": {
    tests: {
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "an execute may state the statement sessions it serves, listing readOnly exactly where it honours readOnly, and leaving it out serves both",
      ],
      "packages/provider-sdk/tests/calls/refinement.test.ts": [
        "a session's calls carry the statement sessions the manifest states, which no refinement names",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine offers the editor statement exactly where its execute serves the editor's session",
      ],
      "tests/isolated/factory-package-read-only-session.test.ts": [
        "a one-session package engine's read-only statement session opens through its package beside its editor's session, as a legacy engine's agent profile opens its own",
      ],
      "tests/unit/mcp/served-engines.test.ts": [
        "a package engine whose row grants one session is served by its language's tool, as every legacy one-session engine granted the same claims is",
      ],
      "tests/integration/mcp/run-statement-package-engine.test.ts": [
        "a one-session package engine whose execute serves only the read-only statement session answers its language's tool through a read-only statement session beside its editor's",
      ],
      "tests/isolated/agent-package-engine-drive.test.ts": [
        "an agent-mode run on a one-session package engine grounds and sends its statements through a read-only statement session beside its editor's, as a legacy one-session engine's run opens its own",
      ],
      "tests/unit/lib/api/editor-provider.test.ts": [
        "refuses an editor statement on a record that offers none, before every field, by name and not-sent",
      ],
      "tests/api/db/query-package-engine.test.ts": [
        "an engine whose execute serves only the read-only session refuses an editor statement before any open",
      ],
      "tests/api/db/rest-package-engine.test.ts": [
        "the transaction route refuses every action on an engine whose execute serves only the read-only session, by name, not-sent, before any open",
        "the multi-query route refuses a script on an engine whose execute serves only the read-only session, by name, not-sent, before any open",
      ],
    },
    schema: ["/$defs/executeCall/properties/sessions", "/$defs/executeSession"],
  },
  "C-119": {
    tests: {
      "tests/components/icons/DeclaredIcon.test.tsx": [
        "a declared icon is drawn from its shapes inside Studio's own frame and stroke, equal to a legacy mark of the same shapes",
        "a key the shape form does not name never reaches the markup",
        "a filled shape that states no stroke is drawn with none",
      ],
      "packages/provider-sdk/tests/manifest/validate.test.ts": [
        "a shape may state that it is not stroked, only where it is filled",
      ],

      "tests/unit/lib/engine-presentation.test.ts": [
        "a package engine's declared icon and colour are drawn, and an engine that declares none is drawn with the neutral pair",
      ],
      "tests/api/db/provider-meta.test.ts": [
        "a package engine's declared labels are answered, and none where it declares none",
      ],
      "vscode-extension/test/unit/backend-handlers.test.ts": [
        "a package engine's open answer carries the labels its presentation declares, and null where it declares none",
      ],
      "tests/unit/lib/agent/engine-view.test.ts": [
        "a package engine's inventory noun is its presentation's entity name where it states labels, and its first relation kind's otherwise",
      ],
      "vscode-extension/test/unit/tree/engine-icons.test.ts": [
        "a bundled package's declared icon is written as its tree logo",
        "a declared shape that states no stroke is written with none in both themes",
      ],
    },
    schema: ["/$defs/presentationIcon", "/$defs/iconShape", "/$defs/iconStroke"],
  },
  "C-120": {
    tests: {
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package engine offers Test Connection's cautions exactly where its declaration states one",
      ],
      "tests/unit/lib/provider-host/core/contract-session.test.ts": [
        "an open's cautions are read by own data property and checked against its declaration, and a refused list keeps the session",
      ],
      "packages/provider-sdk/tests/calls/cautions.test.ts": [
        "an open answer's cautions name declared cautions with their declared values, and anything else is refused by rule",
      ],
      "packages/provider-sdk/tests/testing/serve.test.ts": [
        "serve carries an open answer's cautions, and refuses the ones the host would refuse, closing the session",
      ],
      "tests/api/db/test-connection-package-engine.test.ts": [
        "a package engine's declared caution named by its open is shown with its values, and an undeclared one answers Studio's did-not-finish caution",
        "a package engine's cautions are read only from the session the test opened, never from a borrowed handle",
        "a package engine that declares no caution is answered as before, whatever its open answers",
      ],
      "tests/api/db/test-connection.test.ts": ["connectWarnings() is never read on a borrowed provider"],
    },
  },
  "C-121": {
    tests: {
      "tests/unit/lib/agent/context-snapshot.test.ts": [
        "an engine whose object model states an agent walk scope of none reads nothing on either path, and is told the engine withholds its inventory",
      ],
      "tests/isolated/agent-package-engine-drive.test.ts": [
        "a run on a package engine whose object model states an agent walk scope of none grounds nothing: its package never opens, and the run is told Studio's withheld sentence and its language's ungrounded text",
      ],
    },
  },
  "C-116": {
    tests: {
      "tests/unit/lib/catalog/served-client-catalog.test.ts": [
        "a package engine's declared grammar facts are served only where its record reviews them",
        "a package manifest's grants reach no client: its served entry carries only Studio's client grants",
        "a package engine's declared presentation is served as declared, and an engine that declares none is served null",
      ],
      "tests/unit/lib/query-generators-from-entry.test.ts": [
        "every bundled engine's SQL forms from its entry are its composed row",
      ],
      "tests/unit/db/sql-writing/from-entry.test.ts": [
        "every bundled engine's SQL writing from its entry is its row of Studio's SQL writing",
      ],
      "tests/unit/db/sql-grammar/from-entry.test.ts": [
        "every bundled engine's SQL text from its entry is its row of Studio's grammar table",
      ],
      "tests/components/QueryEditor.test.tsx": [
        "a package SQL engine's tab reads its declared grammar: completion, Format and the statement at the cursor",
      ],
      "tests/api/engines.test.ts": [
        "the engine catalog answers 401 without a session",
        "it lists every served engine and every unavailable id with its codes and no package name",
        "a matching If-None-Match answers 304",
        "the body holds no register row, claim request, redaction, grammar no register row reviews, or agent, MCP or request-form text but the agent rail's posture words",
        "a served engine's entry carries its agent rail texts composed by the server",
        "each engine's granted statement language, decides-alone and SQL text reading stand beside its declared confirmation part",
      ],
      "tests/unit/db/client-engine-facts.test.ts": [
        "every legacy record's client facts equal the projection of its committed declaration",
        "each engine's client facts hold its declared migration DDL, a function as its name and a declined change as its line",
        "a package record's client facts are its declaration's projection",
        "the client facts hold no grammar, no claim request and no language part but the confirmation part",
        "an engine's served monitoring panels are the panels its session reads: a legacy engine's facets row, a package's declared panels",
      ],
      "vscode-extension/test/unit/backend/engine-catalog.test.ts": [
        "engines/list lists the backend's served engines from their records",
        "a package engine of the served catalog is listed with its declared form",
      ],
      "tests/components/sidebar/package-engine-tree.test.tsx": [
        "a package engine's objects are drawn from its session's model",
        "a package engine that offers no tree is drawn with the sentence that it lists no objects",
      ],
      "tests/unit/editor/tab-language-inputs.test.ts": [
        "a package engine's tab type, Monaco id and accent come from its catalog entry",
        "every bundled engine's editor facts from its entry equal the generated records",
      ],
      "tests/components/agent/ConsentCard.test.tsx": [
        "the consent card reads a package engine's deadline from its entry",
      ],
      "tests/components/monitoring/MonitoringDashboard.test.tsx": [
        "a connection of a served package engine is drawn with the panels its catalog entry offers",
        "a served package engine whose entry offers no panel says so and requests no monitoring data",
      ],
      "tests/components/admin/OperationsTab.test.tsx": [
        "a connection of a served package engine is drawn available, with the cards its catalog entry's panels offer",
      ],
      "tests/components/object-tree/row-menu.test.tsx": [
        "the row menu offers what the engine's catalog entry states for its dialect row",
      ],
      "tests/components/studio/bottom-panel-export-formats.test.tsx": [
        "the SQL formats follow the active engine's catalog entry",
      ],
      "tests/unit/lib/table-count.test.ts": ["a count is written only where the engine's entry offers it"],
      "tests/components/schema-explorer/SchemaExplorer.test.tsx": [
        "the published SchemaExplorer renders inside the catalog the library serves",
      ],
      "tests/unit/lib/db/server-catalog.test.ts": [
        "a package record holds its declaration's presentation frozen, and a legacy record none",
        "a record states its declaration's SQL text without the redaction: a package's from its manifest, a legacy engine's from its generated entry, and none where the declaration states none",
      ],
    },
  },
  "C-122": {
    tests: {
      "packages/provider-sdk/tests/net/request.test.ts": [
        "every socket is dialled through the lookup the call hands it, and a pooled socket is only one this session dialled",
        "a transport built with no lookup source, or one that answers neither a lookup nor null, is refused by name",
        "a refusal the lookup calls back with is the request's error by reference, and a resolver's failure is told apart",
        "a transport built without a failure factory is refused by the member it lacks",
        "a redirect, a 101 and a body past its cap are refused",
        "an https origin whose caller states no verification is refused",
        "no failure sentence carries a header value, a URL's query string or a body",
      ],
      "packages/provider-sdk/tests/net/request-runtimes.test.ts": [
        "on each runtime a refusal the lookup calls back with is the request's error by reference, and two requests cost one lookup",
        "on each runtime the resolver's own failure of a name that never resolves carries syscall getaddrinfo, and is a network failure, not the request's error by reference",
      ],
    },
  },
};

/** Each id the document no longer holds, to the tracked file whose docblock states its rule. Never reused. */
export const REMOVED_CLAUSES: Readonly<Record<string, string>> = {
  "M-15": "scripts/generate-engine-declarations.ts",
  "M-16": "tests/unit/db/engine-table-inventory.test.ts",
  "M-57": "src/lib/db/claim-grants.ts",
  "M-70": "scripts/generate-engine-catalog.ts",
  "M-71": "scripts/generate-engine-catalog.ts",
  "M-72": "src/lib/db/connection-form.ts",
  "M-74": "src/lib/db/connection-string/index.ts",
  "M-75": "src/lib/db/engine-catalog/projection.ts",
  "M-77": "src/lib/db/engine-catalog/projection.ts",
  "M-78": "src/lib/db/sql-grammar/index.ts",
  "M-79": "src/lib/db/sql-writing/index.ts",
  "M-80": "src/lib/db/migration-ddl/index.ts",
  "M-81": "src/lib/db/query-generators/index.ts",
  "M-82": "src/lib/db/claim-grants.ts",
  "M-83": "src/lib/db/claim-grants.ts",
  "S-2": "src/lib/db/sql-grammar/index.ts",
  "C-7": "src/lib/db/types.ts",
  "C-46": "tests/unit/lib/db/database-provider-members.test.ts",
  "C-48": "src/lib/provider-host/core/console.ts",
  "C-49": "src/lib/provider-host/core/turns.ts",
  "C-50": "src/lib/provider-host/legacy-bridge.ts",
  "C-51": "src/lib/provider-host/access.ts",
  "C-52": "src/lib/provider-host/core/host-core.ts",
  "C-53": "src/lib/provider-host/core/page-budget.ts",
  "C-54": "src/lib/provider-host/core/console.ts",
  "C-59": "src/lib/api/editor-transaction.ts",
  "C-64": "src/lib/provider-host/core/objects.ts",
  "C-65": "src/lib/api/object-tree.ts",
  "C-69": "src/lib/provider-host/core/maintenance.ts",
  "C-70": "src/app/api/db/maintenance/route.ts",
  "C-73": "src/lib/provider-host/core/monitoring.ts",
  "C-74": "src/lib/api/provider-monitoring.ts",
  "C-75": "src/app/api/db/health/route.ts",
  "C-76": "src/lib/api/provider-monitoring.ts",
  "C-77": "src/lib/db/factory.ts",
  "C-79": "src/lib/api/read-only-execute.ts",
  "C-80": "src/lib/api/object-tree.ts",
  "C-81": "src/lib/mcp/context.ts",
  "C-82": "src/lib/mcp/tools/inspect-schema.ts",
  "C-83": "src/app/api/db/multi-query/route.ts",
  "C-84": "src/app/api/db/transaction/route.ts",
  "C-86": "src/app/api/db/profile/route.ts",
  "C-90": "src/lib/provider-loader/index.cjs",
  "C-108": "src/lib/uncaught-exception.ts",
  "C-110": "src/lib/db/factory.ts",
  "C-113": "src/lib/api/editor-query.ts",
};
