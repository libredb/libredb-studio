// GENERATED FILE - do not edit. Run: bun run manifest:types
//
// Source: packages/provider-sdk/src/manifest/manifest.schema.json, via
// scripts/generate-manifest-types.ts. tests/unit/provider-sdk/manifest-types.test.ts fails on drift.

/** The SHA-256 of the schema file's bytes: `compileManifestValidator` refuses a schema with any other. */
export const MANIFEST_SCHEMA_SHA256 = "0a5bb872b831b9a6a02c5406a0874bff37507163167239d605cdc192a9fe6a22";

/** A provider package's manifest under provider contract 0.1 (CONTRACT.md). The package's name, version, licence, Node range and entry metadata live in its own package.json, and its publisher is computed from verified provenance, so none of them is declared here. */
export interface ProviderManifest {
  /** The identifier of this schema, for an editor that reads it; never fetched. */
  readonly $schema?: "urn:libredb:provider-manifest:0.1";
  /** The provider contract the manifest was built against, the one this schema serves. */
  readonly contract: "0.1";
  readonly runtime: Runtime;
  readonly calls: Calls;
  /** The engines the package serves, one declaration each, at most 64: a contract limit for a package that serves one provider's engines, which bounds every reading of the list. */
  readonly engines: readonly EngineDeclaration[];
  /** The products the package was measured against, one entry per product, each naming an engine the manifest declares. */
  readonly compatibility: readonly CompatibilityEntry[];
  /** Keys of the package's own, which Studio never reads. */
  readonly vendor?: Readonly<Record<string, unknown>>;
}

/** What a host reads first, before it knows which schema applies: the contract the manifest was built against, in the form MAJOR.MINOR. */
export interface Envelope {
  readonly contract: string;
  readonly [key: string]: unknown;
}

/** How the host loads the package into its own process. */
export interface Runtime {
  /** The package-relative POSIX path of the ES module whose default export the loader reads, with no dot segment. */
  readonly entry: string;
  /** The per-platform native packages the package needs, each pinned exactly. */
  readonly native?: readonly NativePackage[];
  /** The environment variables the package reads, each with the reason it reads it. */
  readonly env?: readonly EnvDeclaration[];
  readonly stateDirectory?: StateDirectory;
  readonly metadataEndpoint?: MetadataEndpoint;
}

/** The one directory every engine of the package keeps its own state in across restarts. The host resolves its root at each open, as the variable's value where it is set and absolute, refused when relative, else the name under Studio's data directory, and hands the root on the open context; it creates nothing. The host honours it only for a package Studio's own distribution ships: any other package that states it is refused at every open. */
export interface StateDirectory {
  /** One path segment of lower-case letters, digits and single hyphens, opening and closing with a letter or digit. */
  readonly name: string;
  /** The environment variable an operator sets to an absolute directory to place the root elsewhere; the manifest declares it in runtime.env. */
  readonly environment: string;
}

/** The one cloud metadata server the package's server identity asks for a token, which lives at a link-local address every other dial of the package is refused. The host hands the open a metadata egress service only where Studio's grant of the engine holds metadataEndpoint, the variable optInEnv names reads exactly true, and the connection is an operator's seed whose credential text the server side wrote; that service answers the one host this member declares, the value of the variable hostEnv names where it is set, its host part, else defaultHost, and refuses every other host. The manifest declares both variables in runtime.env. */
export interface MetadataEndpoint {
  /** The environment variable an operator sets to exactly true to let an operator-seeded connection sign in with the server's own identity. */
  readonly optInEnv: string;
  /** The environment variable an operator sets to the metadata server's host, with an optional :port and no scheme, in place of defaultHost; null where the package reads none. */
  readonly hostEnv: string | null;
  /** The metadata server's host where hostEnv is null or unset: lower-case DNS labels of letters, digits and inner hyphens, joined by dots, or an IPv4 address, with no port and no scheme. */
  readonly defaultHost: string;
}

/** A native package pinned to one version, the platforms it serves and the Node-API version it is built for. */
export interface NativePackage {
  readonly package: string;
  /** An exact version, never a range. */
  readonly version: string;
  readonly targets: readonly NativeTarget[];
  readonly nodeApi: number;
}

/** One platform, in npm's os, cpu and libc vocabulary, and the native addon the package loads on it. */
export interface NativeTarget {
  readonly os: TargetOs;
  readonly cpu: TargetCpu;
  readonly libc?: TargetLibc;
  /** The package-relative POSIX path of the target's native addon, a .node file, with no dot segment. Studio admits a .node file only in a package of its own bundled providers directory, and only one a target of its manifest names here; a build may leave out the addons of targets it does not ship. */
  readonly file: string;
  /** The package-relative POSIX paths of the shared libraries the target's addon loads from beside it, each with no dot segment, for an addon that links a library its package ships rather than one the system provides. A build that leaves out a target's addon leaves out its libraries with it. A library is no .node file: Studio judges only .node files, and admits one only as a target's file. */
  readonly libraries?: readonly string[];
}

export type TargetOs = "aix" | "darwin" | "freebsd" | "linux" | "openbsd" | "sunos" | "win32";

export type TargetCpu =
  | "arm"
  | "arm64"
  | "ia32"
  | "loong64"
  | "mips"
  | "mipsel"
  | "ppc64"
  | "riscv64"
  | "s390x"
  | "x64";

export type TargetLibc = "glibc" | "musl";

/** One environment variable the package reads, by name, and why. */
export interface EnvDeclaration {
  readonly name: string;
  readonly purpose: string;
  /** Stated where the variable's value is a filesystem path: Studio hands the package an absolute path, resolving a relative value against the directory Studio was started from where its launcher states one. Left out for a variable of any other kind. */
  readonly path?: true;
}

/** What the package's code answers beyond the mandatory calls. One implementation serves every engine the package declares, so these are facts of the package, not of an engine; every key is required, written as not-offered where the package answers nothing more, except the members added to the schema later: objects.keyScan and objects.edit, whose absence reads as not-offered, console.execute.honours, whose absence reads as no request field honoured, console.execute.sessions, whose absence reads as its description says, testConnection, whose absence reads as a check not offered, and agent, whose absence reads as no agent call offered. */
export interface Calls {
  readonly console: ConsoleCalls;
  readonly objects: ObjectsCalls;
  readonly maintenance: MaintenanceCalls;
  readonly monitoring: MonitoringCalls;
  readonly testConnection?: TestConnectionCalls;
  readonly agent?: AgentCalls;
}

/** The console's calls: execute, which every package answers, and each optional console facet, keyed by the path to its function under the implementation's console. */
export interface ConsoleCalls {
  readonly execute: ExecuteCall;
  readonly cancel: FacetOffer;
  readonly endScope: FacetOffer;
  readonly transaction: FacetOffer;
}

/** The object facets: each optional call that reads, or edits, what a connection holds, keyed by the path to its function under the implementation's objects. tree: list a connection's containers and the objects of one kind in one container, count each kind's objects in one container, and describe one object or every object of one kind in one container. source: read the source document of one object of a kind whose object model states it has source. keyScan: page a walk of the engine's key space under the shape its object model states; added to the schema later, so a package that leaves it out offers no key scan. edit: plan an edit of one editable part of one object of a kind whose object model states it accepts source edits, read the text that part holds now, and apply a plan Studio sealed; added to the schema later, so a package that leaves it out offers no object edit. */
export interface ObjectsCalls {
  readonly tree: FacetOffer;
  readonly source: FacetOffer;
  readonly keyScan?: FacetOffer;
  readonly edit?: FacetOffer;
}

/** The maintenance facets: each optional call that runs or previews a maintenance operation an engine lists, keyed by the path to its function under the implementation's maintenance. run: run one operation on the object or session it targets, or over the whole database. preview: read what one per-row operation would do to the object its path addresses, before it runs. */
export interface MaintenanceCalls {
  readonly run: FacetOffer;
  readonly preview: FacetOffer;
}

/** The monitoring facets: each optional call that reads what the monitoring dashboard shows, keyed by the path to its function under the implementation's monitoring. panel: read one monitoring panel an engine offers, the panel the request names. poolStats: read the counts of the session's own pool. */
export interface MonitoringCalls {
  readonly panel: FacetOffer;
  readonly poolStats: FacetOffer;
}

/** The Test Connection facets, keyed by the path to each function under the implementation's testConnection. check: answer the cautions a user's Test Connection shows beside a successful open, read on the session the test opened, once, after its open and before its health read; added to the schema later, so a package that leaves the segment out offers no check. */
export interface TestConnectionCalls {
  readonly check: FacetOffer;
}

/** The agent facets, keyed by the path to each function under the implementation's agent. reading: answer one curated reading an engine's statement language states (statementLanguageData.agent.readings), the request naming the reading by its id with the input the model wrote, read on the engine's read-only statement session; offered exactly where an engine of the package states a reading. Added to the schema later, so a package that leaves the segment out offers no agent call. */
export interface AgentCalls {
  readonly reading: FacetOffer;
}

/** What the package's console execute does with the optional fields of its request, and which statement sessions it serves. sessions was added to the schema later: absent, execute serves the editor's session, and the read-only statement session where honours lists readOnly. */
export interface ExecuteCall {
  /** The optional request fields execute honours; the host sends no other. Left out where execute honours none. */
  readonly honours?: readonly ExecuteRequestField[];
  /** The statement sessions execute serves; it lists readOnly exactly where honours does. */
  readonly sessions?: readonly ExecuteSession[];
}

/** A statement session execute serves. editor: the editor's statements on the connection's session. readOnly: the read-only statement session agent mode and MCP send read-only executes through. */
export type ExecuteSession = "editor" | "readOnly";

/** An optional field of the console execute request. params: bound parameter values. offset: a page that starts past the first row. readOnly: a read-only execute, its row and byte budget and its mode, sent only to a session opened under the read-only policy to be sent statements. plan: the statement is planned and never run, its answer the rows of the plan the engine reports for it; an execute that honours plan is trusted never to run a statement sent with it, as one that honours readOnly is trusted never to write. */
export type ExecuteRequestField = "params" | "offset" | "readOnly" | "plan";

/** An engine's type-id: a lower-case letter, then up to 31 lower-case letters or digits. */
export type EngineId = string;

/** One engine the package serves. A member is required unless it passes three tests, and a member that passes is optional, its absence the only spelling of none. One spelling: exactly one value, null, false or an empty list, says the engine states nothing there; an enum, a number, a name, a member with two such values, or one whose absent reading would be a positive value is required. Direction: under that value Studio only does less, offering, accepting or stepping past less; a member under whose none value Studio skips a refusal, a confirmation, a mask or a guard, reads a comment, string or statement boundary differently, or writes its own shared form where the engine would not loudly refuse it is required, and a probe shows the direction: one input Studio handles differently under the two values. History: the absent reading is what Studio did before the member existed. An optional member's schema refuses the explicit none by its shape (minItems 1, const true, or no null branch), and the one composer of its segment writes its default as its absent reading: null, false or an empty list, or true for a claim the next sentence names. A policy or MCP claim passes the three tests where its absence reads as its restrictive value, the value under which Studio grants least, or as a none that adds no request of its own: a claim whose restrictive value is true is stated only as false, its shape const false, and reads true where it is left out. A member whose every stated value is a refusal, a caution, a confirmation or a mask only the engine's author can write, and whose none switches off no guard of Studio's own, passes too, and its absence reads as the empty list, or as null where the member is one record. A grant leaves a member out where it grants nothing for it: the absence reads as null, false or an empty list, a language digest left out reviews no statement language data, and a grant member whose none loosens what the row grants, or that has no restrictive value, stays required. A member of the SQL grammar, the statement language data or the console data is part of the text a grant's digest reviews: converting one restates the digest of every engine that held it at its none value, in one reviewed commit, and a member added there later answers the same three tests. A required member is written as null, false or an empty list where the engine has none; only the object model, objects, is left out, by an engine whose package does not offer objects.tree and whose maintenance specs and catalog capture name no object kind, the agent segment, agent, by an engine that speaks no statement language, the statement language data, statementLanguageData, by an engine that speaks SQL or no statement language, the SQL text, sqlText, the SQL writing, sqlWriting, and the migration DDL, migrationDdl, by an engine that has none, and a member added to the schema later, the grant, grants, the presentation, presentation, the cautions, cautions, the sample, sample, the container discovery, discovery, the resource discovery, resourceDiscovery, and the SQL statement facts, sqlStatements, among them, is left out where the engine has none. */
export interface EngineDeclaration {
  readonly id: EngineId;
  readonly displayName: string;
  readonly location: EngineLocation;
  readonly connection: Connection;
  readonly facets: Facets;
  readonly agent?: Agent;
  readonly statementLanguageData?: StatementLanguageData;
  readonly editor: Editor;
  readonly sqlText?: SqlText;
  readonly sqlWriting?: SqlWriting;
  readonly migrationDdl?: MigrationDdl;
  readonly sqlStatements?: SqlStatements;
  readonly policy: PolicyClaims;
  readonly mcp: McpClaims;
  readonly safeguards: Safeguards;
  readonly objects?: ObjectModel;
  readonly grants?: EngineGrant;
  readonly presentation?: Presentation;
  /** The cautions Test Connection may show beside a successful open of the engine, each a sentence in the package's own words that its open names by id: one to 16, absent where the engine has none. */
  readonly cautions?: readonly Caution[];
  readonly sample?: EngineSample;
  readonly discovery?: EngineDiscovery;
  readonly resourceDiscovery?: EngineResourceDiscovery;
}

/** The built-in sample database the engine's package ships, which Studio copies into its data directory at boot and lists as a connection; Studio reads it only from a package its own distribution bundles. name, the connection's listed name: up to 64 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). fileName, the copy's file name in the data directory: one path segment of letters, digits, dots, underscores and hyphens, opening and closing with a letter or a digit. asset, the package-relative POSIX path of the sample's file inside the package's artifact, with no dot segment. sha256, the file's SHA-256 digest in lower-case hex. bytes, the file's size, from 1 byte to 16 MiB. The seed id, the variable that switches the sample and the variable that overrides its path follow from the engine id, the roles from Studio's grant, and the listing order from the distribution, so the member states none of them. */
export interface EngineSample {
  readonly name: string;
  readonly fileName: string;
  readonly asset: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** How Studio's container discovery recognises a service as the engine and connects it, read from every package Studio serves. variants: the forms the engine is recognised in, in the order Studio tries them, each with the label a discovered connection is named by, as <app> (<label>). envKeys: the environment keys Studio hands the function, and the only ones: of a container recognised as one of the variants, Studio hands each of these keys that holds a value, and nothing else of its environment; Studio's CapRover exporter forwards only the keys the packages its image bundles declare, so a key no bundled package declares is never present. connection: the name of the function the package's function table exports, which Studio calls on its server with the container's variant, how it was recognised, those keys, and the env key the container's command line reads its password from, where it names one, and which answers the connection's fields, the key it is missing, or that the container is none of its engine's; Studio connects it on the discovered host and the engine's default port, connection.defaults.port, which an engine that states discovery states. commandPasswordFlag: the command line flag after which a container's command names the env key its password is read from, two hyphens, a lower-case letter and up to 62 lower-case letters, digits or hyphens; Studio's CapRover exporter reads the flags the packages its image bundles declare, and forwards the name of that key where it is one of the keys it forwards; left out where the engine's command names none. */
export interface EngineDiscovery {
  readonly variants: readonly DiscoveryVariant[];
  readonly envKeys: readonly DiscoveryEnvKey[];
  readonly connection: FunctionName;
  readonly commandPasswordFlag?: string;
}

/** One form a discovered container is recognised as the engine in. label: the name a discovered connection carries in parentheses, up to 64 UTF-16 code units with no control character, line or paragraph separator, bidi embedding, override or isolate, or direction mark, unique within the engine. images: the image repositories recognised as the variant, each as discovery parses an image, without its registry host, tag, digest or library/ namespace; an image is listed once in a manifest; left out where only an env match recognises the variant. envMatch: the env key whose presence, an empty value included, recognises an image CapRover built itself (its repository's last segment starting img-captain-) as the variant, one of the discovery's envKeys and matched by one variant of a manifest at most; left out where only an image recognises it. A variant lists an image or states an env match. */
export interface DiscoveryVariant {
  readonly label: string;
  readonly images?: readonly DiscoveryImage[];
  readonly envMatch?: DiscoveryEnvKey;
}

/** An image repository as discovery parses a container's image: lower-case path components of letters and digits, joined by a dot, an underscore, two underscores or hyphens, separated by slashes, with no tag, no digest, no registry host (a first component of several that holds a dot or is localhost) and no leading library/ namespace, which discovery strips. */
export type DiscoveryImage = string;

/** An environment variable name a container's environment is read by: a letter or an underscore, then up to 127 letters, digits or underscores, in any case. */
export type DiscoveryEnvKey = string;

/** How Studio's resource discovery finds the engine's databases among the resources an operator manages in a cluster and connects them, read only from a package Studio's own distribution bundles. connection: the name of the function the package's function table exports, which Studio calls on its server with a discovered resource's kind, names, kept fields and kept Secret values, and which answers the connection's fields, a kept key the Secret lacks, or one of the engine's refusals; Studio connects it on a host under the Service the exporter checked, and on the engine's default port, connection.defaults.port, which an engine that states a resource discovery states, unless the function answers another. kinds: the resource kinds the engine's databases are found as, 1 to 8; a kind is listed only where the cluster's owner opts its slug in. refusals: the reasons the function may refuse a resource by, 1 to 16; left out where it refuses by none. */
export interface EngineResourceDiscovery {
  readonly connection: FunctionName;
  readonly kinds: readonly ResourceKind[];
  readonly refusals?: readonly ResourceRefusal[];
}

/** One kind of resource an operator manages, whose resources discovery lists in each opted-in namespace and reads as the engine's databases. slug: the kind's name in the discovery export, in the deployment's kind list and in a discovered connection's id, a lower-case letter and 1 to 15 lower-case letters or digits, declared once across every bundled package. label: the operator's name a discovered connection carries in parentheses, one line of 1 to 64 UTF-16 code units, unique within the engine. group, version, kind and plural: the resource's API group (a DNS subdomain of up to 253 characters holding a dot), version (v and a number without a leading zero, optionally followed by alpha or beta and such a number), kind and plural name, which the list request's path is built from; a group and plural pair is declared once across every bundled package. service: the Service a resource's connection dials, checked before its Secret is read. secret: the credential Secret a row of the resource is read from. fields: the resource's own fields discovery keeps in the export, 1 to 16; left out where none is kept. users: where the resource gives one row per database user, how its users are read; left out where the resource is one row. tlsField: the id of a boolean field of fields, the connection requiring TLS only where that field is true; left out where TLS is always required. reserves: 1 to 32 paths in the resource's spec that name Secrets the operator keeps for itself, never requested for a row of any kind; left out where it names none. reservedSuffixes: 1 to 32 name suffixes of Secrets the operator writes for its own use, each a hyphen and a name, never requested; left out where it writes none. reservedNames: 1 to 32 names of such Secrets, never requested; left out where it writes none. */
export interface ResourceKind {
  readonly slug: string;
  readonly label: string;
  readonly group: string;
  readonly version: string;
  readonly kind: string;
  readonly plural: string;
  readonly service: ResourceService;
  readonly secret: ResourceSecret;
  readonly fields?: readonly ResourceField[];
  readonly users?: ResourceUsers;
  readonly tlsField?: ResourceFieldId;
  readonly reserves?: readonly ResourceReservePath[];
  readonly reservedSuffixes?: readonly string[];
  readonly reservedNames?: readonly string[];
}

/** The Service a discovered resource's connection dials. name: the Service's name as a name template whose only slot is {name}, the resource's name. nameField: the id of a serviceName field of the kind's fields that names the Service instead where the resource states it; left out where the template always names it. */
export interface ResourceService {
  readonly name: ResourceNameTemplate;
  readonly nameField?: ResourceFieldId;
}

/** The credential Secret a row of a discovered resource is read from. type: the Secret type a credential Secret must have. name: the Secret's name as a name template with the slots {name}, the resource's name, {user}, the row's user where the kind has users, and the id of a user field that states absent. kept: the keys exported, in export order, and the keys a Secret must hold, 1 to 16 distinct key names. others: 1 to 32 distinct keys the operator also writes, never kept; a Secret holding a key outside kept and others is discarded whole; left out where it writes none. ownerLabel: a label key, an optional DNS subdomain and a slash, then a name of up to 63 characters; a Secret carrying it with the resource's name as its value belongs to the resource, beside an ownerReference to the resource; left out where only an ownerReference ties a Secret. nameNormalized: true where the operator normalizes a computed Secret name, which discovery does not compute, so a computed name that is not a plain lower-case name is marked unsupported; left out where it does not. supplied: where the resource's author may name a Secret of their own; left out where they may not. */
export interface ResourceSecret {
  readonly type: string;
  readonly name: ResourceNameTemplate;
  readonly kept: readonly ResourceSecretKey[];
  readonly others?: readonly ResourceSecretKey[];
  readonly ownerLabel?: string;
  readonly nameNormalized?: true;
  readonly supplied?: ResourceSuppliedSecret;
}

/** A credential Secret the resource's author names. field: the id of a reference field of the kind's fields that names the Secret. required: 1 to 16 distinct keys of kept such a Secret must hold, and the only ones it must. A supplied Secret that carries no ownerReference and no owner label belongs to the resource, so its type is never Opaque, and an untied generic Secret is never kept. */
export interface ResourceSuppliedSecret {
  readonly field: ResourceFieldId;
  readonly required: readonly ResourceSecretKey[];
}

/** How a resource that gives one row per database user lists its users. at: the pointer to the resource's user list. name: the class a user's name must be of, label (an RFC 1123 label) or userName (1 to 63 letters, digits, underscores, dots, at signs, plus signs or hyphens). defaultUser: true where a resource whose list is absent, null or empty has one user named after the resource; left out where it has no row. fields: 1 to 16 fields read from each user; left out where none is read. secretNameField: the id of an objectName field of the user's fields that names the Secret instead of the template; left out where the template always names it. secretNamespaceAt: the pointer in a user to the namespace its Secret is in, a value other than the resource's namespace marking the row as in another namespace; left out where a user names none. databasesAt: the pointer in a user to its database list, a user whose list is absent or empty being marked as having no database; left out where a user names none. */
export interface ResourceUsers {
  readonly at: ResourcePointer;
  readonly name: "label" | "userName";
  readonly defaultUser?: true;
  readonly fields?: readonly ResourceField[];
  readonly secretNameField?: ResourceFieldId;
  readonly secretNamespaceAt?: ResourcePointer;
  readonly databasesAt?: ResourcePointer;
}

/** One field discovery reads from a resource or a user and keeps in the export. id: its name, unique among the kind's fields and its users' fields, and for a user field neither name nor user, the slots a Secret name template fills from the resource's and the user's names. at: the pointer to it. as: its class, reference (a non-empty text naming an object), objectName (an RFC 1123 subdomain of up to 253 characters), serviceName (an RFC 1035 label), text63 (a text of 1 to 63 characters), word63 (1 to 63 letters, digits, underscores or hyphens) or boolean; a value outside its class leaves the row out. each: where the field is a list, the pointer in each of its first 64 items to the member its class holds for; left out where the field is one value. absent: for a user field that is one value, the text of 1 to 63 characters a name template and the function read where a user states none; left out where nothing is read in its place. */
export interface ResourceField {
  readonly id: ResourceFieldId;
  readonly at: ResourcePointer;
  readonly as: "reference" | "objectName" | "serviceName" | "text63" | "word63" | "boolean";
  readonly each?: ResourcePointer;
  readonly absent?: string;
}

/** One reason the engine's resource discovery function may refuse a resource by. id: the name the function answers it by, unique within the engine. sentence: the reason Studio shows an admin, 1 to 240 UTF-16 code units, with slots only from {secret}, {user}, {service}, {name} and {namespace}, filled from names and never from a Secret value, no other brace, and no control character, line or paragraph separator, bidi embedding, override or isolate, or direction mark. */
export interface ResourceRefusal {
  readonly id: string;
  readonly sentence: string;
}

/** The id of a field of a resource kind: a lower-case letter, then up to 31 letters or digits. */
export type ResourceFieldId = string;

/** A path into a resource or a user: one to eight segments, each a slash and a member name of a letter and letters or digits; reading it walks own members only. */
export type ResourcePointer = string;

/** A path into a resource that names a Secret: a pointer of one to eight segments, one of which may be /*, neither first nor last, which reads each item of the list before it. */
export type ResourceReservePath = string;

/** An object name with slots: lower-case letters, digits, dots and hyphens, and slots {<name>}, each a lower-case letter and up to 31 letters or digits, up to 253 characters. */
export type ResourceNameTemplate = string;

/** A key of a Secret's data: 1 to 253 letters, digits, dots, underscores or hyphens. */
export type ResourceSecretKey = string;

/** One caution an engine declares: id, the name its open answers it by, unique within the engine; sentence, the caution in the package's own words, with a slot {name} for each value it declares and no other brace; sentenceOne, the sentence Studio shows instead where the caution's one value is a count of exactly one, holding that value's slot, stated only for a caution whose values are exactly one count; values, the named values an open answers with the caution, each with a slot in sentence. */
export interface Caution {
  readonly id: string;
  readonly sentence: CautionSentence;
  readonly sentenceOne?: CautionSentence;
  readonly values?: readonly CautionValue[];
}

/** A caution's words as Studio shows them: up to 600 UTF-16 code units, a brace only in a slot {name}, a value's name, and no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type CautionSentence = string;

/** A value a caution's open answers: name, the slot it fills; kind, count, an integer from 0 to 2147483647 (2^31 - 1) that Studio writes in decimal digits with no grouping. */
export interface CautionValue {
  readonly name: string;
  readonly kind: "count";
}

/** The engine's grant, in the grant register's row form but for the members it may leave out: read only for a package of Studio's bundled providers directory, and absent where the package carries no grant, so every claim is read at its restrictive value. */
export interface EngineGrant {
  readonly grants: GrantClaims;
  readonly reasons?: GrantReasons;
}

/** What the row grants: one member per claim, each in its claim's vocabulary. A member the grant leaves out is read at its none, the value under which the row grants nothing for it, written before the grant register reads the row; every other member is required. */
export interface GrantClaims {
  /** The write reach granted: open, guarded while the connection is read-only, or none. */
  readonly writeReach: "open" | "guarded" | "none";
  /** Whether the engine's editor handle opens under the caller's file access posture, read by its provider. */
  readonly readsFileAccessPosture: boolean;
  /** The sentence a connection is refused with when the caller's file access is denied, or null where the provider confines file access itself. */
  readonly deniedFileAccessRefusal: string | null;
  /** Whether the engine keeps one handle per database file in the process: true, left out where it does not. */
  readonly singleWriterFile?: true;
  /** Whether agent mode and MCP read the engine only beneath the read roots a seed declares. */
  readonly readRootsRequired: boolean;
  /** The form of the agent credential the engine signs an agent in with, or null for a user and a password. */
  readonly agentCredentialForm: "token" | "service-account-key" | "dedicated-user" | "none" | null;
  /** The column pattern masking passes over and why, left out where masking exempts no column. */
  readonly maskingExemptColumns?: GrantMaskingExemptColumns;
  /** Whether a seed connection of the engine may be exposed to MCP clients: true, left out where none may. */
  readonly exposable?: true;
  /** Whether an MCP client may run a statement on the engine: true, left out where none may. */
  readonly statementRead?: true;
  /** Whether reading the engine's schema for an MCP client changes state the engine keeps, though it writes no data. */
  readonly metadataReadChangesState: boolean;
  /** Whether MCP reads the engine only under an agent credential of the seed's own, never under the connection's login. */
  readonly agentCredentialRequired: boolean;
  /** Whether a connection of the engine opens a file on Studio's own host rather than reach a server. */
  readonly opensLocalFile: boolean;
  /** The connection fields that name a file on Studio's own host which the provider reads, each by the name the engine declares it under for itself with no dialog, which connectionFieldClasses grants a class other than secret; left out where the row grants none. */
  readonly hostPathFields?: readonly string[];
  /** Whether a connection that names no database reaches the whole server. */
  readonly serverLevelWithoutDatabase: boolean;
  /** The sentence a connection with an SSH tunnel is refused with, or null where the engine takes one. */
  readonly sshTunnel: string | null;
  /** The agent credential a seed of the engine may carry, left out where it carries none. */
  readonly agentCredential?: GrantAgentCredential;
  /** The statement language agent mode sends the engine, by its name, a lower-case letter then up to 31 lower-case letters or digits, left out where it sends none. */
  readonly statementLanguage?: string;
  /** The curated operational readings agent mode may be offered on the engine, each once, in the order a gate offers them, left out where it is offered none. */
  readonly agentReadings?: readonly GrantAgentReading[];
  /** Whether the statement fence may admit the engine's composed catalog statement by identity, past its read-keyword allowlist, where the engine's agent overlay requests it as a command: granted only where the request is true as well; true, left out where it may not. */
  readonly catalogReadCommandShaped?: true;
  /** Why the engine's connections serve their object tree from one session, the editor's, left out where a tree read may run on a session of its own. */
  readonly servesOneSession?: string;
  /** Whether agent mode executes statements on the engine: true, left out where it executes none. */
  readonly agentExecution?: true;
  /** Whether the client receives the engine's own words through core's scrub, or only Studio's sentence naming their code. */
  readonly ownWords: "scrubbed" | "code-only";
  /** How the query event log's redacted capture keeps a statement of the engine, granted only for the grammar grammarSha256 names: none keeps nothing of its text, sql keeps it with its literals replaced and the closed names in its name quote, and command has the engine's command reader answer the text kept: Studio's own for a legacy row, and for a package row the function the package's table exports by the name its sqlText.redaction.reader states. */
  readonly redaction: GrantRedaction;
  /** Whether the confirmation gate reads the engine's statement text as SQL, granted false only for the grammar grammarSha256 names, or, for an engine that states no SQL text, where grammarSha256 is null, only for the statement language data languageSha256 names. */
  readonly readsSqlText: boolean;
  /** The keyword sequences, each led by a shared dangerous keyword, that do not ask the confirmation gate on the engine, granted only for the grammar grammarSha256 names, left out where no sequence is exempt. */
  readonly confirmExemptForms?: readonly GrantKeywordSequence[];
  /** Whether the engine's statement vocabulary is the confirmation gate's whole answer, granted only for the grammar grammarSha256 names, or, for an engine that states no SQL text, where grammarSha256 is null, only for the statement language data languageSha256 names: true, left out where it is not. */
  readonly decidesAlone?: true;
  /** The SHA-256, in lower-case hex, of the canonical text of the grammar LibreDB reviewed the engine's SQL text claims with: the grammar as JSON with no white space, every object's members in ascending code-unit order and every list in its own order. Null where the row reviews no grammar, so every SQL text claim is read at its restrictive value, but readsSqlText and decidesAlone for an engine that states no SQL text, which the row grants under languageSha256 alone. */
  readonly grammarSha256: string | null;
  /** The SHA-256, in lower-case hex, of the canonical text of the statement language data LibreDB reviewed the engine with, in the form grammarSha256 states, or, for an engine that also states a console as data (editor.language.consoleData), of the object whose members are statementLanguageData and consoleData, so the route classes a console-route reader reads are reviewed with the language; left out where the row reviewed the engine as stating none, so the row reviews no statement language data. For an engine that states such data, the statement language, decidesAlone and readsSqlText false are granted only where this is the digest of the data it states. */
  readonly languageSha256?: string;
  /** The storage class granted to each connection field the engine declares for itself that is looser than secret, each field at most once: public, a readable value outside the identity binding, or identity, a readable value bound into every sealed value of its record; left out where the row grants none. A declared field this list does not name, or names with another class than its declaration, is stored as secret. */
  readonly connectionFieldClasses?: readonly GrantConnectionFieldClass[];
  /** Whether the engine's provider package is handed a metadata egress service for the one cloud metadata server its manifest declares (runtime.metadataEndpoint), granted only where the manifest declares one as well; the host hands it only on an open of an operator-seeded connection whose operator set the declared opt-in variable to exactly true. True, left out where it hands none, the restrictive value. */
  readonly metadataEndpoint?: true;
}

/** One declared connection field and the class granted to it: field, the field's name in the form of the SDK manifest's declaredFieldName; class, public or identity. */
export interface GrantConnectionFieldClass {
  readonly field: string;
  readonly class: "public" | "identity";
}

/** Why the row grants what it does, by grant member: LibreDB's review notes, each a sentence or more. */
export interface GrantReasons {
  readonly writeReach?: GrantText;
  readonly readsFileAccessPosture?: GrantText;
  readonly deniedFileAccessRefusal?: GrantText;
  readonly singleWriterFile?: GrantText;
  readonly readRootsRequired?: GrantText;
  readonly agentCredentialForm?: GrantText;
  readonly maskingExemptColumns?: GrantText;
  readonly exposable?: GrantText;
  readonly statementRead?: GrantText;
  readonly metadataReadChangesState?: GrantText;
  readonly agentCredentialRequired?: GrantText;
  readonly opensLocalFile?: GrantText;
  readonly hostPathFields?: GrantText;
  readonly serverLevelWithoutDatabase?: GrantText;
  readonly sshTunnel?: GrantText;
  readonly agentCredential?: GrantText;
  readonly statementLanguage?: GrantText;
  readonly agentReadings?: GrantText;
  readonly catalogReadCommandShaped?: GrantText;
  readonly servesOneSession?: GrantText;
  readonly agentExecution?: GrantText;
  readonly ownWords?: GrantText;
  readonly redaction?: GrantText;
  readonly readsSqlText?: GrantText;
  readonly confirmExemptForms?: GrantText;
  readonly decidesAlone?: GrantText;
  readonly grammarSha256?: GrantText;
  readonly languageSha256?: GrantText;
  readonly connectionFieldClasses?: GrantText;
  readonly metadataEndpoint?: GrantText;
}

export interface GrantMaskingExemptColumns {
  readonly column: GrantText;
  readonly reason: GrantText;
}

export interface GrantAgentCredential {
  /** pair is a user and a password, dedicated-pair the same with a user other than the connection's own, and secret a password alone. */
  readonly form: "pair" | "dedicated-pair" | "secret";
  /** The connection fields the provider signs in with in preference to a user and a password. */
  readonly supersededBy: readonly GrantText[];
}

export type GrantAgentReading = "sessions" | "slow-queries" | "table-stats" | "index-stats" | "storage" | "health";

export type GrantKeywordSequence = readonly GrantKeyword[];

export type GrantRedaction =
  | { kind: "none" }
  | { kind: "sql"; nameQuote: '"' }
  | { kind: "sql"; nameQuote: "`" }
  | { kind: "sql"; nameQuote: "[" }
  | { kind: "sql"; nameQuote: null }
  | { kind: "command"; reader: "redactionReader" };

/** A non-empty string. */
export type GrantText = string;

/** One SQL keyword as the confirmation gate compares it, in the form of the SDK manifest's sqlKeyword: an upper-case letter, then up to 63 upper-case letters, digits or underscores. */
export type GrantKeyword = string;

/** external: a database the user already runs, which Studio is pointed at. embedded: a store Studio carries and creates itself. */
export type EngineLocation = "external" | "embedded";

/** What a connection to the engine is made of. */
export interface Connection {
  /** The fields the connection dialog draws and a save writes, in the order the VS Code extension prompts in: each a field of the contract's closed vocabulary, or a field the engine declares for itself in declaredFields. */
  readonly fields: readonly (FieldName | DeclaredFieldName)[];
  /** The connection fields the engine alone uses, which the contract's closed vocabulary does not name, each with every fact core reads about it; left out where the engine declares none. Each entry with a dialog names one of fields, each entry with none names one of seedOnly.fields and none of fields, and every name of fields outside the closed vocabulary has exactly one entry. */
  readonly declaredFields?: readonly DeclaredConnectionField[];
  readonly defaults?: ConnectionDefaults;
  readonly seedOnly?: SeedOnly;
  /** The fields the engine refuses by name, each with the sentence core refuses a connection that sets it with, in the order core checks them: core refuses such a connection before any provider is built, so no provider receives one. None of them is one of the engine's fields, and each is listed once; left out where the engine refuses no field by name. */
  readonly refused?: readonly RefusedField[];
  readonly connectionString?: ConnectionStringOffer;
  readonly tls: TlsOffer;
  /** Whether the engine's provider is handed the CA certificates of the file NODE_EXTRA_CA_CERTS names, as data: true where its TLS library does not read Node.js's trust store, so the variable never reaches it on its own; left out where the provider is handed none. Not a claim: no gate reads it, the certificates are the operator's public ones, and a provider that needs them and does not ask fails to verify, never verifies less. */
  readonly readsTrustMaterial?: true;
  readonly sshTunnel: SshTunnelOffered | SshTunnelRefused;
  /** The fields that name a file on Studio's own host the provider reads, which core admits through its reserved-path refusal before the provider reads it: each a field the engine declares for itself with no dialog, so only the operator's seed file sets it, and of a class other than secret, since the path is stored readable and the file it names holds the secret. The provider receives the admitted paths, never the field's own value. */
  readonly hostPathFields: readonly DeclaredFieldName[];
  /** Whether the engine opens a file on Studio's own host as its database. */
  readonly opensLocalFile: boolean;
  /** The server level of an engine whose connection reaches every database of the server where one field is empty: the field that selects the database and the words of the level above the model's levels; left out where the engine has none. */
  readonly serverLevel?: ServerLevel;
  readonly agentCredential?: AgentCredential;
  readonly dialog?: ConnectionDialog;
  /** The URI schemes the dialog's Host box accepts a pasted address in, in the order its refusal names them; left out where it accepts none. */
  readonly hostUriSchemes?: readonly HostUriScheme[];
  readonly hostEndpoint?: HostEndpointForm;
  readonly hostReading?: HostReadingForm;
  /** The credentials the engine warns about, read by the connection dialog and at seed load, in the order they are read; left out where the engine warns about none. */
  readonly credentialWarnings?: readonly CredentialWarning[];
  /** The checks the connection dialog runs on a field before Test Connection and Save send anything, at most one rule per field the engine takes; the dialog checks the fields in the order of fields, so the order of this list carries no meaning. Left out where the dialog checks no field. */
  readonly fieldRules?: readonly FieldRule[];
  readonly import?: ConnectionImport;
  readonly connectBudgetMs?: ConnectBudget;
  /** Where present, a request on a connection of the engine can resume compute the engine's service bills for while it runs, so Studio sends such a connection no background check and reads nothing past its declaration until the person uses it; absent where no request resumes billed compute. */
  readonly billedCompute?: BilledComputeAlways | BilledComputeNamed;
}

/** The server level of an engine. field: the connection field whose empty value makes the connection reach the whole server, and which Studio sets to each database's name on that database's session. label and labelPlural: the engine's words for the level Studio puts above the model's levels, whose id stays catalog. */
export interface ServerLevel {
  readonly field: FieldName | DeclaredFieldName;
  /** The engine's own word for one database of the server level, singular. */
  readonly label: string;
  readonly labelPlural: string;
}

/** The name of a function the package exports, which the manifest names and never carries, local to its engine, or in sqlWriting and migrationDdl the name of one of Studio's shared SQL writing or migration DDL functions: a lower-case letter, then up to 63 letters or digits. */
export type FunctionName = string;

/** The checks on one field: a blank field is refused with required; a field that is not blank must match format, then hold a length within charRange, each where the rule states it. A rule states at least one of them. */
export interface FieldRule {
  readonly field: DialogFieldName;
  /** The sentence a blank field is refused with; left out where a blank field passes. */
  readonly required?: string;
  readonly format?: FieldFormat;
  readonly charRange?: FieldCharRange;
}

/** The pattern a field that is not blank must match, and the sentence it is refused with where it does not; left out where the field has none. */
export interface FieldFormat {
  readonly pattern: BoundedPattern;
  readonly sentence: string;
}

/** A regular expression, its source and flags as JavaScript's RegExp reads them, which must compile. A value is tested with RegExp.prototype.test, so a pattern that must match the whole value writes ^ and $ itself. */
export interface BoundedPattern {
  readonly source: string;
  /** No flag, or u alone. */
  readonly flags: "" | "u";
}

/** The length, in characters, a field that is not blank and matches its format must have, both ends included, and the sentence it is refused with otherwise; left out where the field has none. */
export interface FieldCharRange {
  readonly min: number;
  readonly max: number;
  readonly sentence: string;
}

/** How long the host waits for an open of the engine and for its Test connection, in milliseconds from the open's start: at least 30,000, an SSH tunnel's 20 s handshake bound plus 10 s for the connect, and at most 300,000; left out where the engine takes the host's default, DEFAULT_CONNECT_BUDGET_MS, 70,000. */
export type ConnectBudget = number;

/** An import the connection dialog offers for a new connection: the action's label, and the function that reads a pasted text into entries, one of which fills the form, without throwing; left out where the dialog offers none. */
export interface ConnectionImport {
  readonly label: string;
  readonly importer: FunctionName;
}

/** A field the engine refuses by name, and the sentence core refuses a connection that sets it with, which names the field and never its value. The field is one of the contract's closed vocabulary, or a name of the declared field form, such as a field another engine declares for itself, that is no member core reads itself. */
export interface RefusedField {
  readonly field: FieldName | DeclaredFieldName;
  readonly refusal: string;
}

/** How the connection dialog presents the engine's fields. Each list holds at most one entry per field, each naming a field the engine takes; a field with no entry keeps the dialog's own word, and a list with no entry is left out. The dialog states at least one member, and is left out where it states none. */
export interface ConnectionDialog {
  /** The order the dialog draws the fields in, the fields left out drawn after them; left out where the dialog keeps its own order. */
  readonly order?: readonly DialogFieldName[];
  readonly labels?: readonly FieldLabel[];
  readonly hints?: readonly FieldHint[];
  readonly placeholders?: readonly FieldPlaceholder[];
  /** The choices of each select field the engine takes; every one of them has an entry, and the list is left out where the engine takes none. */
  readonly options?: readonly FieldOptions[];
  /** The fields the dialog draws only while another field holds one value; a field hidden by its condition is neither saved nor required. Left out where the dialog draws every field. */
  readonly shownWhen?: readonly FieldShownWhen[];
  /** The value a connection that leaves a field absent is read as, declared for a field a condition reads; left out where no condition reads a field. */
  readonly absentValues?: readonly FieldAbsentValue[];
}

/** The label the dialog draws for a field in place of its own. */
export interface FieldLabel {
  readonly field: DialogFieldName;
  readonly text: string;
}

/** The sentence the dialog draws under a field. */
export interface FieldHint {
  readonly field: DialogFieldName;
  readonly text: string;
}

/** The example the dialog draws in an empty field in place of its own; the empty string means no example. */
export interface FieldPlaceholder {
  readonly field: DialogFieldName;
  readonly text: string;
}

/** The choices of one select field, a field the engine declares for itself and draws as a select, in the order the dialog lists them. */
export interface FieldOptions {
  readonly field: DeclaredFieldName;
  readonly choices: readonly FieldChoice[];
}

/** One choice of a select: the value saved and the label drawn. */
export interface FieldChoice {
  readonly value: string;
  readonly label: string;
}

/** A field the dialog draws only while its condition holds. */
export interface FieldShownWhen {
  readonly field: DialogFieldName;
  readonly when: FieldCondition;
}

/** One field equals one value, the field's absent value standing for a value the connection leaves absent. */
export interface FieldCondition {
  readonly field: DialogFieldName;
  readonly equals: string;
}

/** The value a connection that leaves the field absent is read as, by the dialog, by core and by the provider. */
export interface FieldAbsentValue {
  readonly field: DialogFieldName;
  readonly value: string;
}

export type HostUriScheme = "http" | "https";

/** A credential the engine warns about. */
export type CredentialWarning = PairWarning | JwtWarning | NoSecretWarning;

/** A published default user and password: the dialog warns when both are typed, and a read-only seed with them is refused. */
export interface PairWarning {
  readonly kind: "pair";
  readonly user: string;
  /** The published default password; the empty string where the default is no password. */
  readonly password: string;
  /** The warning's sentence, which Studio frames with its own words in the dialog and at seed load. */
  readonly message: string;
}

/** A JSON Web Token in the password field, decoded locally: the dialog warns when it declares no expiry or one of the access claims named. */
export interface JwtWarning {
  readonly kind: "jwt";
  readonly noExp: true;
  readonly access: readonly JwtAccessClaim[];
  /** The warning's sentence, which Studio frames with its own words in the dialog and at seed load. */
  readonly message: string;
}

/** m: the token declares manage access. absent: the token declares no access claim at all. */
export type JwtAccessClaim = "m" | "absent";

/** A server that accepts a connection with no password: a read-only seed without one is refused. */
export interface NoSecretWarning {
  readonly kind: "no-secret";
  /** The warning's sentence, which Studio frames with its own words in the dialog and at seed load. */
  readonly message: string;
}

/** What the connection dialog fills in when the engine is chosen: port and host, each left out where the dialog fills in no value for it. The record states at least one member, and is left out where the dialog fills in nothing. */
export interface ConnectionDefaults {
  readonly port?: number;
  readonly host?: string;
}

/** The fields only this engine's provider reads, each a field of the contract's closed vocabulary or one the engine declares for itself, and how a seed of another type that carries one is refused; left out where a seed of another type may carry every field this engine reads. */
export interface SeedOnly {
  readonly fields: readonly DialogFieldName[];
  /** each: one refusal per present field. set: one refusal for the whole set. */
  readonly scope: "each" | "set";
  /** The refusal sentence, in which {field} stands for the field refused. */
  readonly refusal: string;
}

/** What an engine's connection string is, left out where the engine states none of its members. accepted: true where a connection string names the local file the provider opens, so the file admission reads the file's name from it; stated only by an engine that opens a local file, and required of one that lists connectionString among its fields; left out where the file is named by database alone. dialogOffersUri: true where the connection dialog offers a connection string box; left out where it offers none. scheme: the one URI scheme shown for the engine. paste: how the engine reads a connection string pasted into the dialog's Paste URL box. seedCheck: the function Studio runs on a seed file's connection before any socket. */
export interface ConnectionStringOffer {
  readonly accepted?: true;
  readonly dialogOffersUri?: true;
  /** The one URI scheme shown for the engine, lower-case as the parser reads a pasted scheme, of a form the engine's paste reads, and one its URL form lists where the paste states one; left out where the engine has none. It names no alias the paste also accepts. */
  readonly scheme?: string;
  readonly paste?: ConnectionStringPaste;
  /** The function Studio runs when it loads a seed file, on the fields the file writes for a connection of the engine, before any socket: it leaves a field written as a reference unjudged and answers each refusal as a field and a sentence that never quotes the value. Left out where the engine is not checked at load. */
  readonly seedCheck?: FunctionName;
}

/** How an engine reads a pasted connection string; left out where the Paste URL box never names the engine. It states exactly one reading: a named reader, or, with no reader, a URL form. reader: the function of the package's function table Studio calls on its server, never in a browser, with a pasted text one of the claims claims, of at most 16,384 UTF-8 bytes, which answers the fields it read with its notices and cautions, a refusal, or that it does not read the text; left out where the paste states a URL form. catchAll: true where it claims generic transport schemes other readers may claim on their own hosts, so Studio offers it a paste after every other reader; left out where it claims none. formats: the forms the Paste URL box names for the engine, each one that the paste connects with; for a URL form, exactly its schemes, each written <scheme>://, in the form's order. urlForm: the URL form Studio's own URL reader reads; absent where the paste names a reader. claims: for a paste that names a reader, the texts it claims, each a prefix of 1 to 64 printable ASCII characters with no upper-case letter, matched against the paste trimmed, with its scheme lower-cased and its first characters compared without letter case; the connection dialog and the VS Code extension offer a text to the reader on Studio's server only where it starts with one, and the reader may still answer that it does not read it; absent where the paste states a URL form. */
export interface ConnectionStringPaste {
  readonly reader?: FunctionName;
  readonly catchAll?: true;
  readonly formats: readonly string[];
  readonly urlForm?: ConnectionStringUrlForm;
  readonly claims?: readonly string[];
}

/** How Studio's own URL reader fills the connection form from a pasted URL of one of the listed schemes, in the browser and in the VS Code extension's backend, with no package code. It always fills host (the URL's host, localhost where empty), port (the URL's, else the scheme's default port) and password (the first occurrence of the query parameter where the query names it, an empty value included, else the URL's password, percent-decoded), and sets the scheme's TLS mode. schemes: the schemes it reads, each once. user: true where it fills user from the URL's user, percent-decoded; left out where it does not. database: true where it fills database from the URL's path after its first slash, percent-decoded; left out where it does not. queryParameter: the name of the query parameter that carries the password, matched in its letter case; left out where only the URL's password carries it. */
export interface ConnectionStringUrlForm {
  readonly schemes: readonly ConnectionStringUrlScheme[];
  readonly user?: true;
  readonly database?: true;
  readonly queryParameter?: string;
}

/** Every connection of the engine resumes billed compute. */
export interface BilledComputeAlways {
  readonly resumedWhen: "always";
}

/** A connection of the engine resumes billed compute where one of fields holds a non-empty text, or where its host, lower-cased and with one trailing dot dropped, ends in one of hostDomains. fields: each a field the engine takes that holds text, never port or allowInsecureAuth. At least one of the two lists names something. */
export interface BilledComputeNamed {
  readonly resumedWhen: "named";
  readonly fields: readonly (FieldName | DeclaredFieldName)[];
  readonly hostDomains: readonly BilledComputeHostDomain[];
}

/** A domain a billed host ends in, written lower-case with its leading dot, so a host matches only at a label boundary: two labels or more, each of letters, digits and inner hyphens. */
export type BilledComputeHostDomain = string;

/** Where present, the engine's host holds one endpoint URL, scheme://host[:port][/path], of a listed scheme, rather than a bare host name; absent where the host is a bare host name. Studio reads it with readHostEndpoint of the SDK's net module and refuses anything else before the open: the URL's host and port are held to the host and port rules every other engine's host and port are held to, the path is kept as written, and userinfo, a query and a fragment are refused. Through an SSH tunnel the forward goes to the URL's host and port, and the package is handed in host the same URL at the tunnel's local end, and in tunnelFarEnd the URL's host (an IPv6 literal without brackets) and port. It is stated only by an engine that takes a host field and no port field and states neither hostUriSchemes nor a URL form, and it lists no scheme twice and none whose URL reader rewrites hosts (http, https, ws, wss, ftp, file). */
export interface HostEndpointForm {
  readonly schemes: readonly HostEndpointScheme[];
}

/** One scheme an endpoint URL host is written in. scheme: lower-case, as the reader compares a written scheme in lower case. defaultPort: the port where the URL names none; left out where a URL must name its port. */
export interface HostEndpointScheme {
  readonly scheme: string;
  readonly defaultPort?: number;
}

/** Where present, the engine's host holds a name of the engine's own, such as an account identifier or its URL, that names the one host Studio connects to, rather than a bare host name; absent where the host is a bare host name. Studio trims the text and lower-cases it, and reads it with the first form whose pattern matches it. A text no form reads is refused with refusal before anything is sent, by the connection dialog and by the open; the host a form reads is held to the host rule every other engine's host is held to, drawn under the Host field as Studio connects to <host>., and compared, in place of the text, when a pasted connection string names a host. The package is handed the text as written and reads it itself. It is stated only by an engine that takes a host field, offers no SSH tunnel, and states neither hostEndpoint nor hostUriSchemes. */
export interface HostReadingForm {
  readonly forms: readonly HostReadingRule[];
  readonly refusal: string;
}

/** One form a host reading takes. pattern: matched against the whole text, trimmed and lower-cased, so it writes ^ and $ itself. host: the host the text names, $1 to $9 replaced by the pattern's groups as String.prototype.replace writes them, an unmatched group by nothing. */
export interface HostReadingRule {
  readonly pattern: BoundedPattern;
  readonly host: string;
}

/** One scheme a URL form reads. scheme: lower-case, as the parser reads a pasted scheme. defaultPort: the port where the URL states none, or states the default port of a special scheme such as https or wss, which the URL parser drops, so https://h:443 answers this port. tls: the TLS mode a paste of the scheme sets, one the engine lists; left out where the paste leaves the form's mode as it is. */
export interface ConnectionStringUrlScheme {
  readonly scheme: string;
  readonly defaultPort: number;
  readonly tls?: TlsMode;
}

/** A TLS mode a connection asks for. Each means what Studio's published SSLMode type says, the same on every engine that lists it, so no engine's modes are mapped onto another's. An engine lists its modes in this order. */
export type TlsMode = "disable" | "require" | "verify-system" | "verify-ca" | "verify-full";

/** The TLS modes the engine's provider takes. */
export interface TlsOffer {
  /** The modes, each once and in the order of tlsMode; empty where the engine offers no TLS, so no surface draws the TLS panel for it and its provider receives no TLS settings. */
  readonly modes: readonly TlsMode[];
}

/** offered: the engine, or for a call the package's code, has something to read or do for it. not-offered: it has nothing, so no surface draws it and no call is made. */
export type FacetOffer = "offered" | "not-offered";

/** The engine's connections may run through an SSH tunnel. */
export interface SshTunnelOffered {
  readonly offered: true;
}

/** The engine's connections never run through an SSH tunnel, and the sentence that refuses one says why. */
export interface SshTunnelRefused {
  readonly offered: false;
  readonly refusal: string;
}

/** The agent credential a seed connection of the engine may carry, in the form the engine's agent credential form claim names (policy.agentCredentialForm): a user and a password for pair, a user other than the connection's own and its password for dedicated-user, and a password alone for token and service-account-key; left out where it carries none, and refused beside a claim of none. */
export interface AgentCredential {
  /** Fields the provider signs in with in preference to the user and password, beside which an agent credential is refused: each a field of the contract's closed vocabulary or one the engine declares for itself. */
  readonly supersededBy: readonly (FieldName | DeclaredFieldName)[];
}

/** A connection field, from the contract's closed vocabulary. Its class is the contract's: each name is in exactly one of secretFieldName, identityFieldName and publicFieldName. */
export type FieldName =
  | "host"
  | "port"
  | "connectionString"
  | "allowInsecureAuth"
  | "user"
  | "password"
  | "privateKey"
  | "privateKeyPassphrase"
  | "database"
  | "warehouse"
  | "apiPath"
  | "schema"
  | "role";

/** The name of a connection field an engine declares for itself: a lower-case letter, then up to 63 letters or digits. It is neither one of fieldName nor one of connectionRecordMember, and no name of Object.prototype, which the validator refuses by name. */
export type DeclaredFieldName = string;

/** One connection field an engine declares for itself. name: the field's name, listed in fields where the field has a dialog, and in seedOnly.fields and not in fields where it has none. class: how a stored value of the field is kept, a claim Studio grants: secret, sealed at rest and never sent to a browser; public, readable; identity, readable and bound into every sealed value of its record. A class looser than secret is honoured only where Studio's grant of the engine lists the field with that class, and the field is stored as secret otherwise. cacheKey: whether a connection that differs in this field alone is opened as another provider, so the provider cache key frames the field; Studio frames every field it stores as secret, an ungranted readable one included, so a field declared secret states true. resolvable: true where a whole-value environment or vault reference written in the field on a seed of this engine is resolved, as in Studio's own resolvable fields; left out where it is not. cosmetic: true where another value of the field changes only how the connection is presented, never which server it reaches, as whom or which catalog it reads, so an editable copy of a seed differing in this field alone still resolves to the seed's connection and keys the same browser resolution key; left out where it is not. A cosmetic field is declared public, and neither the fingerprint nor the agent identity frames it. fingerprint: whether another value of the field reaches another server, so the server fingerprint frames it. agentIdentity: whether another value of the field is another catalog, so the agent's connection identity frames it. Studio frames no field it stores as secret, an ungranted readable one included, in the fingerprint or the agent identity, since both leave the place a secret is kept, so a field declared secret states false for both. dialog: how the connection dialog draws and saves the field, or null where no connection dialog draws it: then only the operator's seed file or an embedder's own code sets it, a connection a browser or a client supplies that sets it is refused, and the list of connections sent to a browser never holds it. */
export interface DeclaredConnectionField {
  readonly name: DeclaredFieldName;
  readonly class: "secret" | "public" | "identity";
  readonly cacheKey: boolean;
  readonly resolvable?: true;
  readonly cosmetic?: true;
  readonly fingerprint: boolean;
  readonly agentIdentity: boolean;
  readonly dialog: DeclaredFieldDialog | null;
}

/** How the connection dialog draws and saves a field an engine declares for itself. control: the box drawn. save: what a save writes to the connection property of the field's name: always, the text as typed, even when empty; nonEmpty, the text unless it is empty; typed, the text unless it holds only spaces; trimmed, the trimmed text unless that leaves nothing; a box that writes nothing leaves the property out. icon: the icon drawn beside the label; left out where none is drawn. advanced: true where the dialog draws the field behind its Advanced accordion, as the smaller box with no icon, so a field drawn there is a text box and names no icon; left out where it is drawn in the open with the other fields. The field's label, which the engine must declare, and its hint, placeholder, choices, rule and condition are the engine's connection.dialog and connection.fieldRules entries naming it. A text box is masked exactly where Studio stores the field as secret, whatever its typing. */
export interface DeclaredFieldDialog {
  readonly control: DeclaredSelectControl | DeclaredTextControl | DeclaredTextareaControl;
  readonly save: "always" | "nonEmpty" | "typed" | "trimmed";
  readonly icon?: "key" | "shield" | "server" | "globe" | "database";
  readonly advanced?: true;
}

/** A select of the choices the engine declares for the field in connection.dialog.options; offerNone: whether an empty None choice that stores nothing comes first. A select that offers no None starts at the field's absent value where the engine declares one, else at its first choice. */
export interface DeclaredSelectControl {
  readonly kind: "select";
  readonly offerNone: boolean;
}

/** A one-line text box. typing: what the browser may do with the text: free, nothing switched off; unfilled, no autofill; unchecked, no autofill and no spell check; verbatim, no autofill, spell check, autocorrection or capitalisation. monospace: true where it is drawn in a fixed-width font; left out where it is drawn in the dialog's own font. numeric: true where a touch keyboard offers digits; left out where it offers the engine's whole keyboard. */
export interface DeclaredTextControl {
  readonly kind: "text";
  readonly typing: "free" | "unfilled" | "unchecked" | "verbatim";
  readonly monospace?: true;
  readonly numeric?: true;
}

/** A multi-line box whose text is taken verbatim, for a document such as a map; rows: its height in lines. It is never masked, so a field declared secret is not drawn by one. */
export interface DeclaredTextareaControl {
  readonly kind: "textarea";
  readonly rows: number;
}

/** A field a connection dialog entry or a field rule names: a field of the contract's closed vocabulary, or a field the engine declares for itself in declaredFields. */
export type DialogFieldName = FieldName | DeclaredFieldName;

/** The members of a stored or listed connection that are no connection field: names core reads itself, the server markers core sets on a listed connection in code included, and the member the VS Code extension's stored entry lists its secret fields in, which no engine declares as a field of its own. */
export type ConnectionRecordMember =
  | "id"
  | "name"
  | "type"
  | "createdAt"
  | "color"
  | "environment"
  | "group"
  | "ssl"
  | "sshTunnel"
  | "queryTimeout"
  | "skipObjectScan"
  | "readOnly"
  | "managed"
  | "seedId"
  | "agentUser"
  | "agentPassword"
  | "agentReadRoots"
  | "mcp"
  | "roles"
  | "literal"
  | "kubernetesSecret"
  | "sharedWithNonAdminRoles"
  | "access"
  | "grantLevel"
  | "secretFields";

/** The secret class: a stored value is encrypted, never sent to a browser, and moves the provider cache key. */
export type SecretFieldName = "connectionString" | "password" | "privateKey" | "privateKeyPassphrase";

/** The identity class: another value names another principal or server, so a change of it is a new connection. */
export type IdentityFieldName = "host" | "port" | "allowInsecureAuth" | "user" | "database" | "apiPath";

/** The public class: a value that grants nothing. */
export type PublicFieldName = "warehouse" | "schema" | "role";

/** What the engine offers beyond its queries. */
export interface Facets {
  readonly monitoring: MonitoringPanels;
  /** The maintenance operations the engine offers before Studio connects, each once, so at most as many as the operations there are; left out where the engine offers none. */
  readonly maintenance?: readonly MaintenanceOperation[];
  /** How each maintenance operation the engine offers is placed, worded and confirmed: one spec for each operation the maintenance list names and for no other, so at most as many as the operations there are. The provider's own statements of its target grammar and wording, never claims: the maintenance routes read the placements only to refuse a request in a form the provider says it does not take, and a typed confirmation only adds a step to the confirmations Studio asks itself. Left out where the maintenance list is. */
  readonly maintenanceSpecs?: readonly MaintenanceSpec[];
  /** The curated operational readings agent mode is offered on the engine, each once, so at most as many as the readings there are; left out where it is offered none. */
  readonly agentReadings?: readonly AgentReading[];
}

/** Every monitoring panel, each stated as offered or not, so no panel is offered or withheld by default. */
export interface MonitoringPanels {
  readonly overview: FacetOffer;
  readonly performance: FacetOffer;
  readonly slowQueries: FacetOffer;
  readonly activeSessions: FacetOffer;
  readonly tables: FacetOffer;
  readonly indexes: FacetOffer;
  readonly storage: FacetOffer;
}

export type MaintenanceOperation =
  | "vacuum"
  | "analyze"
  | "reindex"
  | "kill"
  | "optimize"
  | "check"
  | "compact"
  | "defragment"
  | "disarm"
  | "load"
  | "release";

/** One maintenance operation's spec: where its controls are placed, the words they show, the confirmation and preview they ask and the object kinds they run on. A spec places its operation on a row, over the whole database or both; only kill's places it nowhere, since its target is a session the session list names. */
export interface MaintenanceSpec {
  readonly operation: MaintenanceOperation;
  /** The engine's own wording for a control that runs the operation. */
  readonly label: string;
  /** That the operation runs on one object a row names: a table, a collection, a keyspace; left out where it does not. */
  readonly perEntity?: true;
  /** That the operation runs with no target, over the whole database; left out where it does not. */
  readonly global?: true;
  /** The heading of the operation's own whole-database card, which the card draws with the label on its button and the description as its body; left out where the operation stays on the Operations tab's own cards. */
  readonly title?: string;
  /** The body of the operation's card, of its typed dialog and of its per-row dialog; left out where the operation states none. A spec placed over the whole database alone states one only beside its title, since no other control of it draws one. */
  readonly description?: string;
  readonly confirmation: MaintenanceConfirmation;
  /** Whether a per-row control shows the provider's preview of the operation before it offers the confirm button. */
  readonly preview: boolean;
  /** The object kinds a per-row control offers the operation on, each once; null where it runs on every relation kind, which no empty list states. */
  readonly kinds: readonly ObjectKindId[] | null;
}

/** How a control of the operation is confirmed before it sends anything, beyond the confirmations Studio asks itself. typed: the operation's whole-database card asks for the connection's name, typed exactly. typed-target: a per-row control asks for its object's own name, typed exactly. null where the spec asks neither. */
export type MaintenanceConfirmation = "typed" | "typed-target" | null;

/** An object kind, by the id Studio's object model gives it. */
export type ObjectKindId = string;

export type AgentReading = "sessions" | "slow-queries" | "table-stats" | "index-stats" | "storage" | "health";

/** The statement language agent mode sends to the engine, and the overlay by which agent mode composes on it. The agent states at least one member, and is left out where the engine speaks no statement language. */
export interface Agent {
  readonly statementLanguage?: StatementLanguage;
  readonly overlay?: AgentOverlay;
}

/** How agent mode composes on the engine, member for member as Studio's engine server overlay holds it, left out where it states no member, which it does wherever the engine speaks no statement language. The overlay states at least one member. dialect: the members of the engine's family that are bound to its dialect, which only the SQL family has, so left out on an engine of any other family. planning: optional, what the engine adds to its family's grounding as data, its planning rules and whether a run is shown the relations block. The client view of a dialect and the engine's family are derived, the client view supplied exactly where the server member is, so neither is a member. No member says whether agent mode runs on the engine: the engines agent and MCP statements run on are Studio's agent execution record alone. */
export interface AgentOverlay {
  readonly dialect?: SqlDialect;
  readonly planning?: AgentPlanning;
}

/** What the engine adds to its family's grounding, as data, read only for an engine whose register row grants the statement language its agent segment names: rules, the lines a plan run is told after the statement contract's own, in order, each as written, and relations, whether a run is shown the relations block beside its inventory (false on an engine that keeps no relation between its objects, so a run is not asked to read one). Left out, the engine keeps its family's grounding. */
export interface AgentPlanning {
  /** Whether a run on the engine is shown the relations block beside its inventory. */
  readonly relations: boolean;
  /** The lines a plan run is told after the statement contract's own, in order: 1 to 8. */
  readonly rules: readonly AgentPlanningRule[];
}

/** One planning rule, sent to the model as written: one line of up to 512 UTF-16 code units with no control or direction character (as agentTextString), a string and never a list of parts or a fill. */
export type AgentPlanningRule = string;

/** The members of an SQL engine's agent overlay bound to its dialect, each a verified composition, left out where the engine composes none (the catalog read and the capture null), which Studio's overlay writes as unsupported. Every statement a member composes meets Studio's statement fence as a statement the model wrote does, so a member widens what agent mode composes on an engine it already runs on, never where it runs or what the fence admits. */
export interface SqlDialect {
  readonly catalogRead: CatalogRead;
  readonly planEstimate?: PlanEstimate;
  readonly planReading?: PlanReading;
  readonly profileComposition?: ProfileComposition;
  readonly statistics?: StatisticsReading;
  readonly catalogCapture: CatalogCapture;
}

/** How the engine reads its catalog, each composed statement sent as a bounded read: one composer per catalog kind, an optional fold of a selector's schema to the name a policy target declares, an optional retry of a refused read, whether the composed statement is a command, and an optional row mapper. Null where the engine composes no catalog read. */
export type CatalogRead = {
  readonly compose: CatalogCompose;
  /** The function that folds a selector's schema to the name a policy target declares, named by its slot, declaredSchema; left out where the name is declared as written. */
  readonly declaredSchema?: FunctionName;
  readonly retry?: CatalogRetry;
  /** Whether the engine's catalog answers only to a command rather than to a SELECT, so the statement fence admits each composed catalog statement by identity, on the catalog read alone, still refusing a comment or a word with a side effect. A claim: a request, never a fact Studio believes as declared, granted only as far as the engine's grant allows, and read at its restrictive value where no grant exists. Restrictive value: false, read where it is left out, under which the composed command meets the fence's ordinary refusal, as the same text written by the model does: true or left out. */
  readonly commandShaped?: true;
  /** The function that turns the rows of one kind as the engine answered them into the catalog rows that kind reads as, named by its slot, mapRows; left out where the composed statement answers the catalog rows itself. */
  readonly mapRows?: FunctionName;
} | null;

/** The composer of each catalog kind, each a function of a catalog selector named by its slot: catalogColumns, catalogRelations, catalogIndexes and catalogStatistics. */
export interface CatalogCompose {
  readonly columns: FunctionName;
  readonly relations: FunctionName;
  readonly indexes: FunctionName;
  readonly statistics: FunctionName;
}

/** The one retry a refused catalog read may take, left out where it takes none: matches, named by its slot retryMatches, says whether a database error is the one the retry answers, and rewrite, named by its slot retryRewrite, writes the statement to send instead, which meets the statement fence as any statement does. */
export interface CatalogRetry {
  readonly matches: FunctionName;
  readonly rewrite: FunctionName;
}

/** How the engine asks for its estimating plan: a statement prefix, or a session mode the provider sets around the statement it is given unchanged; left out where the engine has no estimating plan. One strip built from every engine's prefix removes a prefix the model wrote on every engine, so a prefix opens with EXPLAIN and holds no word that executes the plan. */
export type PlanEstimate = PlanEstimatePrefix | PlanEstimateSessionMode;

/** An estimating plan asked for by a prefix written in front of the statement: EXPLAIN, then words each after one space, up to 128 characters. */
export interface PlanEstimatePrefix {
  readonly kind: "prefix";
  readonly prefix: string;
}

/** An estimating plan asked for by the session mode the provider sets around the statement it is given unchanged. */
export interface PlanEstimateSessionMode {
  readonly kind: "session-mode";
  readonly mode: "estimate-plan";
}

/** How agent mode reads the engine's estimating plan, stated only beside a stated planEstimate and read only under the grant of the engine's statement language, on a connection that states the engine's declared explain format: an alternative a session measured has no reading. summarise: the function that reads the rows of an estimating plan as the access it takes and the rows and cost it reports, called on Studio's server only. costed: present where the reading's estimated rows and cost may be weighed; left out where the plan is weighed by its access alone, the stricter of the auto-execute gate's two rules. Left out where the engine states no reading: the reading is unverified, the summary unknown, and the auto-execute gate refuses. */
export interface PlanReading {
  readonly summarise: FunctionName;
  readonly costed?: true;
}

/** How the engine composes a table profile, one aggregate over one scan: the shape tests in the engine's spelling, the type pattern of the columns whose distinct values the engine cannot count, and the type pattern of the columns it cannot count at all, left out where it counts every type. Left out where the engine composes no profile. */
export interface ProfileComposition {
  readonly shapeTests: ProfileShapeTests;
  readonly incomparableType: ProfileTypePattern;
  readonly uncountableType?: ProfileTypePattern;
}

/** The shape tests of a table profile, each a function over an already quoted column reference named by its slot: emailShapeTest and digitRunShapeTest. */
export interface ProfileShapeTests {
  readonly email: FunctionName;
  readonly digitRun: FunctionName;
}

/** A pattern a column's type name is tested with anywhere in the name, so it is not anchored: its source and flags as JavaScript's RegExp reads them, which must compile. */
export interface ProfileTypePattern {
  readonly source: string;
  /** No flag, i, u or iu: a flag that remembers where a match stopped is not one a type pattern takes. */
  readonly flags: "" | "i" | "u" | "iu";
}

/** How the engine reads the estimates it already holds about its tables, as the catalog read's statistics kind, so it is stated only beside a catalog read; left out where the engine reads none. */
export interface StatisticsReading {
  /** The statement that asks whether the engine holds any statistics, sent as a plain read; left out where none is needed. */
  readonly probe?: string;
  /** The function that builds the estimates from the statistics read's rows, named by its slot, statisticsBuild. */
  readonly build: FunctionName;
  /** The engine's absolute limit, said once ahead of the estimates; left out where it has none to say. */
  readonly limitNote?: string;
}

/** How the engine's grounding capture reads its catalog, through its catalog read, so it is stated only beside one; null where the provider describes its own schema instead. */
export type CatalogCapture = {
  /** The catalog kinds the capture reads, in statement order, each once. */
  readonly kinds: readonly CatalogKind[];
  /** The function that builds the captured tables from the rows of each kind, named by its slot, captureBuild. */
  readonly build: FunctionName;
  /** The engine's own word for what a relation is, each mapped onto the object kind the provider declares, in the order Studio's overlay holds them; each word once. */
  readonly kindWords: readonly CaptureKindWord[];
} | null;

/** Which inventory a catalog read asks for. */
export type CatalogKind = "columns" | "relations" | "indexes" | "statistics";

/** One word the engine's catalog answers for what a relation is, a letter, then up to 63 letters, digits or underscores, and the object kind the provider declares for it. */
export interface CaptureKindWord {
  readonly word: string;
  readonly kind: ObjectKindId;
}

/** The statement language family agent mode sends, by its name, left out where agent mode sends the engine no statement. */
export type StatementLanguage = string;

/** A statement language's name: a lower-case letter, then up to 31 lower-case letters or digits, the form of a fence tag. */
export type StatementLanguageName = string;

/** The statement language the engine speaks, as data, left out where the engine speaks SQL or no statement language. name: the language's name, equal to agent.statementLanguage where that is stated. confirmation: what the confirmation gate reads of a statement in the language. agent: what agent mode reads of a statement in the language, or null where agent mode sends it none. */
export interface StatementLanguageData {
  readonly name: StatementLanguageName;
  readonly confirmation: StatementConfirmation;
  readonly agent: StatementLanguageAgent;
}

/** What the confirmation gate reads of a statement in the language. operations: the operations that ask a confirmation, under the console-route reader the route classes that ask. reader: the kind of reader that names the operations a statement runs, one of core's or the package's own. function: the package's confirmation reader at the function table, stated exactly where reader is package-function. decidesAlone: true where the reader's answer is the gate's whole answer, left out where it is not. safetyAnalysis: true where Studio may send the language's statements to the AI safety analysis, left out where it may not. maxTextBytes: the most UTF-8 bytes a statement may hold, or null where the language bounds none. */
export interface StatementConfirmation {
  readonly operations: readonly OperationName[];
  readonly reader: OperationReaderKind;
  readonly function?: FunctionName;
  readonly decidesAlone?: true;
  readonly safetyAnalysis?: true;
  readonly maxTextBytes: number | null;
}

/** What agent mode reads of a statement in the language, as data only, or null where agent mode sends the language no statement. request: the form core admits a model-written request by before the provider reads it, and the package's reader of a request it admits where it names one. text: the words agent mode says the language in. mcp: the MCP statement tool the language is served as, left out where it has none. readings: the curated readings agent mode may take on the language's engines with input the model writes, one to four, absent read as none; added to the schema later, and Studio validates them, offers each reading as its tool in its workflow and runs it through the engine's read-only statement session, reads back the events and refusal codes they state and judges a run by their goal rules. card: the one recommendation card recommend_change offers in the workflow of the reading it names, absent read as none; added to the schema later, and Studio validates it, offers it in that workflow alone, checks a call's evidence against the run before the package's check is called with the card's values, records an accepted card flat under its change word and shows it in the timeline, and counts it in the reading's cited bar. The form is the agent's admission, never the boundary: the provider reads every request with its own reader before it sends anything, and the engine's structural boundary bounds what it sends. */
export type StatementLanguageAgent = {
  readonly request: AgentRequestForm;
  readonly text: AgentLanguageText;
  readonly mcp?: AgentMcpTool;
  readonly readings?: readonly AgentCuratedReading[];
  readonly card?: AgentRecommendationCard;
} | null;

/** One curated reading agent mode may take on the language's engines with input the model writes, answered by the package's agent.reading call on the engine's read-only statement session, as data only. Studio fixes the rest: risk class 1, the data-read access level, no approval and no dry run, the operation id <language>.<id>.read, the agent's read-only budget, machine redaction, and one audited call and one charge per reading. id: the reading's name in its language, a lower-case letter then up to 23 lower-case letters or digits, never query. cost: light or heavy, what one call is charged. rowCeiling: the most rows one reading may carry, from 1 to 1,000; a reading past it, or past the run's byte budget, is refused in the reading's own advice and none of it is kept. input: the fields the model writes, one to four. tool: the evidence tool the reading is offered as. text: the reading's own words. refusals: the refusals the reading may answer, one to four, left out where it answers none. evidence: what a reading that answered rows writes. workflow: the workflow whose evidence the reading is, with that workflow's words. goal: the rule a run of that workflow is judged by. A stored code, event kind, verifier or shortfall id is read back by its language for as long as a run's ledger holds it, so a package never renames or drops one, and a changed meaning takes a new one. */
export interface AgentCuratedReading {
  readonly id: string;
  readonly cost: "light" | "heavy";
  readonly rowCeiling: number;
  readonly input: readonly AgentReadingField[];
  readonly tool: AgentReadingTool;
  readonly text: AgentReadingTexts;
  readonly refusals?: readonly AgentReadingRefusal[];
  readonly evidence: AgentReadingEvidence;
  readonly workflow: AgentReadingWorkflow;
  readonly goal: AgentReadingGoal;
}

/** One field of a curated reading's input, which the model writes and Studio checks before the package is called. name: the field's key, a lower-case letter then up to 31 lower-case letters or digits, so a text fills it by name; never kind, artifact, atMs, rows, ceiling or allowed, nor a member every object inherits, since an evidence event a language module writes holds its values beside those members and a text fills the values beside its own; Studio stores a curated reading's event with the values under values, apart from its members. kind: text, a string of 1 to maxLength UTF-16 code units that is not blank and holds no control character, line or paragraph separator or bidi format character, or dnsLabel, a DNS label (RFC 1123): 1 to 63 lower-case letters, digits or hyphens, starting and ending with a letter or a digit, or request, one request of the language's own request form (request of the language's agent part), which Studio admits by that form and then by the package's reader the form names before the reading is called, so a request field is stated only where the form names a reader (agent-reading-request-field-without-reader) and at most once in a reading (agent-reading-request-field-repeated); the form's maxCharacters bounds it, it may span lines, and no text fills it. required: whether the model must write it. maxLength: the longest text, from 1 to 1,024, stated exactly for a text field. */
export interface AgentReadingField {
  readonly name: string;
  readonly kind: "text" | "dnsLabel" | "request";
  readonly required: boolean;
  readonly maxLength?: number;
}

/** The evidence tool a curated reading is offered as, in its workflow alone. name: lower-case words joined by underscores, two to four of them, never a tool of Studio's own and never another reading's of the language. description: the tool's description, a paragraph filled with no value, naming no tool the workflow is not offered. */
export interface AgentReadingTool {
  readonly name: string;
  readonly description: AgentReadingParagraph;
}

/** A curated reading's own words: label, what the timeline calls one reading, a line filled with the input fields by name; overCeiling, the advice past the row ceiling, a paragraph filled with ceiling, the reading's ceiling; overBudget, the advice past the run's byte budget, a paragraph filled with allowed, the bytes the run may carry. */
export interface AgentReadingTexts {
  readonly label: AgentReadingLine;
  readonly overCeiling: AgentReadingParagraph;
  readonly overBudget: AgentReadingParagraph;
}

/** One refusal a curated reading may answer, the engine's fact rather than a failure of the read, stored in a run's ledger by its code. code: upper-case letters, digits and underscores, 3 to 48 of them, never one of Studio's and never another refusal's of the language. text: what the model is told, a paragraph filled with no value, naming no tool the workflow is not offered. headline: what the timeline calls the refusal, a line filled with no value. event: the event the refusal writes, absent where it writes none. */
export interface AgentReadingRefusal {
  readonly code: string;
  readonly text: AgentReadingParagraph;
  readonly headline: AgentReadingLine;
  readonly event?: AgentReadingRefusalEvent;
}

/** The event a refusal of a curated reading writes, stored with the input values by field name. kind: its kind, as agentReadingEvidence's event. timeline: what the timeline says of it, each text filled with the input fields by name. priorProgress: what a resumed run is told of it, a paragraph filled with the input fields by name. */
export interface AgentReadingRefusalEvent {
  readonly kind: AgentReadingEventKind;
  readonly timeline: AgentReadingTimeline;
  readonly priorProgress: AgentReadingParagraph;
}

/** The kind of an event a curated reading writes: two to four lower-case words joined by hyphens, never a kind of Studio's own and never another event's of the language. */
export type AgentReadingEventKind = string;

/** What the timeline says of an event a curated reading writes: headline and detail, each a line. */
export interface AgentReadingTimeline {
  readonly headline: AgentReadingLine;
  readonly detail: AgentReadingLine;
}

/** What a curated reading that answered rows writes, its artifact the evidence a report cites. event: the kind of the event it writes, stored with the artifact and the input values by field name. timeline: what the timeline says of it, each text filled with the input fields by name and rows, the rows it answered. priorProgress: what a resumed run is told of it, a paragraph filled with the input fields by name and artifact, its artifact id. heldNotice: what a run is told the moment it holds the reading, a paragraph filled with no value, naming no tool the workflow is not offered, absent where it is told nothing. */
export interface AgentReadingEvidence {
  readonly event: AgentReadingEventKind;
  readonly timeline: AgentReadingTimeline;
  readonly priorProgress: AgentReadingParagraph;
  readonly heldNotice?: AgentReadingParagraph;
}

/** The workflow whose evidence a curated reading is, one reading to a workflow in a language, offered run_read_query, the reading's tool and compose_report, and recommend_change where the language's recommendation card names the reading. type: query-optimization or database-assessment. classifierDescription: the question the workflow answers, as the classifier reads it, a line. objective: the run's objective, a paragraph. planStatement: what a plan of the workflow hands back, as agentTextPlanStatement, absent where it is the shared plan's. toolRule: the workflow's rules for its tools, a paragraph naming no tool the workflow is not offered. Each text is filled with no value. */
export interface AgentReadingWorkflow {
  readonly type: "query-optimization" | "database-assessment";
  readonly classifierDescription: AgentReadingLine;
  readonly objective: AgentReadingParagraph;
  readonly planStatement?: AgentTextPlanStatement;
  readonly toolRule: AgentReadingParagraph;
}

/** The rule a run of a curated reading's workflow is judged by. verifier: the rule's id, agent-<workflow type>-<language name>.<version>, stored in a run's header. bar: held, the investigation baseline with the reading's artifacts counted though empty, then at least one reading held; or cited, the same, then a report claim citing one. shortfalls: what the rule reports when a run falls short. */
export interface AgentReadingGoal {
  readonly verifier: string;
  readonly bar: "held" | "cited";
  readonly shortfalls: AgentReadingShortfalls;
}

/** The shortfalls a curated reading's rule reports, each stored in a run's verdict by its id. none: no reading was held. uncited: readings were held and the report cites none, stated exactly where the bar is cited. unavailable: no reading was held and a refusal's event says the engine could not answer one, stated exactly where a refusal of the reading writes an event. */
export interface AgentReadingShortfalls {
  readonly none: AgentReadingShortfall;
  readonly uncited?: AgentReadingShortfall;
  readonly unavailable?: AgentReadingFactShortfall;
}

/** A shortfall the model can act on. id: two to five lower-case words joined by hyphens, never a shortfall of Studio's own and never another shortfall's of the language. sentence: what the verdict says of it, a line. notice: what the run is told when its report is held for it, a paragraph naming no tool the workflow is not offered. Each text is filled with no value. */
export interface AgentReadingShortfall {
  readonly id: AgentReadingShortfallId;
  readonly sentence: AgentReadingLine;
  readonly notice: AgentReadingParagraph;
}

/** A shortfall the engine's fact causes, which the model cannot act on, so the run is told nothing of it. id: as agentReadingShortfall's. sentence: what the verdict says of it, a line filled with no value. */
export interface AgentReadingFactShortfall {
  readonly id: AgentReadingShortfallId;
  readonly sentence: AgentReadingLine;
}

/** A shortfall's id: two to five lower-case words joined by hyphens. */
export type AgentReadingShortfallId = string;

/** A short text of a curated reading, sent to the model or shown as written: a string, or a list of up to 16 parts joined with nothing between them, a part being a string or a fill, its string parts together at most 256 UTF-16 code units with no control or direction character (as agentTextString). A text holds a fill only where its description names the value. */
export type AgentReadingLine = AgentReadingLineString | readonly AgentReadingLinePart[];

/** One part of a line: a string, or a fill. */
export type AgentReadingLinePart = AgentReadingLineString | AgentTextFill;

/** The words of a line or of a part of one: 1 to 256 UTF-16 code units with no control or direction character (as agentTextString). */
export type AgentReadingLineString = string;

/** A long text of a curated reading, sent to the model or shown as written: a string, or a list of up to 16 parts joined with nothing between them, a part being a string or a fill, its string parts together at most 2,048 UTF-16 code units with no control or direction character (as agentTextString). A text holds a fill only where its description names the value. */
export type AgentReadingParagraph = AgentReadingParagraphString | readonly AgentReadingParagraphPart[];

/** One part of a paragraph: a string, or a fill. */
export type AgentReadingParagraphPart = AgentReadingParagraphString | AgentTextFill;

/** The words of a paragraph or of a part of one: 1 to 2,048 UTF-16 code units with no control or direction character (as agentTextString). */
export type AgentReadingParagraphString = string;

/** The one recommendation card of the language, as data only: the change recommend_change records in the workflow of the curated reading the card names, and nowhere else. Studio fixes the rest, the same for every card: the tool is recommend_change; a call carries change, the card's word, the fields the card states, rationale, a text that is not empty, and evidence, at least one reference, each verified against the run's ledger before the package's check is called; the check is handed a frozen copy of the stated fields alone; the stored event is {kind: recommendation, change, the fields by name, rationale, evidence}, flat; nothing is applied and nothing is handed to an editor. change: the word a stored event carries. reading: the id of a curated reading of the language under the cited bar, whose workflow offers the card. tool: what the model is told of recommend_change, Studio's evidence contract appended. fields: what the model writes, one to eight at the top, at most sixteen leaves in all. check: the package's check of a card's fields at the function table, answered by checkRefusals. text: what the model is told once a card is recorded and when a run resumes. timeline: what the timeline shows of a recorded card. A stored word and a stored field are read back by the language for as long as a run's ledger holds them, so a package never renames, drops or narrows one, and a changed card takes a new word. */
export interface AgentRecommendationCard {
  readonly change: AgentCardChange;
  readonly reading: string;
  readonly tool: AgentCardTool;
  readonly fields: readonly AgentCardField[];
  readonly check: FunctionName;
  readonly checkRefusals: AgentCardCheckRefusals;
  readonly text: AgentCardTexts;
  readonly timeline: AgentCardTimeline;
}

/** The word a recommendation card's stored event carries as its change: one to three lower-case words joined by hyphens, at most 32 characters, never a change word of Studio's own card. */
export type AgentCardChange = string;

/** What the model is told of recommend_change in the workflow of the reading the card names. description: a paragraph filled with no value, naming no tool that workflow is not offered; Studio appends its evidence contract. */
export interface AgentCardTool {
  readonly description: AgentReadingParagraph;
}

/** A field at the top of a recommendation card: a leaf, or a group whose fields are leaves or groups of leaves. */
export type AgentCardField = AgentCardLeaf | AgentCardGroup;

/** A group at the top of a recommendation card: a record of exactly its stated fields, always written, one to four fields, each a leaf or a group of leaves. name: as agentCardLeaf's. kind: group. */
export interface AgentCardGroup {
  readonly name: AgentCardFieldName;
  readonly kind: "group";
  readonly fields: readonly AgentCardGroupField[];
}

/** A field of a group at the top of a recommendation card: a leaf, or a group of leaves. */
export type AgentCardGroupField = AgentCardLeaf | AgentCardLeafGroup;

/** A group of leaves, the deepest a recommendation card's fields go: a record of exactly its stated leaves, always written, an empty record where every leaf is optional and none is written, one to four leaves. name: as agentCardLeaf's. kind: group. */
export interface AgentCardLeafGroup {
  readonly name: AgentCardFieldName;
  readonly kind: "group";
  readonly fields: readonly AgentCardLeaf[];
}

/** A value of a recommendation card the model writes, read by the rule of a curated reading's input field (agentReadingField). name: the field's key in a stored event, unique in its level; at the top never kind, atMs, change, rationale, evidence, statement or artifact, the members a stored event holds beside the fields, and at any level never a member every object inherits. kind: text, a string of 1 to maxLength UTF-16 code units that is not blank and holds no control character, line or paragraph separator or bidi format character, or dnsLabel, a DNS label (RFC 1123). required: whether the model must write it. maxLength: the longest text, from 1 to 1,024, stated exactly for a text field. */
export interface AgentCardLeaf {
  readonly name: AgentCardFieldName;
  readonly kind: "text" | "dnsLabel";
  readonly required: boolean;
  readonly maxLength?: number;
}

/** The name of a recommendation card's field: a lower-case letter, then up to 31 letters or digits. */
export type AgentCardFieldName = string;

/** The refusals a recommendation card's check is answered by, each a declared code and sentence, so every word the model reads is the language's data: failed, the refusal Studio answers where the check throws, answers outside its form, or answers a code or a field the card does not state; answered, the closed list of the refusals the check answers by code, up to 16, no code twice over failed and answered. */
export interface AgentCardCheckRefusals {
  readonly failed: AgentRequestRefusal;
  readonly answered: readonly AgentRequestRefusal[];
}

/** What the model is told of a recommendation card, each told in the workflow of the reading the card names and naming no tool that workflow is not offered: recorded, once a card is recorded; priorProgress, when a run resumes after one was. Each is a card paragraph filled with the card's required leaves by path. */
export interface AgentCardTexts {
  readonly recorded: AgentCardParagraph;
  readonly priorProgress: AgentCardParagraph;
}

/** What the timeline shows of a recorded recommendation card: headline and caveat, lines filled with no value, the caveat shown after the card's rationale; quoted, the change as the person reads it, shown quoted and offered to the clipboard, a card paragraph filled with the card's required leaves and its groups of leaves by path. A group of leaves is written by Studio's one rule: each leaf in its stated order as its name, a space and its value, a leaf not written as its name and unset, joined by a comma and a space, or unset alone where no leaf is written. */
export interface AgentCardTimeline {
  readonly headline: AgentReadingLine;
  readonly caveat: AgentReadingLine;
  readonly quoted: AgentCardParagraph;
}

/** A long text of a recommendation card: a string, or a list of up to 16 parts joined with nothing between them, a part being a string or a card fill, its string parts together at most 2,048 UTF-16 code units with no control or direction character (as agentTextString). A text holds a fill only where its description names the value. */
export type AgentCardParagraph = AgentReadingParagraphString | readonly AgentCardParagraphPart[];

/** One part of a card paragraph: a string, or a card fill. */
export type AgentCardParagraphPart = AgentReadingParagraphString | AgentCardFill;

/** A value of a recommendation card Studio fills into a text: fill, the path of a field, its names from the top joined by dots, at most three of them. */
export interface AgentCardFill {
  readonly fill: string;
}

/** The MCP statement tool a language is served as, as data only; the agent part leaves it out where the language has none. tool: the tool's name, run_, a lower-case word and _read, _query or _command. holdsNoTables: true where the language's engines hold no object inspect_schema lists, so inspect_schema refuses them by name and points to this tool. text: the tool's words. leastTimeout: the least timeout a call takes, with the reason a smaller one is refused, left out where the shared least holds. answersWarnings: true where the tool's answers carry the provider's warnings, left out where an answer carries none. withholdsDatabase: true where a connection's database setting is a stored value list_connections leaves out, left out where list_connections keeps it. Studio fixes the rest of the tool: it takes the request as a non-empty string under statement, takes no database key and no offset, refuses an input key it does not name, and fences the request with the language's request form. */
export interface AgentMcpTool {
  readonly tool: string;
  readonly holdsNoTables: boolean;
  readonly text: AgentMcpText;
  readonly leastTimeout?: AgentMcpLeastTimeout;
  readonly answersWarnings?: true;
  readonly withholdsDatabase?: true;
}

/** The least timeout an MCP statement tool's call takes: ms, the least in milliseconds, above the shared least of 500 and at most the 10,000 a call that names no timeout runs under, so that call is never below it; why, the reason a smaller timeout is refused, filled with no value. */
export interface AgentMcpLeastTimeout {
  readonly ms: number;
  readonly why: AgentText;
}

/** The words of a language's MCP statement tool, each a text: title, the tool's title, filled with no value; description, the tool's description up to the notice Studio closes it with, filled with engines, the served engines' names, and limits, the result limits every statement tool shares as one clause with no closing full stop; fewerFields, how a result cut by its size fits more rows, as the opening of a clause, filled with no value; readPast, how to read past the rows a cut result returned, as the end of a sentence that starts To, filled with shown, the number of rows it returned, one text for every cut and count; readPastByCount, the same way past a cut result as a text for one row and a text for more, read for either cut; readPastByCut, the same way past a cut result as a text for each cut and count; exactly one of readPast, readPastByCount and readPastByCut is stated; rowOverCap, the answer when even the first row does not fit the result limit, filled with no value. What a refused request never reached is text.copy.reached. */
export interface AgentMcpText {
  readonly title: AgentText;
  readonly description: AgentText;
  readonly fewerFields: AgentText;
  readonly readPast?: AgentText;
  readonly readPastByCount?: AgentMcpReadPastCount;
  readonly readPastByCut?: AgentMcpReadPastByCut;
  readonly rowOverCap: AgentText;
}

/** How to read past the rows a cut result returned, by why the result was cut: maxRows, where max_rows cut it, the one cut raising max_rows can help; resultBytes, where the result's size cut it. Each is read as the end of a sentence that starts To. */
export interface AgentMcpReadPastByCut {
  readonly maxRows: AgentMcpReadPastCount;
  readonly resultBytes: AgentMcpReadPastCount;
}

/** A way past a cut result, by the number of rows the cut result returned: one, the text where it returned one row, filled with no value; many, the text for any other number, filled with shown, the number of rows it returned. */
export interface AgentMcpReadPastCount {
  readonly one: AgentText;
  readonly many: AgentText;
}

/** The words agent mode says a language in, each a text: copy, the words its rules name the language's parts by; investigation, the investigation workflow's words; dataAnalysis, the data analysis workflow's words, absent where the language offers no such workflow; posture, what the safety strip says of a run; grounding, what a run is told of what it holds; advice, what a refused read is told. A text holds a value Studio fills only where its description names it. writtenIn is not a text: the words the language's statements are written in, absent where agent mode and a statement plan name none. */
export interface AgentLanguageText {
  readonly copy: AgentTextCopy;
  readonly investigation: AgentTextInvestigation;
  readonly dataAnalysis?: AgentTextDataAnalysis;
  readonly posture: AgentTextPosture;
  readonly grounding: AgentTextGrounding;
  readonly advice: AgentTextAdvice;
  readonly writtenIn?: AgentTextWrittenIn;
}

/** The words the run's rules name the language's parts by, each filled with no value: subject, what a run investigates; noun, what one request is called; writes, what the boundary refuses; reached, what a refused request never reaches; defect, what a policy refusal is not a defect in. */
export interface AgentTextCopy {
  readonly subject: AgentText;
  readonly noun: AgentText;
  readonly writes: AgentText;
  readonly reached: AgentText;
  readonly defect: AgentText;
}

/** The investigation workflow's words, each filled with no value: classifierDescription, the question the workflow answers, as the classifier reads it; objective, the run's objective; toolDescription, the description of the run_read_query tool, in every workflow of the language that holds it; toolRule, the workflow's rules for its tools. planDeliverable is not a text: prose where the language's plan is prose, inherits where it is the shared plan, absent read as inherits. */
export interface AgentTextInvestigation {
  readonly classifierDescription: AgentText;
  readonly objective: AgentText;
  readonly toolDescription: AgentText;
  readonly toolRule: AgentText;
  readonly planDeliverable?: "inherits" | "prose";
}

/** The data analysis workflow's words, each filled with no value; a language that states the group is offered the workflow, with the tools run_read_query, present_answer and compose_report, and one that states none is not: classifierDescription, the question the workflow answers, as the classifier reads it; objective, the run's objective; toolRule, the workflow's rules for reading and for presenting the answer with present_answer, which it names, read before Studio's own presentation contract and report rules, which follow it after one space. planStatement is not a text: what a plan of the workflow hands back, the words a plan's statement contract names it by after its colon and before a full stop, absent where it is the shared plan's. The workflow's run_read_query is the investigation's, described by its toolDescription. */
export interface AgentTextDataAnalysis {
  readonly classifierDescription: AgentText;
  readonly objective: AgentText;
  readonly toolRule: AgentText;
  readonly planStatement?: AgentTextPlanStatement;
}

/** What a plan of a workflow hands back, the words a plan's statement contract names it by after its colon and before a full stop: one line of up to 256 UTF-16 code units with no control or direction character (as agentTextString), a string and never a list of parts or a fill. */
export type AgentTextPlanStatement = string;

/** What the safety strip says of an agent-mode run, each filled with rows, the most rows a read answers, and seconds, the most seconds a read runs: qualifier, the words beside the pill; title, the popover's heading; body, the popover's text; handover, what the editor hand-over consents to. plan: the plan posture's words, left out where the shared plan posture holds. */
export interface AgentTextPosture {
  readonly qualifier: AgentText;
  readonly title: AgentText;
  readonly body: AgentText;
  readonly handover: AgentText;
  readonly plan?: AgentTextPlanPosture;
}

/** What the safety strip says of a plan-mode run, each filled with no value: qualifier, the words beside the pill; title, the popover's heading; body, the popover's text. */
export interface AgentTextPlanPosture {
  readonly qualifier: AgentText;
  readonly title: AgentText;
  readonly body: AgentText;
}

/** What a run is told of what it holds: omissionAdvice, how to read what the inventory left out, filled with no value; ungrounded, what a run with no inventory is told after the reason, filled with noun, what the inventory calls one of its objects. ungroundedPlanning is not a text: where the language's engine is never listed, the sentences a statement plan with no inventory is told, joined with one space, before the statement contract without its inventory sentences, in place of the shared no-inventory refusal: one to eight sentences, each a string as agentTextString and never a list of parts or a fill, naming a tool of Studio's agent only as an absence, since a plan holds none; absent, such a plan is told the shared refusal. */
export interface AgentTextGrounding {
  readonly omissionAdvice: AgentText;
  readonly ungrounded: AgentText;
  readonly ungroundedPlanning?: readonly AgentTextString[];
}

/** What a refused read is told: rowCap, for a read refused past the row budget, filled with allowed, the most rows it may ask for; shape, for a read whose shape the policy refuses, filled with no value. */
export interface AgentTextAdvice {
  readonly rowCap: AgentText;
  readonly shape: AgentText;
}

/** One text, sent to the model and shown to users as written: a string, or a list of parts joined with nothing between them, a part being a string or a fill that Studio replaces with the value it names. */
export type AgentText = AgentTextString | readonly AgentTextPart[];

/** One part of a text: a string, or a fill. */
export type AgentTextPart = AgentTextString | AgentTextFill;

/** The words of a text or of a part, as written: up to 8192 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type AgentTextString = string;

/** The words the language's statements are written in, which agent mode says as "Write every statement in <writtenIn>." and a statement plan as "Write it in <writtenIn>.", only for a run whose engine's register row grants the language: one line of up to 2048 UTF-16 code units with no control or direction character (as agentTextString), a string and never a list of parts or a fill. */
export type AgentTextWrittenIn = string;

/** A value Studio fills into a text: fill, the value's name, one the text's description names. */
export interface AgentTextFill {
  readonly fill: string;
}

/** The form a model-written request in the language is admitted by: a JSON object form, or a text form whose whole reading is the package's reader. The form answers first, and a request it admits is then read by the reader where the form names one. */
export type AgentRequestForm = AgentRequestObjectForm | AgentRequestTextForm;

/** A request written as one JSON object, admitted in one fixed order, the first failing step answering its refusal: longer than maxCharacters UTF-16 code units; blank; no JSON object; a repeated key; a key outside keys; with a selector, no read whose value is the selector key's own value; each common check in order; each key the read refuses, present; each check of the read in order; and then, where the form names a reader, the reader's answer. No refusal quotes the request, and a default is never applied to the answer. */
export interface AgentRequestObjectForm {
  /** The request's kind: json-object, a request written as one JSON object. */
  readonly kind: "json-object";
  /** The most UTF-16 code units a request may hold, as String.length counts them. */
  readonly maxCharacters: number;
  readonly refusals: AgentRequestRefusals;
  /** The closed set of the keys a request may write. */
  readonly keys: readonly AgentRequestKeyName[];
  readonly selector: AgentRequestSelector;
  /** The key checks every request meets, in order. */
  readonly common: readonly AgentRequestKeyCheck[];
  /** The reads the selector names, each with the keys it refuses and checks; empty where the form has no selector. */
  readonly reads: readonly AgentRequestRead[];
  /** The package's reader of a request the form admits, at the function table, stated with readerRefusals or not at all. With a reader, a key may be left to it with no rule of the form. */
  readonly reader?: FunctionName;
  readonly readerRefusals?: AgentRequestReaderRefusals;
}

/** A request written as text, admitted in one fixed order, the first failing step answering its refusal: longer than maxCharacters UTF-16 code units; blank; and then the reader's answer. No refusal quotes the request. */
export interface AgentRequestTextForm {
  /** The request's kind: text, a request the package's reader reads whole. */
  readonly kind: "text";
  /** The most UTF-16 code units a request may hold, as String.length counts them. */
  readonly maxCharacters: number;
  readonly refusals: AgentRequestTextRefusals;
  /** The package's reader of a request the form admits, at the function table. */
  readonly reader: FunctionName;
  readonly readerRefusals: AgentRequestReaderRefusals;
  /** The package's check of a request the form and the reader admitted, and of a plan draft, against the run's captured inventory, at the function table. */
  readonly inventoryCheck?: FunctionName;
}

/** The refusals of the steps every text request meets: tooLong, a request longer than the bound; empty, a blank request. */
export interface AgentRequestTextRefusals {
  readonly tooLong: AgentRequestRefusal;
  readonly empty: AgentRequestRefusal;
}

/** The refusals a request's reader is answered by, each a declared code and sentence, so every word the model reads is the language's data: failed, the refusal Studio answers where the reader throws, answers outside its form or answers a code it does not list; answered, the closed list of the refusals the reader answers by code. */
export interface AgentRequestReaderRefusals {
  readonly failed: AgentRequestRefusal;
  readonly answered: readonly AgentRequestRefusal[];
}

/** The refusals of the steps every request meets: tooLong, a request longer than the bound; empty, a blank request; notAnObject, a request that is no JSON object; repeatedKey, a key written twice; unknownKey, a key outside the closed set. */
export interface AgentRequestRefusals {
  readonly tooLong: AgentRequestRefusal;
  readonly empty: AgentRequestRefusal;
  readonly notAnObject: AgentRequestRefusal;
  readonly repeatedKey: AgentRequestRefusal;
  readonly unknownKey: AgentRequestRefusal;
}

/** One refusal of a request, answered as written: code, lower-case words joined by single hyphens, up to 32 characters; sentence, what the model reads and a user is shown, up to 4096 characters with no control character (U+0000 to U+001F, U+007F to U+009F), no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export interface AgentRequestRefusal {
  readonly code: string;
  readonly sentence: string;
}

/** A key a request may write: a lower-case letter, then up to 63 letters, digits or underscores. */
export type AgentRequestKeyName = string;

/** The key whose string value names the read, and the refusal of a request whose value there is absent, no string or no read's value; null where the form names no read and its common checks are its whole rule. */
export type AgentRequestSelector = {
  readonly key: AgentRequestKeyName;
  readonly refusal: AgentRequestRefusal;
} | null;

/** One read the selector names: value, the selector's value naming it; refuses, the keys it refuses when present, in order; checks, the key checks it meets after the common ones, in order. */
export interface AgentRequestRead {
  readonly value: string;
  readonly refuses: readonly AgentRequestRefusedKey[];
  readonly checks: readonly AgentRequestKeyCheck[];
}

/** A key a read refuses, and the refusal of a request that writes it. */
export interface AgentRequestRefusedKey {
  readonly key: AgentRequestKeyName;
  readonly refusal: AgentRequestRefusal;
}

/** One key's check: key, the key; absent, the refusal of a request that does not write it, or null where it is optional; rule, the rule its value meets. */
export interface AgentRequestKeyCheck {
  readonly key: AgentRequestKeyName;
  /** The refusal of a request that does not write the key, or null where the key is optional. */
  readonly absent: AgentRequestRefusal | null;
  readonly rule: AgentRequestRule;
}

/** The rule a key's value meets: one of a closed list of strings, an integer in a range, or a name of bounded length over ranges of characters. */
export type AgentRequestRule = AgentRequestEnumeration | AgentRequestInteger | AgentRequestName;

/** A value that is a string among values, else the refusal. */
export interface AgentRequestEnumeration {
  readonly kind: "enumeration";
  readonly values: readonly string[];
  readonly refusal: AgentRequestRefusal;
}

/** A value that is a JSON number holding an integer from minimum to maximum, else the refusal; a JSON null is refused, never read as the default. default: the value a read takes where the key is absent, left out where it takes none; it never changes the admission's answer. */
export interface AgentRequestInteger {
  readonly kind: "integer";
  readonly minimum: number;
  readonly maximum: number;
  readonly default?: number;
  readonly refusal: AgentRequestRefusal;
}

/** A value that is a well-formed string of minLength to maxLength code points, each within one of the character ranges, else the refusal, so a lone surrogate is refused whatever the ranges; then each refused group in order answers its refusal for a name it lists, a name opening with a prefix it lists, or a name containing a text it lists, anywhere. Ranges and a length, never a pattern, so reading a name takes time linear in its length. */
export interface AgentRequestName {
  readonly kind: "name";
  readonly characters: readonly AgentRequestCharacterRange[];
  readonly minLength: number;
  readonly maxLength: number;
  readonly refused: readonly AgentRequestRefusedNames[];
  readonly refusal: AgentRequestRefusal;
}

/** The characters from one code point to another, both included, each written as that one character. */
export interface AgentRequestCharacterRange {
  readonly from: string;
  readonly to: string;
}

/** Names a name rule refuses although its characters and length admit them: names, the exact names; prefixes, the openings; contains, texts of one to eight code points a name holds anywhere, read after names and prefixes, left out where the rule refuses no such text; refusal, the answer to any of them. */
export interface AgentRequestRefusedNames {
  readonly names: readonly string[];
  readonly prefixes: readonly string[];
  readonly contains?: readonly string[];
  readonly refusal: AgentRequestRefusal;
}

/** An operation a statement runs: words separated by single spaces, each a letter, then letters, digits, underscores, dots, colons or hyphens. */
export type OperationName = string;

/** The reader of the operations a statement runs: one of core's engine-neutral readers, or the package's own. names-no-operation: the language is a request language whose statements name no operation, so the reader names none. console-route: the language is the console the same engine states as data (editor.language.consoleData), and the reader names the class of the one route a statement matches, read with the console's own grammar; it names nothing, so the gate asks, for a statement the grammar refuses, whose path parameter, decoded, is not one plain segment, or whose canonical form, each path parameter percent-encoded from its decoded value as a package sends it, matches another route. Under console-route, operations lists exactly the route classes other than read that ask, every such class a route of the table states among them, and maxTextBytes is the dialect's maxTextBytes. package-function: the function the package's table exports by the name function states, which Studio calls on its server only, handed the statement alone, and whose answer names only operations the language lists; Studio calls it only for a text of at most the SDK's CONFIRMATION_TEXT_MAX_BYTES and within maxTextBytes, only where the engine's register row reviewed the language data, and asks for a confirmation of every statement it is not called for, every failure of the call among them. */
export type OperationReaderKind = "names-no-operation" | "console-route" | "package-function";

/** The editor facts of the engine that are data: the keyword its open transaction is committed with, the consent card's deadline, the fence tags naming it, the explain format of its plans and the other formats a session may state it measured, how its plan is asked and drawn, its query dialect, the language its tabs are written and rendered in, and, where it states one, the pattern of the statements after which its object tree is re-read. The SQL text facts are sqlText, the SQL writing facts sqlWriting, the migration DDL facts migrationDdl and the facts of the SQL statements Studio writes and the agent is told to write sqlStatements. */
export interface Editor {
  /** The one word that keeps an open transaction on the engine, which the notice Studio shows when a statement left a transaction open and it was rolled back names: a letter, then up to 31 letters, digits or underscores. */
  readonly commitKeyword: string;
  readonly consentDeadline: ConsentDeadline;
  /** The fence tags, other than the engine's own id, that name the engine: a fenced block a model writes under one of them holds a statement for this engine. The engine's id is always a fence tag naming it, so it is never listed here, and a generic fence tag names no engine, so it is never listed either. Left out where no tag but the engine's id names it. */
  readonly fenceAliases?: readonly FenceTag[];
  readonly explainFormat?: ExplainFormat;
  /** The other explain formats a session of the engine may state it measured at open, its refinement's explain, where the engine's servers do not all accept one plan grammar: each a format as explainFormat writes one, never explainFormat itself and never one listed twice; stated only beside a stated explainFormat. Left out where every server accepts the declared format. Each is the package's own name for a plan grammar its session may state, admitted by its form as explainFormat is. */
  readonly explainFormatAlternatives?: readonly string[];
  readonly plan?: EditorPlan;
  readonly dialect: QueryDialectRow;
  readonly language: EditorLanguageFacts;
  readonly schemaRefresh?: SchemaRefreshPattern;
  /** Present where the engine withholds Studio's column profile from its SQL tables, because a profile's full-column scans cost what a click should not; absent where its query language's rule decides. */
  readonly withholdsColumnProfile?: true;
  /** Present where the engine withholds Studio's schema diagram, which draws its objects as tables and infers a relation from a column named after another table, because its objects are no such tables; absent where Studio offers the diagram wherever it offers the engine's object tree. */
  readonly withholdsSchemaDiagram?: true;
  readonly implicitCommit?: ImplicitCommit;
}

/** The chip and the sentence the agent's consent card shows for an engine whose long read ends differently from the others, or null where the engine has none. chip: the label in the card's bounds row. sentence: the paragraph under the card's box. */
export type ConsentDeadline = {
  readonly chip: string;
  readonly sentence: string;
} | null;

/** A markdown fence tag as Studio reads it, lower-cased: a lower-case letter, then up to 31 lower-case letters or digits, the form of an engine id. */
export type FenceTag = string;

/** The fence tags of a query language several engines speak: a block under one of them holds a query and names no engine, so no engine declares one as an alias. */
export type GenericFenceTag = "sql" | "cql";

/** The format of the engine's query plans, as the provider declares it for a connection it has not connected: a lower-case letter, then lower-case letters, digits and single hyphens, at most 32 characters: the package's own name for a plan grammar its session may state, admitted by its form, whose plan is asked and drawn as editor.plan declares. Left out where the engine offers no explain. */
export type ExplainFormat = string;

/** How the engine's plan is asked and drawn, stated only beside a stated explainFormat and stating at least one member; each function is named by its slot, called on Studio's server only and never in the browser. Left out, every member reads as left out: the plan is asked by request, drawn as rows, asked beside no run and never while the person types. */
export interface EditorPlan {
  /** The function that builds the plan statement of a statement in a plan mode, or declines it. Left out where the engine builds none: Studio builds nothing and asks the plan by request, the caller's own statement sent with the plan request, offered only where the engine's execute honours the request and a register row reviewed the grammar or the language, and, unless background is stated, only for a statement the run gate admits without asking. */
  readonly statement?: FunctionName;
  /** The function that draws the rows a plan statement answered as a plan. Left out where the engine draws none: Studio draws the rows by its own neutral row drawing, reading no member of a row by name. */
  readonly render?: FunctionName;
  /** Present where a plan asked beside a run is welcome, because the engine neither bills nor runs it; left out where Studio asks no plan beside a run. */
  readonly background?: true;
  /** Present where a plan may be asked while the person types; left out where Studio asks no plan while the person types. */
  readonly liveEstimate?: true;
}

/** A query dialect Studio's editor reads, a grammar of JSON or of a command line that is neither Studio's own JSON query language nor SQL: a lower-case letter, then up to 31 lower-case letters or digits; the engine names its own dialect, and its tabs open under that name. */
export type QueryDialect = string;

/** The engine's query dialect and what the editor offers for it, or null where the engine declares no dialect. name: the dialect, under whose name the editor opens the engine's tabs. offersColumnProfiling: true where the row offers Profile, left out where it offers none: beside the sql query language Profile is offered whatever the row says, and beside any other only where the row offers it and requestFunctions names a count function, the profile then read over the documents the Generate Query request reads and the total the count request answers. offersCodeGeneration: true where the code generator is offered, left out where it is not. offersCountQuery: true where Generate Count Query is offered, left out where it is not, never where generators states request templates, and, where requestFunctions is stated, exactly where it names a count function. withholdsSqlExport: true where the result export menu withholds SQL INSERT statements and CREATE TABLE DDL, because the engine's rows cannot become a table of a SQL database; left out where it offers them. historyMask: the flags whose values query history never keeps, left out where it keeps a statement as typed. generators: the requests a tree click and Generate Query write, as templates, left out where the dialect's requests are not stated as data. requestFunctions: the functions of the engine's own function table that write those two requests, Generate Count Query's where the row offers it, the request of each row action the engine's object model declares, and Generate Test Data's where the engine writes one of its own, stated only where generators is left out. */
export type QueryDialectRow = {
  readonly name: QueryDialect;
  readonly offersColumnProfiling?: true;
  readonly offersCodeGeneration?: true;
  readonly offersCountQuery?: true;
  readonly withholdsSqlExport?: true;
  readonly historyMask?: HistoryMask;
  readonly generators?: DialectRequests;
  readonly requestFunctions?: DialectRequestFunctions;
} | null;

/** The functions of the engine's own function table that write a dialect's requests, each called on Studio's server with the object's path, its columns, each column's name and type as the tree holds them (an empty list where the caller holds none), and a scope whose namesKey is true where the path names one key the key browser opened rather than the object the tree drew, whose readRanges are the object's readable pieces as the engine's tree answer listed them, left out where it listed none, and whose readOnly is true where the connection Studio serves is in read-only mode, and answering the request's text, at most 2097152 UTF-8 bytes holding no control character but a line feed (U+0000 to U+0009, U+000B to U+001F, U+007F to U+009F), no format character (Unicode category Cf) and no line or paragraph separator (U+2028, U+2029), or null where it writes none for that object. table: the request a tree click writes and runs on the user's behalf. select: the request Generate Query writes into a tab, not run. count: the request Generate Count Query writes into a tab, not run, called as the two above are, and named exactly where the row offers Generate Count Query. rowAction: the request a row action the engine's object model declares opens in a tab and runs, called instead with the object's path, the action's id and a scope whose kind is the object's kind, one the model declares the action for, and whose readOnly is the connection's read-only mode, and answering as the two others do; named exactly where the object model declares at least one row action. insert: the whole request Generate Test Data shows in its dialog to copy or run, its values written in the engine's own form, called instead with the object's path, its columns, a scope whose rows is the number of rows to write, from 1 to 100, whose unique is the names of the columns under a unique constraint, and whose readOnly is the connection's read-only mode, and Studio's value writer, which answers the text Studio's test data generator picks for a column, a name and a type, and answering as the others do; left out where Generate Test Data writes no request of the engine's own. */
export interface DialectRequestFunctions {
  readonly table: FunctionName;
  readonly select: FunctionName;
  readonly rowAction?: FunctionName;
  readonly count?: FunctionName;
  readonly insert?: FunctionName;
}

/** The requests a dialect whose tabs hold a JSON request writes, each as a template, stated only where they are stated as data. table: the request a tree click writes and runs on the user's behalf. select: the request Generate Query writes into a tab, not run. */
export interface DialectRequests {
  readonly table: RequestTemplate;
  readonly select: RequestTemplate;
}

/** One JSON request object Studio writes for an object, its members in this order: the member named objectMember, holding the object's name, the last segment of its path, where objectMember is not null; then one string member per entry of segments, holding that segment of the path, where the segment is present and not empty, and left out otherwise; then the members, each with its constant value. A template names an object member, segments or both; segments, where present, lists 1 to 8 entries, members lists at most 16, and no name appears twice. */
export interface RequestTemplate {
  readonly objectMember: RequestMemberName | null;
  readonly segments?: readonly RequestTemplateSegment[];
  readonly members: readonly RequestTemplateMember[];
}

/** One member of a request template filled from the clicked object's path: its name, and the index of the path segment it holds, from 0, the path's first segment, to 7. */
export interface RequestTemplateSegment {
  readonly name: RequestMemberName;
  readonly segment: number;
}

/** One member of a request template: its name and its constant value, a string of at most 256 characters, a safe integer, a boolean or null. */
export interface RequestTemplateMember {
  readonly name: RequestMemberName;
  readonly value: string | number | boolean | null;
}

/** A member name of a request template: a lower-case letter, then up to 63 letters, digits or underscores, so it is never an array index or __proto__ and a JavaScript object built from the template keeps its order and holds it as its own member. */
export type RequestMemberName = string;

/** The language the engine's query tabs are written and rendered in. queryLanguage: the query language the engine speaks; an engine with no dialect opens its tabs under the tab type Studio holds for that language, an engine with a dialect under the dialect's name, so no tab type is stated. monacoId: the Monaco language the tabs render in, one of Studio's editor languages, or the console or tokenizer this engine states as data under an id the installed Monaco does not register itself. accent: that language's accent. consoleData: the console dialect and its route table, stated as data where the language is a console dialect, which registers under its Monaco id, also its dialect id, so no second id is stated, and left out where it is none; Studio then draws, completes and refuses the console's request line from this data alone, and holds no code for the language. tokenizerData: the language's tokenizer, stated as data, only where consoleData is left out; Studio registers it under monacoId through Monaco's setTokensProvider, run by the SDK's tokenizer entry, and holds no code for the language. Stated beside one of Studio's editor languages, it is read for completion only, with completionData beside it: Studio registers nothing, keeps drawing and formatting the tabs in its own language, and completes this engine's tabs alone from completionData. completionData: what the editor's completion offers in the language, stated as data, only where tokenizerData is stated; the SDK's completion entry reads the cursor's position through that tokenizer or the SDK's shell word reader, so Studio holds no code for the language. */
export interface EditorLanguageFacts {
  readonly queryLanguage: QueryLanguage;
  readonly monacoId: MonacoLanguageId;
  readonly accent: EditorAccent;
  readonly consoleData?: ConsoleData;
  readonly tokenizerData?: EditorTokenizer;
  readonly completionData?: EditorCompletion;
}

/** How an editor language's text is coloured, stated as data in a bounded subset of Monaco's Monarch form, which the tokenizer entry of the SDK (@libredb/provider-sdk/tokenizer) states in full and runs: never as a JavaScript regular expression, so no pattern backtracks, and within a step budget per line, past which the rest of the line is drawn in the editor's foreground. ignoreCase: whether patterns and word lists read letters case-blind; only ASCII letters fold. wordLists: the lists a rule's words read the matched text against, each name and each word once, compared lower-cased under ignoreCase; left out where no rule reads a word list. states: the states a line is read in; the first is where a text starts. A state some rule pushes is a nested state, every other a main state; a main state's rule may push a nested state or switch to a main state, a nested state's rule may pop, and a main state may name the main state the next line starts in. lineComment: the marker the editor's comment command writes, left out where it writes none. autoClosingPairs: the pairs the editor closes as their opening is typed, left out where it closes none. */
export interface EditorTokenizer {
  readonly ignoreCase: boolean;
  readonly wordLists?: readonly EditorTokenizerWordList[];
  readonly states: readonly EditorTokenizerState[];
  readonly lineComment?: string;
  readonly autoClosingPairs?: readonly EditorTokenizerPair[];
}

/** The name of a tokenizer's state or word list: a lower-case letter, then up to 31 letters or digits. */
export type EditorTokenizerName = string;

/** A token a tokenizer's rule draws its match as: one of the theme's token names, or plain, the editor's foreground. */
export type EditorTokenName =
  | "comment"
  | "function"
  | "identifier"
  | "invalid"
  | "keyword"
  | "number"
  | "operator"
  | "plain"
  | "string";

/** A list of words a rule's matched text is read against: each word 1 to 64 printable ASCII characters without a space. */
export interface EditorTokenizerWordList {
  readonly name: EditorTokenizerName;
  readonly words: readonly string[];
}

/** One state of a tokenizer: its rules, tried in order at each position of the line, and for a main state the main state the next line starts in when a line ends in it, lineEnd. */
export interface EditorTokenizerState {
  readonly name: EditorTokenizerName;
  readonly lineEnd?: EditorTokenizerName;
  readonly rules: readonly EditorTokenizerRule[];
}

/** One rule of a state: a pattern of the tokenizer entry's subset, matched against the rest of the line, a leading ^ trying it only at the start of a line; the token its match is drawn as, or, where words are stated, the token of a match in none of their lists, the lists read in order; and at most one of push, a nested state, pop, back to the main state that pushed, and switchTo, a main state. */
export interface EditorTokenizerRule {
  readonly pattern: string;
  readonly token: EditorTokenName;
  readonly words?: readonly EditorTokenizerWordCase[];
  readonly push?: EditorTokenizerName;
  readonly pop?: true;
  readonly switchTo?: EditorTokenizerName;
}

/** A word list a rule's matched text is read against, and the token a match in it is drawn as. */
export interface EditorTokenizerWordCase {
  readonly list: EditorTokenizerName;
  readonly token: EditorTokenName;
}

/** A pair the editor closes: the opening and the closing text, each 1 or 2 printable ASCII characters without a space. */
export interface EditorTokenizerPair {
  readonly open: string;
  readonly close: string;
}

/** What the editor's completion offers in an editor language, stated as data, which the completion entry of the SDK (@libredb/provider-sdk/completion) states in full and runs; nothing a package states runs as code. triggerCharacters: the characters whose typing asks for completion besides a word's. wordLists: the fixed words offered, each list named once; left out where the table offers no fixed word. nameLists: how the names of the schema objects of stated kinds are written and offered, each list named once and never as a word list; left out where the table offers no name. Exactly one of positions, for a language whose statements its tokenizer reads, and commandLine, for a language whose text is one shell command line read by the SDK's shell word reader. arguments: what is offered inside a call's string argument, stated only beside positions, for a language whose strings, comments and calls are written as JavaScript writes them; left out where the table offers nothing there. Nothing is offered where no position matches, and the member's canonical JSON text is at most 32,768 UTF-8 bytes. */
export interface EditorCompletion {
  readonly triggerCharacters: readonly string[];
  readonly wordLists?: readonly EditorCompletionWordList[];
  readonly nameLists?: readonly EditorCompletionNameList[];
  readonly positions?: readonly EditorCompletionPosition[];
  readonly arguments?: readonly EditorCompletionArgument[];
  readonly commandLine?: EditorCompletionCommandLine;
}

/** The name of a completion table's word list or name list: a lower-case letter, then up to 31 letters or digits. */
export type EditorCompletionName = string;

/** How the editor draws an item a completion offers: a keyword, a property (a flag), a value (a value of a closed set), a class, a field, a folder, a method or an operator. */
export type EditorCompletionItemKind =
  | "keyword"
  | "property"
  | "value"
  | "class"
  | "field"
  | "folder"
  | "method"
  | "operator";

/** The detail the editor shows beside an item: 1 to 64 printable ASCII characters, spaces included. */
export type EditorCompletionDetail = string;

/** A list of fixed words a completion offers, in the order stated: its name, the kind the editor draws each word as and the detail it shows, and the words, each 1 to 64 printable ASCII characters with single spaces between parts. */
export interface EditorCompletionWordList {
  readonly name: EditorCompletionName;
  readonly kind: EditorCompletionItemKind;
  readonly detail?: EditorCompletionDetail;
  readonly words: readonly string[];
}

/** How the names of the schema objects of stated kinds are offered, one item for each written name, in the schema's order. objectKinds: the object kinds read, each one the engine's object model declares. segments: which segments of an object's path are written: all of them, joined by join, which is stated exactly then, or the first or the last; an object with no path is written from its name; or name, the object's own name as one segment, never its path, with no join. prefix and suffix: the text written before and after the segments. quote: how a segment is written, between delimiters or, with shell-word, the whole of prefix, segments and suffix as one word of a command line. label: the item's label, the text inserted or the plain text with no quoting. A name no quote writes is not offered. */
export interface EditorCompletionNameList {
  readonly name: EditorCompletionName;
  readonly objectKinds: readonly ObjectKindId[];
  readonly segments: "all" | "first" | "last" | "name";
  readonly join?: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly quote: EditorCompletionQuote;
  readonly label: "plain" | "inserted";
  readonly kind: EditorCompletionItemKind;
  readonly detail?: EditorCompletionDetail;
}

/** How a name is written: shell-word, as one word of a command line by the SDK's shell word quoting, or between delimiters. */
export type EditorCompletionQuote = "shell-word" | EditorCompletionDelimiters;

/** A segment written between open and close, each character an escape names written as that escape's text. A segment holding the close character with no escape of it, which would end the quoting there, any other control character, or a lone surrogate, has no spelling, so the name is not offered. */
export interface EditorCompletionDelimiters {
  readonly open: string;
  readonly close: string;
  readonly escapes: readonly EditorCompletionEscape[];
}

/** One character a delimited segment writes as two: of, the close character, a character an escape writes with, or a line feed; and as, the two printable ASCII characters written in its place. */
export interface EditorCompletionEscape {
  readonly of: string;
  readonly as: string;
}

/** A place in a statement where the completion offers items, read through the language's tokenizer. typed: which matches before the cursor are the text being typed. states: the main states, of the tokenizer's, the text being typed must start in, with no nested state above it. offers: what is offered there, in order. The first position that matches answers. */
export interface EditorCompletionPosition {
  readonly states: readonly EditorTokenizerName[];
  readonly typed: EditorCompletionTyped;
  readonly offers: readonly EditorCompletionOffer[];
}

/** A string argument the completion offers items in. calls: the names written before the call's opening parenthesis. argument: the argument's place in the call, from 0. offers: the word lists and name lists offered there, in order, each text escaped for the quote the string opened with, a name written with no quote of its own list. The first one matching the innermost call and its argument answers. */
export interface EditorCompletionArgument {
  readonly calls: readonly string[];
  readonly argument: number;
  readonly offers: readonly EditorCompletionArgumentOffer[];
}

/** One thing a string argument offers: a word list's words or a name list's names. */
export type EditorCompletionArgumentOffer = EditorCompletionWordsOffer | EditorCompletionNamesOffer;

/** Which matches of the tokenizer, walking back from the cursor, are the text being typed and replaced: a match drawn as one of tokens or whose text is one of texts, at most one where run is false and every touching one where it is true. Where the cursor is in a nested state, the position matches only if open lists it, and the match that pushed it, with everything after it, is one part of the text. The text may be empty. tokens, texts and open are each left out where they list none. */
export interface EditorCompletionTyped {
  readonly tokens?: readonly EditorTokenName[];
  readonly texts?: readonly string[];
  readonly run: boolean;
  readonly open?: readonly EditorTokenizerName[];
}

/** One thing a position offers: a word list's words, a name list's names, or the columns of the objects a name list reads. */
export type EditorCompletionOffer =
  | EditorCompletionWordsOffer
  | EditorCompletionNamesOffer
  | EditorCompletionColumnsOffer;

/** The words of a word list. */
export interface EditorCompletionWordsOffer {
  readonly words: EditorCompletionName;
}

/** The names of a name list. */
export interface EditorCompletionNamesOffer {
  readonly names: EditorCompletionName;
}

/** The columns of the objects a name list reads. */
export interface EditorCompletionColumnsOffer {
  readonly columns: EditorCompletionColumns;
}

/** The columns of every object the name list of reads, each column name offered once, in the schema's order, written by quote and labelled by label as a name list's segment is. omitTypes: the column types left out, itself left out where no type is. The detail of a column is the detail typeDetails states for its type, else detail; typeDetails is left out where no type has a detail of its own. */
export interface EditorCompletionColumns {
  readonly of: EditorCompletionName;
  readonly quote: EditorCompletionQuote;
  readonly label: "plain" | "inserted";
  readonly kind: EditorCompletionItemKind;
  readonly detail?: EditorCompletionDetail;
  readonly typeDetails?: readonly EditorCompletionTypeDetail[];
  readonly omitTypes?: readonly string[];
}

/** The detail a column of one type shows. */
export interface EditorCompletionTypeDetail {
  readonly type: string;
  readonly detail: EditorCompletionDetail;
}

/** A command line's completion, read through the SDK's shell word reader. lead: a prompt word and a lead word a pasted line may open with, stripped before the command is read. starts: the word list offered before any command word. commands: each command by its path of plain words, the flags it takes and the name list its positional argument is offered from. globalFlags: the flags every command takes, offered after a command's own where they state offered; a value-taking global flag written without = takes the next word. */
export interface EditorCompletionCommandLine {
  readonly lead?: EditorCompletionLead;
  readonly starts: EditorCompletionName;
  readonly commands: readonly EditorCompletionCommand[];
  readonly globalFlags: readonly EditorCompletionGlobalFlag[];
}

/** The words a pasted command line may open with: one unquoted prompt word among prompts, then the unquoted lead word. prompts is left out where the line opens with no prompt word. */
export interface EditorCompletionLead {
  readonly prompts?: readonly string[];
  readonly word: string;
}

/** One command: its path, the plain words that name it; its flags; and the name list its positional argument is offered from. */
export interface EditorCompletionCommand {
  readonly path: readonly string[];
  readonly flags: readonly EditorCompletionFlag[];
  readonly positional?: EditorCompletionName;
}

/** One flag of a command: its name, whether it takes the next word as its value, and for one that does, the closed values or the name list offered as that value. */
export interface EditorCompletionFlag {
  readonly name: string;
  readonly takesValue: boolean;
  readonly values?: readonly string[];
  readonly names?: EditorCompletionName;
}

/** One flag every command takes, as a command's flag is stated, and whether it is offered among a command's flags: offered is stated true where it is, and left out where it is not. */
export interface EditorCompletionGlobalFlag {
  readonly name: string;
  readonly takesValue: boolean;
  readonly values?: readonly string[];
  readonly names?: EditorCompletionName;
  readonly offered?: true;
}

/** A console dialect and its route table, stated as data: the request grammar Studio's shared console draws, completes and parses a tab's text by. The dialect's id is the engine's Monaco id, so none is stated here. */
export interface ConsoleData {
  readonly dialect: ConsoleDialect;
  readonly routes: readonly ConsoleRoute[];
}

/** A console's grammar facts and bounds. methods: the methods a request line may name, each once. pathPrefix: the prefix a route is written after, a slash, then segments each closed by a slash, none of them a single or a double dot. shortForm: true where a route may be written without the prefix, left out where it may not. commentMarkers: the markers a line before the request line may start with, each once. bodyComments: true where // opens a comment to the end of the line after the request line, outside strings, left out where it does not. maxTextBytes: the bound on the whole text in UTF-8 bytes. maxDepth: the deepest nesting of objects and arrays the body may hold, the body object counting as one. maxNodes: the objects, the arrays that are neither all numbers nor all strings, and every value outside such arrays. maxNumericLeaves: the numbers inside arrays whose elements are all numbers. maxScalarLeaves: the strings inside arrays whose elements are all strings. */
export interface ConsoleDialect {
  readonly methods: readonly ConsoleMethod[];
  readonly pathPrefix: string;
  readonly shortForm?: true;
  readonly commentMarkers: readonly ("#" | "//")[];
  readonly bodyComments?: true;
  readonly maxTextBytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxNumericLeaves: number;
  readonly maxScalarLeaves: number;
}

/** An HTTP method a console's request line names, one of the methods the shared console's parser reads. */
export type ConsoleMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";

/** One route of a console's table. method: one of the dialect's methods. template: the route after the dialect's prefix, empty for the prefix itself, or segments joined by single slashes, each a literal segment, never . or .., or a path parameter written as {name}, at most 128 characters; no method and template appear twice in one table. op: the engine's own word for what the route does, which Studio answers with a parsed request and reads for nothing else. class: what the route does, read, write, destructive or admin; Studio's editor reads it, and the confirmation gate reads it only where the engine's statement language names the console-route reader, its route classes counting only under the register row's languageSha256, which covers the console. params: the route's path parameters, exactly the names its template writes, each once, left out where it writes none. query: the query keys the route takes, each once, left out where it takes none. body: whether the route takes a JSON body, none, optional (an absent body is read as {}) or required. */
export interface ConsoleRoute {
  readonly method: ConsoleMethod;
  readonly template: string;
  readonly op: string;
  readonly class: "read" | "write" | "destructive" | "admin";
  readonly params?: readonly ConsoleRouteParam[];
  readonly query?: readonly ConsoleQueryKey[];
  readonly body: "none" | "optional" | "required";
}

/** One path parameter of a console route: its name, as its template writes it, and what it holds, name (a non-empty segment) or point-id (unsigned 64-bit digits or a UUID). */
export interface ConsoleRouteParam {
  readonly name: ConsoleKeyName;
  readonly kind: "name" | "point-id";
}

/** One query key of a console route: its name, the values it takes, and the words it takes. kind: positive-int, a positive safe integer; positive-int-or-words, one of those or one of the words; word-list, a comma-separated list of the words; text, any non-empty value up to the dialect's maxTextBytes. words: stated exactly for positive-int-or-words and word-list, each once. */
export interface ConsoleQueryKey {
  readonly name: ConsoleKeyName;
  readonly kind: "positive-int" | "positive-int-or-words" | "word-list" | "text";
  readonly words?: readonly ConsoleWord[];
}

/** A console route's path parameter or query key name: a lower-case letter, then up to 31 letters, digits or underscores, so it is never an array index or __proto__ and the table Studio builds from it holds it as its own member. */
export type ConsoleKeyName = string;

/** A word a console query key takes: a lower-case letter, then up to 31 lower-case letters, digits or underscores, so a comma never falls inside one. */
export type ConsoleWord = string;

/** A query language Studio's editor reads: a lower-case letter, then up to 31 lower-case letters or digits; Studio admits only a query language it holds a tab type for. */
export type QueryLanguage = string;

/** A Monaco language Studio's query editor renders a tab in: a lower-case letter, then lower-case letters, digits and single hyphens, at most 32 characters; Studio admits only a language it holds its own registration, completion and formatting code for, or a console or tokenizer the engine states as data in consoleData or tokenizerData, never under an id Monaco's own bundle registers unless Studio holds that language and the tokenizer is stated with completionData beside it, read for completion only. */
export type MonacoLanguageId = string;

/** The border class an agent answer's statement block takes in the language, up to 32 characters: border-hue-, one hue of Studio's palette in lower-case letters that is none of the three status hues (amber, rose, emerald), optionally -alt, then /40. */
export type EditorAccent = string;

/** The command-line flags whose values query history never keeps, each once; left out where history keeps a statement as typed. */
export interface HistoryMask {
  readonly credentialFlags: readonly CredentialFlag[];
}

/** A long command-line option: two hyphens, a lower-case letter, then up to 62 lower-case letters, digits or hyphens. */
export type CredentialFlag = string;

/** The engine's SQL text facts: whether its statement text is SQL, the grammar Studio's SQL readers read a statement's structure with, how a statement is redacted before the query event log keeps it, the words the update target reader needs beyond the grammar, how completion quotes and reads qualified names, and, where the engine states it, that Studio writes its pages, and, where the engine states them, the statements Studio's read-only SQL statement tool runs on it. Left out where the engine has no SQL text, which Studio reads as a grammar no register row reviews: the confirmation gate asks about every statement, unless the register row grants under the engine's statement language data that its text is not SQL and that its language's reading is the whole answer, and the query event log keeps none of its text. */
export interface SqlText {
  /** Whether the engine's statement text is SQL. False is a claim that loosens the confirmation gate, which the gate and the query event log count only where Studio grants it, from the engine's register row for the grammar the row reviewed, and every other reader reads it as declared. */
  readonly readsSqlText: boolean;
  readonly grammar: GrammarFacts;
  readonly redaction: StatementRedaction;
  readonly updateTarget: UpdateTargetWords;
  readonly completion: CompletionReaders;
  readonly paging?: HostPaging;
  readonly readQueryForms?: ReadQueryForms;
}

/** The engine's SQL grammar facts, one member per fact of the SDK's SqlGrammar, whose doc comments give each fact's rationale. A fact the SqlGrammar type may leave out is written at the reading its absence has, so a form the engine does not have is false or an empty list, except the four confirmation form lists, the executing keywords and the completion words, each left out where the engine adds none. */
export interface GrammarFacts {
  readonly hash: HashRule;
  readonly bracket: BracketRule;
  readonly blockComment: BlockCommentRule;
  /** Whether q'...' opens a string literal, the alternate quoting form with a delimiter the writer chooses. */
  readonly alternateQuoting: boolean;
  /** Whether // opens a line comment. */
  readonly doubleSlashComment: boolean;
  /** Whether a backslash always escapes the next character inside '...' and "...", under every session setting. */
  readonly backslashAlwaysEscapes: boolean;
  /** Whether '''...''' and """...""" are string literals that run to the next unescaped triple; false where the engine has no such form. */
  readonly tripleQuotedStrings: boolean;
  /** Whether a backslash escapes the next character inside a backtick identifier; false where only a doubled backtick escapes. */
  readonly backtickBackslashEscapes: boolean;
  /** Whether a tagged run, $tag$ ... $tag$, is a string literal; true where the engine has the form, the reading every engine had before the fact existed. False: the $ that would open a tagged run is code, and the untagged $$ ... $$ is still a dollar string. */
  readonly dollarTags: boolean;
  /** Whether a backslash escapes the next character inside "..."; null where the quote takes the reading backslashAlwaysEscapes gives both quotes, which is a third reading where backslashAlwaysEscapes is false. */
  readonly doubleQuoteBackslashEscapes: boolean | null;
  /** Whether a backslash escapes the next character inside '...'; null where the quote takes the reading backslashAlwaysEscapes gives both quotes, which is a third reading where backslashAlwaysEscapes is false. */
  readonly singleQuoteBackslashEscapes: boolean | null;
  /** Whether r'...', R'...', r"..." and R"..." are string literals that take no escapes; false where the engine has no such form. */
  readonly rawStrings: boolean;
  /** Whether /*+ opens an optimizer hint the engine lexes as code rather than a block comment; false where it opens a block comment. */
  readonly hintsAreCode: boolean;
  /** Whether a line comment continues onto the next line when a backslash stands immediately before the line feed that would end it; false where it never does. */
  readonly lineCommentBackslashContinues: boolean;
  /** Whether a carriage return ends a line comment as a line feed does; false where a carriage return is comment text. */
  readonly lineCommentEndsAtCarriageReturn: boolean;
  readonly script: ScriptFacts;
  /** The clauses that must follow the row bound on the engine, each a pattern matching one such clause at the very end of a statement, in the order the limiter strips them; empty where the engine has none. */
  readonly trailingLimitClauses: readonly ClausePattern[];
  /** The values other than a digit run the engine accepts as a LIMIT or FETCH count and as an OFFSET, each spelled as a statement writes it, with no whitespace; empty where the engine accepts only digits. */
  readonly nonNumericRowBounds: readonly string[];
  /** Keyword sequences that ask for a confirmation when they operate a statement, beside the shared dangerous keywords; left out where the engine adds none. */
  readonly confirmForms?: readonly KeywordSequence[];
  /** Forms that ask for a confirmation wherever they appear in a statement's code; left out where the engine adds none. */
  readonly confirmCodeForms?: readonly CodeForm[];
  /** Keyword sequences that ask only when a code word also appears in the statement's code after them; left out where the engine adds none. */
  readonly confirmFormsWhen?: readonly ConditionalForm[];
  /** Keyword sequences led by a shared dangerous keyword that do not ask on the engine, each a claim that loosens the confirmation gate, which the gate counts only where Studio grants it, from the engine's register row for the grammar the row reviewed; left out where every shared keyword asks. */
  readonly confirmExemptForms?: readonly KeywordSequence[];
  /** Keywords that execute the statement written after them, past a run of NAME = value settings, so the confirmation gate reads the statement they run; left out where the engine has none. */
  readonly executingKeywords?: readonly SqlKeyword[];
  readonly formatterLanguage: FormatterLanguage;
  readonly completionWords?: CompletionWords;
  /** Session configuration keys whose SET or RESET asks for a confirmation, compared without case, an entry ending in . matching every key under it; a list, even an empty one, also makes a RESET with no key ask. Null where no SET or RESET asks. */
  readonly confirmConfigKeys: readonly string[] | null;
  /** Whether EXPLAIN ANALYZE executes the explained statement; false where EXPLAIN only plans. */
  readonly explainExecutesWithAnalyze: boolean;
}

/** What a # opens. comment: a line comment, always. code: never a comment. comment-unless-operator: the compatibility default, a comment unless the next character is >, - or #, which makes an operator. */
export type HashRule = "comment" | "code" | "comment-unless-operator";

/** What a [...] run is. quoted-identifier: a name that does not nest. subscript: an array literal or a subscript, which nests. */
export type BracketRule = "quoted-identifier" | "subscript";

/** Where a block comment ends when a second /* is written inside it. flat: at the first closer, whatever is inside. nesting: an inner /* opens another comment, so the run ends where the depth returns to zero. */
export type BlockCommentRule = "flat" | "nesting";

/** How a script is cut into what the engine receives, beyond the ; the span rules find. separatorLine: the token a line holding only it ends the statement in progress with, never sent, or null where the engine has none. terminatedStatements: the operative keywords whose statement keeps its own terminating ;, empty where every statement drops it. */
export interface ScriptFacts {
  readonly blocks: ProcedureBodies;
  readonly separatorLine: "GO" | "/" | null;
  readonly unit: ScriptUnit;
  readonly terminatedStatements: readonly SqlKeyword[];
}

/** Which statements carry a procedural body, inside which a ; ends a body statement. none: no statement does. trigger-body: CREATE TRIGGER ... BEGIN ... END is the one statement with a body. pl-sql: an anonymous block and every stored unit with a procedural body. A record: the statements its openers name, each body read as procedureBodyOpeners says. */
export type ProcedureBodies = "none" | "trigger-body" | "pl-sql" | ProcedureBodyOpeners;

/** The body statements of a dialect whose bodies are blocks an END closes, with no paired closer. openers: the keyword sequences a body statement's leading code words open with; any other statement is cut at its first ; as before. bodyStart: the keyword sequence that opens a body, BEGIN alone or BEGIN ATOMIC, its words read in order with white space or comments between them and only outside parentheses, holding neither END nor CASE and no word twice; where it is longer than one word, its first word alone opens nothing and is a word like any other, a name among them. Inside a body statement a body start and a CASE each open one level and an END closes one, so in END IF the END closes a level and the IF starts the body's next statement. Every ; is held from the first body start until the level returns to zero, and also from declarationsAfter, the word read outside parentheses before that body start that opens the body's declarations, where it is stated. Read again inside open declarations, the word opens a sub-routine's own declarations, whose body start and END close only them; inside a body or a CASE it opens nothing. A body statement drops its terminating ; like any statement, and one whose levels never close holds to the end of the input or the next separator line. */
export interface ProcedureBodyOpeners {
  readonly openers: readonly KeywordSequence[];
  readonly bodyStart: readonly SqlKeyword[];
  readonly declarationsAfter?: SqlKeyword;
}

/** What one request to the engine carries. statement: one statement. batch: everything between two separator lines, sent whole. */
export type ScriptUnit = "statement" | "batch";

/** A pattern matching one clause that must follow the row bound, at the very end of a statement: its source and flags as JavaScript's RegExp reads them, which must compile. The source opens with \s+, so a host that anchors it behind a character that is not whitespace starts a match only where a whitespace run starts, and closes with \s*$, so it matches only at the end. It holds no inline modifier group and no named group, which not every runtime that compiles it reads. */
export interface ClausePattern {
  readonly source: string;
  /** i, so the clause's words match in any case, or iu. */
  readonly flags: "i" | "iu";
}

/** That Studio writes the engine's bounded pages: the clause it writes a page with and the statement ends it leaves unpaged. Studio honours it only where a register row reviews the grammar the engine declares and Studio reads its text as SQL; an engine that states none, or states it under a grammar no register row reviews, is still sent bounded pages and applies or refuses each as a session sent a bounded page does; an engine whose session writes its own page states its paging words for run_read_query as readQueryForms.sessionPaging instead. Absent where the engine states none. */
export interface HostPaging {
  /** The clause Studio writes a bounded page with, before the statement's trailing limit clauses: limit-offset, a trailing LIMIT n OFFSET m, or LIMIT n alone at offset 0; offset-limit, a trailing OFFSET m LIMIT n, or LIMIT n alone at offset 0, for a grammar that reads OFFSET only before LIMIT; or limit, for an engine whose SQL has no OFFSET, LIMIT n at offset 0 and no page past it, so a later page is refused before it is sent, the grid offers no next page and run_read_query pages by key. */
  readonly clause: "limit-offset" | "offset-limit" | "limit";
  /** The statement ends Studio leaves unpaged, each a pattern tested once against a SELECT's code up to its end, its terminator and trailing comments outside; a SELECT one matches is sent as written. Left out where the engine has none. */
  readonly unpagedEndings?: readonly StatementEndPattern[];
}

/** A pattern matching a statement's end: its source and flags as JavaScript's RegExp reads them, which must compile. The source closes with an unescaped $, so it matches only at the end. It holds no inline modifier group and no named group, which not every runtime that compiles it reads. */
export interface StatementEndPattern {
  readonly source: string;
  /** i, so the ending's words match in any case, or iu. */
  readonly flags: "i" | "iu";
}

/** What run_read_query, Studio's read-only SQL statement tool on MCP, tells a caller about the engine's SQL: statements, the statements the engine runs among those the tool's fence admits (a SELECT or WITH, VALUES, TABLE, and EXPLAIN without ANALYZE); and, for an engine whose session writes its own page, sessionPaging, the paging words the tool says. An engine states it beside sqlText.paging, whose clause gives the tool its paging words, or with sessionPaging and no sqlText.paging, never both. Studio serves the tool on the engine only where a register row reviews the grammar the engine declares and Studio reads its text as SQL, and, beside sqlText.paging, only where it writes the engine's pages. Absent where the engine states none, which the tool does not serve. */
export interface ReadQueryForms {
  /** The statements, as the words that close Studio's sentence "On this engine run_read_query runs one read-only statement: ", with no closing full stop: one line of 1 to 256 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). It reaches an MCP client as written. */
  readonly statements: string;
  readonly sessionPaging?: ReadQuerySessionPaging;
}

/** The paging words run_read_query says on an engine whose session writes its own page: Studio states no SQL paging for it, sends the statement as written with the page asked for, one row past max_rows from the offset, and the engine's read-only statement session applies the page. Stated only where the engine states no sqlText.paging. */
export interface ReadQuerySessionPaging {
  /** How the engine's own SQL pages a result, as the words after Studio's "Page it in SQL: ", with no closing full stop: one line of 1 to 256 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
  readonly paging: string;
  /** That the engine's session pages with an offset, so run_read_query names the next offset. Left out where it pages with none: run_read_query then names no next offset and refuses an offset before anything is sent, so paging says how to page without it. */
  readonly pagesWithOffset?: true;
  readonly rowLimit?: ReadQueryRowLimit;
}

/** The engine's own row limiting clause, on an engine whose SQL has no LIMIT: own, every clause that makes a query its own limit, as the words after Studio's "This query has its own "; add, the clause that reads at most n rows, as the words after Studio's "Add ". Each one line of 1 to 128 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). Absent where the engine's refusals name LIMIT. */
export interface ReadQueryRowLimit {
  readonly own: string;
  readonly add: string;
}

/** One SQL keyword as the readers compare it, upper-cased: an upper-case letter, then up to 63 upper-case letters, digits or underscores. */
export type SqlKeyword = string;

/** A sequence of one to 16 keywords, read in order with whitespace or comments between them. */
export type KeywordSequence = readonly SqlKeyword[];

/** A form a confirmation code form looks for: a keyword sequence, an identifier prefix, a word a literal follows, a word a routine body follows, a quoted name called as a function, a word whose parenthesised run names the function called, or a dollar-quoted run. */
export type CodeForm =
  | KeywordSequence
  | CodeFormPrefix
  | CodeFormWordThenLiteral
  | CodeFormWordThenBody
  | CodeFormQuotedCall
  | CodeFormComputedCall
  | CodeFormDollarQuoted;

/** The start of an identifier: an upper-case letter, then up to 63 upper-case letters, digits, underscores or dollar signs. */
export interface CodeFormPrefix {
  readonly prefix: string;
}

/** A word whose next code, past whitespace and comments, is a string literal. */
export interface CodeFormWordThenLiteral {
  readonly wordThenLiteral: SqlKeyword;
}

/** A word whose next code is a routine body, a string literal or a dollar-quoted run. */
export interface CodeFormWordThenBody {
  readonly wordThenBody: SqlKeyword;
}

/** A closed quoted name whose text is the word, compared without case, that a ( follows. */
export interface CodeFormQuotedCall {
  readonly quotedCall: SqlKeyword;
}

/** A word followed by a parenthesised run and then a (, a call whose function name the run computes. */
export interface CodeFormComputedCall {
  readonly computedCall: SqlKeyword;
}

/** A dollar-quoted run, $$...$$ or $tag$...$tag$, a body the gate does not read. */
export interface CodeFormDollarQuoted {
  readonly dollarQuoted: true;
}

/** A keyword sequence that asks only when the code word when also appears in the statement's code after it. */
export interface ConditionalForm {
  readonly form: KeywordSequence;
  readonly when: SqlKeyword;
}

/** The sql-formatter language the editor's Format uses for the engine: a lower-case letter, then up to 31 lower-case letters or digits; Studio admits only a formatter language its SQL formatter formats. Studio's default formatter language where the engine declares none, the language every engine formatted with before an engine declared one. */
export type FormatterLanguage = string;

/** The keywords and functions the editor's completion offers on the engine beside the shared lists, a function inserted as a call; each list left out where the engine adds none of its kind, and the record left out where it adds neither. A keyword is upper-case words separated by one space. */
export interface CompletionWords {
  readonly keywords?: readonly string[];
  readonly functions?: readonly SqlKeyword[];
}

/** How a statement is redacted before the query event log keeps it. */
export type StatementRedaction = SqlTextRedaction | CommandRedaction | NoRedaction;

/** SQL text: the statement's literals are replaced, and only a closed name in the engine's identifier quote is kept. */
export interface SqlTextRedaction {
  readonly kind: "sql";
  readonly nameQuote: NameQuote;
}

/** A command language: the named pure reader answers, from the statement's text, the text the query event log keeps. */
export interface CommandRedaction {
  readonly kind: "command";
  readonly reader: FunctionName;
}

/** Under the query event log's redacted capture, nothing of the statement's text is kept; its full capture keeps the statement and its error text with their credentials masked. */
export interface NoRedaction {
  readonly kind: "none";
}

/** The character that opens the engine's quoted identifier, whose closed names redaction keeps; null where the engine has none. */
export type NameQuote = '"' | "`" | "[" | null;

/** The facts the update target reader needs beyond the grammar. dashCommentNeedsSeparator: whether -- opens a comment only when a space or a control character follows it. extraQueryOpeners: the words beside the shared set that open a query. extraSetOperators: the words beside the shared set that join two queries. selectListHeads: the clauses beside ALL and DISTINCT that the engine's grammar takes after SELECT, before the select list's first item, each of which says how many rows come back rather than where a field comes from, so the reader steps past it to read the list. extraQueryOpeners and extraSetOperators are each left out where the engine adds none: a stated word makes the reader refuse more, a refusal only the engine's author can write, and the shared openers and set operators are refused with or without it. selectListHeads is left out where the grammar takes none, and the reader then refuses a select list that opens with such a clause. dashCommentNeedsSeparator is required. */
export interface UpdateTargetWords {
  readonly dashCommentNeedsSeparator: boolean;
  readonly extraQueryOpeners?: readonly SqlKeyword[];
  readonly extraSetOperators?: readonly SqlKeyword[];
  readonly selectListHeads?: readonly SelectListHead[];
}

/** A clause at the head of a select list, in the form Studio reads it. top: TOP followed by an unsigned number or a parenthesised expression, then an optional PERCENT, then an optional WITH TIES, after SELECT and any ALL or DISTINCT; stated only by an engine whose grammar reserves TOP, so the word there can be nothing else, and the reader refuses a TOP it reads in no such form. first-skip: FIRST then SKIP, each optional and in that order, each followed by an unsigned integer, a ? or one parenthesised run, right after SELECT and before any ALL or DISTINCT; a FIRST or SKIP after ALL or DISTINCT is not the clause, and a FIRST or SKIP followed by anything else is read as an item of the list, so an engine that does not reserve the words may state it. */
export type SelectListHead = "top" | "first-skip";

/** How completion quotes and reads qualified names, stated as data: a provider package's engine names no function here. formatSegment is its quoting as data (completionQuoting) or null; readQuotedQualifier, which an engine with no such reading leaves out, is the reading as data (quotedQualifierReading). */
export interface CompletionReaders {
  /** How completion quotes one name segment it offers, used instead of the connection's quoting: the engine's quoting stated as data (completionQuoting), or null where the connection's quoting is used. */
  readonly formatSegment: CompletionQuoting | null;
  /** How completion reads, from the text up to a dot, the qualifier before the dot when it is quoted: the quote stated as data (quotedQualifierReading); left out where the engine has no such reading. An engine whose formatSegment is data states this reading too, so a name offered quoted is read back. */
  readonly readQuotedQualifier?: QuotedQualifierReading;
}

/** An engine's completion quoting as data, for an engine that folds a bare name's case or reads a bare keyword as grammar: a name segment is offered bare exactly where bareName matches it whole and quotedWords does not list it, and otherwise inside quote, a quote in it doubled. quote: the quote character. bareName: a pattern of the names the engine reads bare as written, its source as JavaScript's RegExp reads it with no flag, opening with ^ and closing with $, holding no inline modifier group and no named group. quotedWords: the words that match bareName and that the engine reads as grammar where a name stands bare, compared as written, at most 1,024. */
export interface CompletionQuoting {
  readonly quote: '"';
  readonly bareName: string;
  readonly quotedWords: readonly string[];
}

/** The reading of a quoted qualifier as data: the qualifier before a dot that the text up to the dot ends in, written inside quote, a doubled quote in it read as one. quote: the quote character. */
export interface QuotedQualifierReading {
  readonly quote: '"';
}

/** The engine's SQL writing: the word standard, where it takes Studio's standard SQL writing, the row a statement written for no connection takes, which names no function of the package; or its own facts, stated whole, since the standard has no partial form. Left out where the engine has no SQL writing. */
export type SqlWriting = StandardSqlWriting | SqlWritingFacts;

/** Studio's standard SQL writing, by name: the row a statement written for no connection takes, which names no function of the package and states no writing form. */
export type StandardSqlWriting = "standard";

/** The engine's SQL writing facts: how a generated statement spells a literal, a name, a bind and a temporal literal for the engine, and what its inline edit and its result export read. One member per member of Studio's SQL writing row, each function named by a name of Studio's shared SQL writing functions for its slot, the SDK's SHARED_SQL_WRITING_FUNCTIONS, but at export.typedLiteral, export.declareFromSample, inlineEdit.boundEdit and export.createTableKey.clause (the SDK's PACKAGE_SQL_WRITING_SLOTS), where a package's engine names a function of its own, which its function table exports and Studio calls on its server, so the result export's SQL forms and the inline edit's bound values of such an engine are written there. escapeLiteral: the pure function that writes a text as the engine's whole quoted literal. unescapeLiteral: the pure function that reads a whole literal back to its text. quoteIdentifier: the pure function that quotes a name so its closing quote cannot end it. binaryLiteral, under export, writes bytes as a literal the engine accepts. forms, which an engine may leave out, states the Create Table form, the inline row edit and the test data Studio writes under this writing. */
export interface SqlWritingFacts {
  readonly escapeLiteral: FunctionName;
  readonly unescapeLiteral: FunctionName;
  readonly quoteIdentifier: FunctionName;
  /** The pure function that writes the bind placeholder for a 1-based position; null where the engine quotes each value instead of binding it. */
  readonly placeholder: FunctionName | null;
  /** How a generated date or timestamp text is written as the engine's literal of that kind: the templates the engine states as data (temporalLiteralForms), or null where every such text is quoted. */
  readonly temporalLiteral: TemporalLiteralForms | null;
  readonly inlineEdit: InlineEditFacts;
  readonly export: ExportFacts;
  readonly forms?: WritingForms;
}

/** The engine's temporal literals stated as data, for an engine that reads a quoted date or timestamp text through a session setting: date, the template of a date text, and timestamp, that of a timestamp text, each null where the engine reads that kind's quoted text the same way under every setting. Studio fills a template only with a text of its kind's ISO shape, YYYY-MM-DD for a date and YYYY-MM-DD HH:MM:SS for a timestamp, digits, hyphens, a space and colons alone, written in place of {text}; a text of any other shape is quoted as the engine quotes any text. At least one kind states a template. */
export interface TemporalLiteralForms {
  readonly date: TemporalLiteralTemplate | null;
  readonly timestamp: TemporalLiteralTemplate | null;
}

/** A temporal literal's template, up to 128 characters: SQL text holding {text} exactly once, where Studio writes the date or timestamp text, inside the quotes the template writes around it, and holding no other brace, no semicolon, no line break and no comment opener, so it writes one value and never ends its statement. */
export type TemporalLiteralTemplate = string;

/** What the inline edit reads for the engine: the type names that make a key column date-time, exact decimal and float64, each read against the first word of the column's declared type, lower-cased and with its wrappers off. */
export interface InlineEditFacts {
  readonly instantTypeNames: KeyTypeNames;
  readonly exactDecimalTypeNames: KeyTypeNames;
  readonly float64TypeNames: Float64TypeNames;
  /** The pure function that writes the SET right-hand side of one edit that is not NULL, or answers none to bind the text unchanged; null where every edit binds its text unchanged. A package's engine names its own function here, which its function table exports and Studio calls on its server, handed the text, the declared type and Studio's binder; its name may not be a shared function of another slot. */
  readonly boundEdit: FunctionName | null;
}

/** Type names a key column's declared type is compared with, each once; an empty list where no name makes a key column of that kind. */
export type KeyTypeNames = readonly KeyTypeName[];

/** One type name as the inline edit compares it: a lower-case letter, then up to 63 lower-case letters, digits or underscores, since the inline edit reads only the lower-cased first word of a declared type. */
export type KeyTypeName = string;

/** The type names that make a key column float64, or all where every key column of the engine is float64. */
export type Float64TypeNames = KeyTypeNames | "all";

/** What the result export writes for the engine: the CREATE TABLE type of each inferred kind, the declared type names kept as they are, the bare names written with a spelling of their own, the patterns a declared type is read with, the literal NaN and the infinities are written as, and whether an INSERT takes VALUES or SELECT. A hook the engine lacks is null. declareFromSample, which an engine may leave out, names the function a column's type is read from a value with. createTableKey, which an engine may leave out, states the key a CREATE TABLE needs. compositeLiterals, which an engine may leave out, states how an INSERT writes the engine's array, map and row cells, beside a typedLiteral of the package's own or alone. */
export interface ExportFacts {
  readonly ddlTypes: DdlTypeSpellings;
  /** The bare declared type names the engine stands behind, written through as they are; empty where every bare name is re-spelled from its family. */
  readonly standsAlone: readonly DeclaredTypeName[];
  /** The bare declared type names the engine narrows below the value its driver hands back, each with the spelling written instead, each name once; empty where the engine narrows none. */
  readonly bareSpelling: readonly BareSpellingEntry[];
  readonly typeVocabulary: TypeVocabulary;
  readonly binaryLiteral: FunctionName;
  readonly nonFinite: NonFiniteLiterals;
  readonly insertForm: InsertForm;
  /** The pure function that answers a column's type from its declared type and its first value, or none to leave it; left out where no type is read from a value. A package's engine names its own function here, which its function table exports and Studio calls on its server; its name may not be a shared function of another slot. */
  readonly declareFromSample?: FunctionName;
  /** The pure function that writes a cell from its column's declared type, or none to leave it to the generic writer; null where the generic writer writes every cell, or where compositeLiterals alone writes the composite cells. A package's engine names its own function here, which its function table exports and Studio calls on its server, answering a literal, null, or the sentence of a cell it cannot write; its name may not be a shared function of another slot. */
  readonly typedLiteral: FunctionName | null;
  readonly createTableKey?: CreateTableKey;
  readonly compositeLiterals?: CompositeLiterals;
}

/** How the SQL INSERT export writes a cell of an array, a map or a row column as the engine reads it back: each container by the declared type it is recognised by and the text around its elements, or null where the engine has no such container, and numberType, the element types whose number, or numeric text, is written bare. A container's declared type is read through the type vocabulary's numericWrapper; an element is written by its declared type: NULL for null, a container as its own form, a non-finite in a floatType element as nonFinite's literal, a number in a numberType element bare, and anything else as the generic writer writes it. Elements are joined with a comma and a space; a cell that does not have its container's shape skips its row with a comment naming the column. The forms may stand beside a typedLiteral of the package's own: Studio's server asks it first for a cell and for each element, whatever its type, and the forms write a container it answers null for, the generic writer every other value it answers null for. At least one container is stated, no two containers share a name without regard to case, and a map spelled as two arrays stands only beside an array container. */
export interface CompositeLiterals {
  /** The array container: declared by a call name, Name(T), or by a suffix, T[] or T[n]; its cell is a list. */
  readonly array: CompositeArrayCall | CompositeArraySuffix | null;
  /** The map container, declared Name(K, V), and how its entries are spelled. */
  readonly map: CompositeMapInterleaved | CompositeMapPairs | CompositeMapArrays | null;
  /** The row container, declared Name(T1, ...) or Name(a T1, ...), its fields by position or by name. */
  readonly row: CompositeRowPositional | CompositeRowNamed | null;
  readonly numberType: TypePattern;
}

/** An array declared by its call name, Name(T): written open, its elements, then close. */
export interface CompositeArrayCall {
  readonly declared: "call";
  readonly name: CompositeTypeName;
  readonly open: CompositeText;
  readonly close: CompositeText;
}

/** An array declared by a suffix, its element type followed by [] or by [ and digits and ]: written open, its elements, then close. */
export interface CompositeArraySuffix {
  readonly declared: "suffix";
  readonly open: CompositeText;
  readonly close: CompositeText;
}

/** A map written open, each key and its value as two arguments, k1, v1, k2, v2, then close. */
export interface CompositeMapInterleaved {
  readonly spelled: "interleaved";
  readonly name: CompositeTypeName;
  readonly cell: CompositeMapCell;
  readonly open: CompositeText;
  readonly close: CompositeText;
}

/** A map written open, each key, separator and its value, the pairs joined by a comma and a space, then close. */
export interface CompositeMapPairs {
  readonly spelled: "pairs";
  readonly name: CompositeTypeName;
  readonly cell: CompositeMapCell;
  readonly separator: CompositeText;
  readonly open: CompositeText;
  readonly close: CompositeText;
}

/** A map written open, its keys as an array, a comma and a space, its values as an array, then close, each array in the array container's form; an empty map is open then close. */
export interface CompositeMapArrays {
  readonly spelled: "arrays";
  readonly name: CompositeTypeName;
  readonly cell: CompositeMapCell;
  readonly open: CompositeText;
  readonly close: CompositeText;
}

/** How a map cell arrives: record, an object keyed by each key's text; entries, a list of objects each holding key and value. */
export type CompositeMapCell = "record" | "entries";

/** A row written open, its values by position, then close: from a list of the declared length, or from an object keyed by every declared field name, read in the declared order. */
export interface CompositeRowPositional {
  readonly spelled: "positional";
  readonly name: CompositeTypeName;
  readonly open: CompositeText;
  readonly close: CompositeText;
}

/** A row written open, each field name as the engine's literal, separator and its value, in the declared order, then close: from an object keyed by every declared field name. */
export interface CompositeRowNamed {
  readonly spelled: "named";
  readonly name: CompositeTypeName;
  readonly separator: CompositeText;
  readonly open: CompositeText;
  readonly close: CompositeText;
}

/** The call name a container's declared type is recognised by, compared without regard to ASCII case: a letter, then up to 31 letters, digits or underscores. */
export type CompositeTypeName = string;

/** Text written around a container's elements, 1 to 16 printable ASCII characters or spaces, with no quote, backtick, backslash, semicolon, # or $, no two hyphens in a row, and no slash beside an asterisk, so it can never open or end a literal, end a statement, or open or close a comment. */
export type CompositeText = string;

/** How the engine spells each inferred kind of column in a CREATE TABLE. */
export interface DdlTypeSpellings {
  readonly text: SqlTypeSpelling;
  readonly integer: SqlTypeSpelling;
  readonly numeric: SqlTypeSpelling;
  readonly boolean: SqlTypeSpelling;
  readonly timestamp: SqlTypeSpelling;
  readonly binary: SqlTypeSpelling;
}

/** The forms Studio writes for the engine under its SQL writing, each one's names, literals and binds written as the writing states: createTable, the grammar Studio's Create Table form writes, left out where it offers none; inlineRowEdit, whether the results grid offers its inline row edit; testData, whether the test data generator is offered. An engine that leaves the member out is offered none of the three, so forms offering none of them are refused, and one that leaves its SQL writing out has no place to state it. */
export interface WritingForms {
  readonly createTable?: CreateTableForm;
  readonly inlineRowEdit: FacetOffer;
  readonly testData: FacetOffer;
}

/** The grammar Studio's Create Table form writes for the engine. autoIncrement: the auto-increment primary key's clause, left out where the engine cannot express one. columnConstraints: that PRIMARY KEY and UNIQUE are column constraints the engine takes, left out where it takes neither. keyType: the type of a key column that is not auto-increment, one of types. types: the types a column may be given, in the order the form lists them, the first an added column's default. maxIdentifierBytes, which a form leaves out where the engine keeps or refuses a long name itself: the most UTF-8 bytes of a table or column name the engine keeps whole, stated where it shortens a longer name without an error, so the form refuses such a name under its field before writing the statement. */
export interface CreateTableForm {
  readonly autoIncrement?: AutoIncrementKey;
  readonly columnConstraints?: true;
  readonly keyType: SqlTypeSpelling;
  readonly types: readonly SqlTypeSpelling[];
  readonly maxIdentifierBytes?: number;
}

/** An auto-increment primary key. clause: everything a key column's definition writes after its name, PRIMARY KEY included. sequence: whether the clause takes its values from a sequence the form creates first in the table's own container. */
export interface AutoIncrementKey {
  readonly clause: AutoIncrementClause;
  readonly sequence: boolean;
}

/** The clause an auto-increment key column's definition writes after its name, up to 96 characters, spelled as an SQL type is (sqlTypeSpelling): words separated by one space, the first opening with a letter, with at most one parenthesized argument list, so it fills one column's definition and never adds a column or ends its line or its statement. */
export type AutoIncrementClause = string;

/** A pattern Studio tests each statement that ran on the engine against, in any case, and re-reads the engine's object tree where it matches: its source as JavaScript's RegExp reads it, which must compile, and its one flag, i. It holds no inline modifier group and no named group, which not every runtime that compiles it reads. An engine that leaves the member out has its tree re-read after no statement. */
export interface SchemaRefreshPattern {
  readonly source: string;
  /** i, so a statement's words match in any case. */
  readonly flags: "i";
}

/** The statements that end the engine's open transaction implicitly, which SANDBOX refuses before anything is sent, since it runs a text inside a transaction it rolls back and a statement that commits on its own would leave the change behind. Each entry is a word sequence SANDBOX compares with a statement's leading words, read from its operative keyword. statements: the sequences that end the transaction. exceptions: the sequences a statements entry matches that do not end it, left out where every sequence a statements entry matches ends it. An engine that leaves the member out has SANDBOX refuse only COMMIT, ROLLBACK and ABORT. */
export interface ImplicitCommit {
  readonly statements: readonly ImplicitCommitWords[];
  readonly exceptions?: readonly ImplicitCommitWords[];
}

/** One to three upper-case words separated by one space, each an upper-case letter, then up to 63 upper-case letters, digits or underscores: the words a statement opens with, upper-cased as SANDBOX reads them, which reads three words at most. */
export type ImplicitCommitWords = string;

/** One SQL type as a CREATE TABLE writes it, verbatim, up to 64 characters: words separated by one space, the first opening with a letter, each of letters, digits or underscores, then at most one parenthesized argument list with its commas inside it, each argument such words, then words, so it fills one column's type, never adds a column and never ends its line or its statement. A type nested two deep is not admitted yet. */
export type SqlTypeSpelling = string;

/** A bare declared type name as the export compares it: lower-case words separated by one space, each a lower-case letter, then lower-case letters, digits or underscores, since the export reads a declared type trimmed, lower-cased and with each run of whitespace one space. */
export type DeclaredTypeName = string;

/** A bare declared type name and the spelling the export writes in its place. */
export interface BareSpellingEntry {
  readonly name: DeclaredTypeName;
  readonly spelling: SqlTypeSpelling;
}

/** The patterns the export reads a declared type with for the engine. bareTypeFamily: the bare names whose parameters the result does not carry, grouped by the inferred kind each is re-spelled from. floatType: a declared type that holds a binary float, tested against the trimmed type. exactNumericType: an exact numeric type that can hold an infinity, tested against the trimmed type. numericWrapper: a wrapper that changes nothing about whether a column holds numbers, whose one capturing group is the wrapped type; left out where no declared type of the engine is wrapped, and every type is then read as it stands. */
export interface TypeVocabulary {
  readonly bareTypeFamily: TypeFamilies;
  readonly floatType: TypePattern;
  readonly exactNumericType: TypePattern;
  readonly numericWrapper?: TypePattern;
}

/** The bare declared type names of each inferred kind, each name under one kind only: an empty list where no name is text or numeric, and each of integer, boolean, timestamp and binary left out where no name is of that kind. */
export interface TypeFamilies {
  readonly text: DeclaredTypeNames;
  /** The bare declared type names of the integer kind, each once; left out where no name is of the integer kind. */
  readonly integer?: readonly DeclaredTypeName[];
  readonly numeric: DeclaredTypeNames;
  /** The bare declared type names of the boolean kind, each once; left out where no name is a boolean. */
  readonly boolean?: readonly DeclaredTypeName[];
  /** The bare declared type names of the timestamp kind, each once; left out where no name is of the timestamp kind. */
  readonly timestamp?: readonly DeclaredTypeName[];
  /** The bare declared type names of the binary kind, each once; left out where no name is of the binary kind. */
  readonly binary?: readonly DeclaredTypeName[];
}

/** Bare declared type names, each once. */
export type DeclaredTypeNames = readonly DeclaredTypeName[];

/** A pattern a declared type is read with: its source and flags as JavaScript's RegExp reads them, which must compile. The source opens with ^ and closes with $, since it is tested against a whole type. */
export interface TypePattern {
  readonly source: string;
  /** No flag, i, u or iu: a flag that remembers where a match stopped, or that changes where $ matches, is not one a type pattern takes. */
  readonly flags: "" | "i" | "u" | "iu";
}

/** How the export writes NaN and the infinities into a float column, each as a literal the engine reads back; NULL where the engine cannot store the value. */
export interface NonFiniteLiterals {
  readonly NaN: NonFiniteLiteral;
  readonly Infinity: NonFiniteLiteral;
  readonly "-Infinity": NonFiniteLiteral;
}

/** A literal an INSERT writes verbatim: printable ASCII, 1 to 64 characters, with no space at either end and no line break. */
export type NonFiniteLiteral = string;

/** How an INSERT is written. values: INSERT INTO t (...) VALUES (...). select: INSERT INTO t (...) SELECT .... */
export type InsertForm = "values" | "select";

/** A key a CREATE TABLE needs that a result cannot supply: the note written above the statement, and the pure function, clause, that writes the key's definition from the quoted column names; left out where the engine takes a table without one. A package's engine names a function of its own at clause, which its function table exports and Studio calls on its server, so the result export's SQL forms of such an engine are written there. */
export interface CreateTableKey {
  readonly note: CommentLines;
  readonly clause: FunctionName;
}

/** Whole SQL comment lines, each -- and a space, then text with no line break, then a line feed, up to 1024 characters in all, so the text written above a statement never becomes one. */
export type CommentLines = string;

/** What the schema diff's migration writes for the engine, in one of two forms: refused, where the engine writes no table DDL and the migration is one comment line saying why, or written, with its transaction wrapper, its CREATE TABLE form and a statement writer for each change, or left out where the engine has no migration DDL. One member per member of Studio's migration DDL row in that form, each slot naming one of Studio's shared migration DDL functions for its slot, the SDK's SHARED_MIGRATION_DDL_FUNCTIONS, or stating a declined change, or at columnDef and modifyColumn stating the data Studio writes the statement from. At columnDef, dropIndex, dropForeignKey, addColumn, dropColumn and modifyColumn (the SDK's PACKAGE_MIGRATION_DDL_SLOTS) a package's engine may name a function of its own instead, which its function table exports and Studio calls on its server, so its migration is written there; such a name may not be a shared function of another slot. Every other slot of a package's engine names a shared function or states a declined change. A written form stands only beside an sqlWriting, the standard word or the engine's own facts, which quotes every name the migration writes. */
export type MigrationDdl = MigrationDdlRefused | MigrationDdlWritten;

/** Migration DDL of an engine that writes no table DDL: the one comment line the migration holds in place of any statement. It states no transaction wrapper, since an engine that writes no table DDL has nothing to wrap. */
export interface MigrationDdlRefused {
  readonly tableDdl: "refused";
  readonly refusal: MigrationRefusal;
}

/** Migration DDL of an engine that writes table DDL: its transaction wrapper or null, its CREATE TABLE form, and for each statement the function that writes it from names the migration has already quoted, or a declined change, whose line Studio writes in the statement's place. columnDef: one column's definition, a function or the own-clause default kinds Studio writes it from. createIndex and dropIndex: an index's CREATE and DROP. addForeignKey and dropForeignKey: a foreign key added to or dropped from a table. addColumn, dropColumn and modifyColumn: a column added, dropped or changed, the last as one statement or several, or as one restated statement Studio writes from its stated words. dropTable: a table dropped. */
export interface MigrationDdlWritten {
  readonly tableDdl: "written";
  readonly transactionWrapper: TransactionWrapper;
  readonly createTable: CreateTable;
  /** One column's definition: the function that writes it, a shared one or a package's own, or the default kinds that name their own clause, which Studio writes it from. */
  readonly columnDef: FunctionName | ColumnDefinitionForm;
  readonly createIndex: MigrationSlot;
  readonly dropIndex: MigrationSlot;
  readonly addForeignKey: MigrationSlot;
  readonly dropForeignKey: MigrationSlot;
  readonly addColumn: MigrationSlot;
  readonly dropColumn: MigrationSlot;
  readonly modifyColumn: ModifyColumnSlot;
  readonly dropTable: MigrationSlot;
}

/** The statements the migration writes on a line of their own before its first statement and after its last; null where the migration is not wrapped in a transaction. */
export type TransactionWrapper = {
  readonly begin: WrapperStatement;
  readonly commit: WrapperStatement;
} | null;

/** One statement of a transaction wrapper, up to 64 characters: words of letters separated by one space, ending in its one semicolon, so it is one statement on its line and never a second. */
export type WrapperStatement = string;

/** How the migration writes a CREATE TABLE for the engine: written, with the functions that write the primary key and a foreign key from quoted names, each inside the column list or as a statement after it, or the declined change written after the statement in their place, or refused, with the declined change written in place of the statement. */
export type CreateTable = CreateTableRefused | CreateTableWritten;

/** A CREATE TABLE the engine refuses: createTableRefusal is the declined change whose line stands in its place, which may name the quoted table as {table}, or in a bundled engine's declaration the name of the function that writes that line for the quoted table. */
export interface CreateTableRefused {
  readonly kind: "refused";
  readonly createTableRefusal: MigrationSlot;
}

/** A CREATE TABLE the engine writes: primaryKey names the function that writes the primary key from the quoted key columns, and foreignKey the one that writes a foreign key of the quoted table, or either states the declined change written after the statement in its place. */
export interface CreateTableWritten {
  readonly kind: "written";
  readonly primaryKey: MigrationSlot;
  readonly foreignKey: MigrationSlot;
}

/** The whole migration after its header for an engine that writes no table DDL: one SQL comment line, -- and a space, then text with no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C), up to 1024 characters, so it is never a statement. */
export type MigrationRefusal = string;

/** One slot of a migration DDL: the name of one of Studio's shared migration DDL functions for the slot, or in a bundled engine's declaration of a function Studio holds for that engine, or at dropIndex, dropForeignKey, addColumn and dropColumn of a package's engine of a function its package exports, which Studio calls on its server, or a declined change. */
export type MigrationSlot = FunctionName | MigrationDecline;

/** The modifyColumn slot: the name of one of Studio's shared migration DDL functions for it, or in a bundled engine's declaration of a function Studio holds for that engine, or of a package's engine of a function its package exports, which Studio calls on its server, a declined change, or a column restatement Studio writes the change from. */
export type ModifyColumnSlot = FunctionName | MigrationDecline | ColumnRestatement;

/** A column definition Studio writes as <column> <type>, then NOT NULL for a column that takes no null, then its default: a default whose text starts with one of ownClauseDefaultKinds and a space names its own clause and is written as it is, and any other default is written after DEFAULT. The type falls back to the source type, then TEXT. */
export interface ColumnDefinitionForm {
  /** The default kinds that name their own clause, each once, DEFAULT never among them. */
  readonly ownClauseDefaultKinds: readonly OwnClauseDefaultKind[];
}

/** A default kind that names its own clause: an upper-case letter, then up to 31 upper-case letters or underscores, and never DEFAULT. */
export type OwnClauseDefaultKind = string;

/** A column default kind: DEFAULT, or a kind that names its own clause; an upper-case letter, then up to 31 upper-case letters or underscores. */
export type ColumnDefaultKind = string;

/** A column change written as one restated statement, from the facts restate states. */
export interface ColumnRestatement {
  readonly restate: ColumnRestatementFacts;
}

/** A column change Studio writes as ALTER TABLE <table> <words> <column> <type>, then its nullability, then its default as the columnDef slot's own-clause default kinds write it, or after DEFAULT where columnDef names a function, then a semicolon; the type falls back to the source type, then TEXT. nullability: inType writes nothing, since the type states it; nullOrNotNull writes NOT NULL for a column that takes no null and NULL otherwise. removeDroppedDefault: null where restating the column drops its default, or the statement that removes a default the column had and no longer has. */
export interface ColumnRestatementFacts {
  readonly words: DdlWords;
  readonly nullability: "inType" | "nullOrNotNull";
  readonly removeDroppedDefault: DroppedDefaultRemoval | null;
}

/** The statement that removes a dropped default, written after the restated change: ALTER TABLE <table> <words> <column> <removal words> <kind>; where the kind of the dropped default, an own-clause kind its text starts with and a space or else DEFAULT, is one of kinds, each a DEFAULT or one of the columnDef slot's own-clause default kinds, and otherwise otherKind's line, its fills replaced by the values the SDK's MIGRATION_REMOVAL_FILLS names. */
export interface DroppedDefaultRemoval {
  readonly words: DdlWords;
  readonly kinds: readonly ColumnDefaultKind[];
  readonly otherKind: MigrationDecline;
}

/** One to four upper-case words separated by one space, written between two names of a statement, so they never end it. */
export type DdlWords = string;

/** A change the engine declines: decline, the one comment line Studio writes in the statement's place, after the statement for a CREATE TABLE key, each fill replaced by the value the SDK's MIGRATION_DECLINE_FILLS names for its slot with every line break made a space. */
export interface MigrationDecline {
  readonly decline: MigrationDeclineLine;
}

/** A declined change's line: one SQL comment line, -- and a space, then text up to 1024 characters in all, a brace only in a fill {name}, a lower-case letter then up to 31 lower-case letters or digits, and no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type MigrationDeclineLine = string;

/** The count Generate Count Query writes for the engine, COUNT(*) where the engine's is the shared one: one aggregate call over every row, a letter, then letters, digits or underscores, then (*), up to 64 characters, so it fills one expression of the statement Studio writes and never adds a clause or a statement. */
export type CountExpression = string;

/** The facts of the SQL statements Studio writes for an SQL engine and of the statements its agent is told to write, each read as a legacy provider's own capability or label is read. Stated only by an engine whose query language is sql, and left out where the engine states none, which reads as Studio's default quoting, a statement ending with ;, an unwindowed preview, no written-in words, a LIMIT row bound, a constant predicate, a multi-row INSERT, a COUNT(*) count and no request functions of its own; a member stating every fact at its none value is refused, since the member left out says the same. Every fact but writtenIn is required inside it, written at its none value where the engine has none; writtenIn is left out where the engine has none. */
export interface SqlStatements {
  readonly identifierQuoting: StatementIdentifierQuoting;
  readonly terminator: StatementTerminator;
  readonly previewTimeWindow: PreviewTimeWindow;
  /** The words the engine's SQL statements are written in, said as agent mode's and a statement plan's written-in sentence exactly as a statement language data's agent text writtenIn is said, and only for a run whose engine's register row grants its statement language; left out where a model asked for a statement writes the engine's SQL unprompted. An engine stating statement language data states its words there, so it leaves this out. */
  readonly writtenIn?: AgentTextWrittenIn;
  readonly selectRowBound: SelectRowBound;
  /** Whether the engine's grammar takes a constant predicate, so Generate Query's SELECT writes WHERE 1=1 as a place to type a filter. false: a predicate of the grammar names a column, so Generate Query writes no WHERE clause. true is the none value. */
  readonly constantPredicate: boolean;
  /** Whether one INSERT of the engine's grammar carries several rows in its VALUES list, so the import writes up to 100 rows per INSERT and the test data generator one INSERT for all its rows. false: an INSERT takes exactly one row, so both write one statement per row. true is the none value. */
  readonly multiRowInsert: boolean;
  readonly countExpression: CountExpression;
  readonly requestFunctions: SqlRequestFunctions;
}

/** The functions of the engine's own function table that write an SQL engine's requests for its objects, each called on Studio's server as a dialect's request functions are, with the object's path, its columns, each column's name and type as the tree holds them (an empty list where the caller holds none), and the same scope, and answering in the same form: a text of at most 2097152 UTF-8 bytes holding no control character but a line feed, no format character and no line or paragraph separator, or null where it writes none for that object. null is the none value: Studio writes the engine's shared SQL forms from its other statement facts. table: the statement a tree click writes and runs on the user's behalf. select: the statement Generate Query writes into a tab, not run. Generate Count Query stays Studio's, written with countExpression. Stated only where the engine's dialect row names no request functions, since an object's requests have one writer. */
export type SqlRequestFunctions = {
  readonly table: FunctionName;
  readonly select: FunctionName;
} | null;

/** How the statements Studio writes for the engine quote a name, or null for Studio's default, which leaves bare a name that round-trips bare in lower case and double-quotes any other. double and backtick quote only a name that would not round-trip bare, with that character doubled inside; double-always and backtick-always quote every name. */
export type StatementIdentifierQuoting = "double" | "backtick" | "double-always" | "backtick-always" | null;

/** Where Generate Query's SELECT bounds its rows. limit: after the WHERE, as LIMIT 100. top: at the head, as SELECT TOP 100, with no LIMIT, for a grammar that takes no LIMIT clause. fetch-first: after the WHERE, as the standard's FETCH FIRST 100 ROWS ONLY, with no LIMIT, for a grammar that takes neither a LIMIT clause nor TOP. limit is the none value. */
export type SelectRowBound = "limit" | "top" | "fetch-first";

/** Whether a statement Studio writes for the engine ends with ;. semicolon: it does. none: the engine's grammar takes no terminator, so no statement Studio writes ends with one, and a one-statement selection the editor sends is read through the statement splitter, which drops its trailing ;. */
export type StatementTerminator = "semicolon" | "none";

/** A preview that reads a recent window of the table, newest first, for an engine where an unwindowed SELECT * reads the oldest rows first or past a limit of its own, or null where the preview is the unwindowed SELECT *. Studio writes the tree click's preview as the note as a comment line, then SELECT * FROM <table> WHERE <column> >= <since> ORDER BY <column> DESC, with no row bound in the text, and Generate Query adds each example as a comment line below it. column: the time column's name, quoted as the engine's quoting says, 1 to 128 UTF-16 code units. since: the window's lower bound as the engine's own expression, written into the statement as stated, 1 to 256 UTF-16 code units holding no ; and no comment opener, --, /* or #, so the window stays one expression of the one statement Studio writes and comments out none of its ORDER BY. note: the comment line above the preview, without its -- , 1 to 512 UTF-16 code units. examples: 1 to 8 comment lines, left out where Generate Query adds none, each without its -- and 1 to 512 UTF-16 code units, in which Studio fills {table} with the quoted table and {column} with the first float or integer column of the described columns, quoted, else value, quoted. Every text is one line with no control character (U+0000 to U+001F, U+007F to U+009F), no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type PreviewTimeWindow = {
  readonly column: string;
  readonly since: string;
  readonly note: string;
  readonly examples?: readonly string[];
} | null;

/** What the engine asks of the gates Studio decides before or around a provider. Every member is a claim: a request, never a fact Studio believes as declared. Studio grants a request only as far as the engine's grant allows, and reads a claim where no grant exists at its restrictive value, named at the end of each member's description. A claim left out is requested at its absent reading: its restrictive value, or, for the denied file access refusal and the masking exemption, no request of its own. */
export interface PolicyClaims {
  readonly writeReach: WriteReachClaim;
  /** Whether the engine's provider opens its handle under a file-access posture, opening with external file access off where the caller's is denied, so a denied handle and a full-reach one never share a cached provider or a borrowed handle. Restrictive value: true, which leaving the member out reads; it is stated only as false, by an engine that asks to be read so. */
  readonly readsFileAccessPosture?: false;
  /** The sentence a connection whose file access is denied is refused with before anything is opened, where the provider cannot confine that access; left out where a denied handle opens confined, which requests no refusal of its own, so the grant is the refusal of the engine's grant, and core's own where no grant exists. Restrictive value: a refusal, so every caller whose file access is denied is refused. */
  readonly deniedFileAccessRefusal?: string;
  /** Whether the engine keeps one handle per database file in a process, so every user of a connection is served the one provider instead of a provider of their own. Restrictive value: false, each user keeping a provider of their own, which leaving the member out reads; it is stated only as true. */
  readonly singleWriterFile?: true;
  /** Whether agent mode and MCP read the engine only beneath read roots a seed declares, refusing a connection that declares none. Restrictive value: true, which leaving the member out reads; it is stated only as false, by an engine that asks to be read so. */
  readonly readRootsRequired?: false;
  readonly agentCredentialForm: AgentCredentialFormClaim;
  readonly maskingExemptColumns?: MaskingExemption;
}

/** The form of the agent credential every agent acquisition of the engine takes. pair: a user and a password, both required. token: a password alone, sent as the bearer token instead of the connection's own, with no user. service-account-key: a password alone holding a service-account key, from which the provider mints its own access token, with no user. dedicated-user: a user other than the connection's own and that user's password, both required. none: the engine has no principal to sign an agent in as, so every agent credential is refused. The forms are unordered: a host reads a request that differs from Studio's record at its restrictive value. Restrictive value: none. */
export type AgentCredentialFormClaim = "pair" | "token" | "service-account-key" | "dedicated-user" | "none";

/** The result columns no masking rule of Studio masks on the engine, and why; left out where the engine exempts no column. Restrictive value: none, so every column the masking rules match stays masked. */
export interface MaskingExemption {
  /** A regular expression over a result column's name, compiled with no flag, that matches whole names only: it opens with ^, closes with an unescaped $ and keeps every alternative inside a group. */
  readonly column: string;
  /** Why the columns the pattern matches hold no value a masking rule protects. */
  readonly reason: string;
}

/** What Studio's code can write on the engine. none: no code of the provider can send a write on any write path. guarded: every write path it has is refused by a named gate while read-only mode holds. open: at least one path sends a write no Studio gate refuses. Studio keeps a connection's read-only mode only where the reach is not open, so no manifest states read-only enforcement. Restrictive value: open, under which read-only mode is refused, ordered open, guarded, none from the most restrictive. */
export type WriteReachClaim = "none" | "guarded" | "open";

/** What the engine asks of the gates Studio's MCP server decides. Every member is a claim: a request, never a fact Studio believes as declared. Studio grants a request only as far as the engine's grant allows, and reads a claim where no grant exists at its restrictive value, named at the end of each member's description. A claim left out is requested at its absent reading, its restrictive value. The engines agent and MCP statements run on are Studio's own record, which no manifest states. */
export interface McpClaims {
  /** Whether a connection of the engine may be exposed to MCP clients at all. Restrictive value: false, which leaving the member out reads; it is stated only as true. */
  readonly exposable?: true;
  /** Whether an MCP client may run a statement on the engine, beside the metadata tools exposable opens. Restrictive value: false, which leaving the member out reads; it is stated only as true. */
  readonly statementRead?: true;
  /** Whether reading the engine's metadata changes state the engine keeps, though it writes no data, so the metadata tool is not marked read-only. Restrictive value: true, which leaving the member out reads; it is stated only as false, by an engine that asks to be read so. */
  readonly metadataReadChangesState?: false;
  /** Whether MCP reads the engine only under an agent credential of the seed's own, refusing a connection that has none. Restrictive value: true. */
  readonly agentCredentialRequired: boolean;
}

/** What the engine's provider states its own code does: the reach of each write path, the answer of its metadata-only read and the result columns its inline editor refuses. Every member is a fact the provider declares, never a request: no gate of Studio reads it, so none is a claim, and Studio's census reads each back to the provider's own declaration. A review reads them as the evidence of the policy claims. */
export interface Safeguards {
  readonly writePaths: WritePaths;
  /** Each operation the engine's metadata-only read permits, in the provider's order, with the columns its answer holds; null where the provider answers its machine surfaces as it reads, which no empty list states. */
  readonly metadataOnly: readonly MetadataOnlyOperation[] | null;
  readonly inlineEditRefusedColumns?: InlineEditRefusal;
}

/** What the provider's code can send on each of Studio's four write paths: the query editor, object edit, maintenance and transactions. A provider that states no path is written open on every path, the reading Studio gives that absence. The policy claim writeReach is their summary: open where any path is open, else guarded where any is gated, else none. */
export interface WritePaths {
  readonly editor: WritePathEvidence;
  readonly objectEdit: WritePathEvidence;
  readonly maintenance: WritePathEvidence;
  readonly transaction: WritePathEvidence;
}

/** One write path's reach: absent, gated or open. */
export type WritePathEvidence = WritePathAbsent | WritePathGated | WritePathOpen;

/** The provider has no code on the path that can send a write. On the editor path it names the structural proof that keeps it so; elsewhere the proof is left out where it names none. */
export interface WritePathAbsent {
  readonly reach: "absent";
  readonly proof?: WritePathProof;
}

/** Provider code refuses every write on the path while read-only mode holds, naming the mode, before any request, and the gate names that code. */
export interface WritePathGated {
  readonly reach: "gated";
  readonly gate: WritePathProof;
}

/** The path sends a write no Studio gate refuses. */
export interface WritePathOpen {
  readonly reach: "open";
}

/** The export that keeps a write path's answer: its module by its path relative to the root of the package declaring the engine, under src/ with no dot segment and ending in .ts, and the export's name. */
export interface WritePathProof {
  readonly module: string;
  readonly symbol: string;
}

/** One operation a metadata-only read permits, by the name the provider gives it, and the columns its answer holds, in the answer's order, each named once. */
export interface MetadataOnlyOperation {
  readonly operation: string;
  readonly columns: readonly MetadataOnlyColumn[];
}

/** One column of a metadata-only answer and the kind of fact it holds. */
export interface MetadataOnlyColumn {
  readonly column: string;
  readonly kind: MetadataOnlyKind;
}

/** name: a name the store keeps for an object of its own, printable, 1 to 512 characters. count: a non-negative safe integer. flag: true or false. */
export type MetadataOnlyKind = "name" | "count" | "flag";

/** The result columns the engine's inline editor refuses to edit, by their type, and the reason a refused cell shows; left out where it refuses none by type. */
export interface InlineEditRefusal {
  /** A regular expression over a result column's type name, compiled with no flag. */
  readonly type: string;
  readonly reason: string;
}

/** The engine's object model, which an engine whose package offers objects.tree, objects.source or objects.keyScan, or whose maintenance specs or catalog capture name an object kind, states and every other engine may leave out: the container levels its tree draws, the object kinds its containers hold with what each kind's objects offer, the actions a row offers, how a container is addressed, named and walked, and the shape of its key scan. Every member is required, written as null, false or an empty list where the engine has none, except rowActions, tablesNeedContainer, maskedNameKinds and keyScan, each left out where the engine has none, and the members added to the schema later: declaresForeignKeys, whose absence claims neither, and addressNameList, the name list by whose spelling the agent's grounding writes an object's address, whose absence reads as the dotted segments. */
export interface ObjectModel {
  /** The engine's container levels, outermost first, exactly one of four lists: none where every object is addressed by its bare name, a lone schema, a lone catalog, or a catalog then the schema inside it. */
  readonly containerLevels: readonly ContainerLevel[];
  readonly containerPathShapes: ContainerPathShapes;
  /** engine: the schema level's segment of a container or object path is the engine's own spelling of a name of one or more parts joined by dots, each bare or quoted with the engine's identifier quote; null where every segment is a raw name. */
  readonly containerNameSpelling: "engine" | null;
  /** Every object kind the engine has, each once by id, in the order the tree draws their folders; an empty list draws no folder. */
  readonly objectKinds: readonly ObjectKind[];
  /** The actions a row of a kind the action names offers, in menu order; each reads and never writes. Left out where no row offers an action. */
  readonly rowActions?: readonly KindRowAction[];
  /** Whether each container the engine lists answers the object kinds it holds, so a named container is read only for those. */
  readonly containersNameKinds: boolean;
  /** true where a bare table name resolves nowhere unless the connection names a default container, so a completion inserts the container too; left out where a bare name resolves. */
  readonly tablesNeedContainer?: true;
  /** Whether the engine's relation rows are groupings it derives from a bounded read of what it stores, such as key prefixes, rather than objects it holds by those names, so no reader addresses a row as an object. */
  readonly tablesAreDerivedGroupings: boolean;
  readonly agentWalkScope: AgentWalkScope | null;
  /** Which containers a schema diff reads. agent-walk: the containers the agent walk scope names, read one level at a time from the top. session-container: the one container the server says the session is in, with the others offered by choice. null where a diff reads every container the connection reaches. */
  readonly schemaDiffScope: "agent-walk" | "session-container" | null;
  /** The object kinds whose names the engine masks in what its read-only statement path answers machine readers, each once; every one a kind the model states. Left out where the engine masks no kind's names. */
  readonly maskedNameKinds?: readonly ObjectKindId[];
  /** The shape of the walk objects.keyScan pages through the engine's key space, stated exactly where the package offers objects.keyScan; left out where it does not. */
  readonly keyScan?: KeyScanShape;
  /** Whether the engine declares foreign keys: false where it has none to declare, so a read that finds none says the engine declares none, and true where it declares them; left out where the engine claims neither. */
  readonly declaresForeignKeys?: boolean;
  /** The name of a name list of the engine's completion table (editor.language.completionData.nameLists) by whose spelling the agent's grounding writes the address of an object of that list's kinds: every segment of its path, joined and quoted as the list writes them, so the list writes every segment. Absent where every object's address is its path segments joined by dots. */
  readonly addressNameList?: EditorCompletionName;
}

/** The shape of an engine's key scan walk: the page sizes a request may ask for, the separator its key names nest by, how its cursor, its pattern and its total are spelled, and whether the walk also answers one level at a time, reads one numbered database, or takes its count as a hint. Each spelling is a value an engine needs so far, widened by the engine that needs another. */
export interface KeyScanShape {
  /** The keys a page asks for where the reader names no count, at most maxCount. */
  readonly defaultCount: number;
  /** The most keys a page may ask for. */
  readonly maxCount: number;
  /** The text a key name nests by, which the key browser groups keys on. */
  readonly separator: string;
  /** decimal: a cursor is one or more ASCII digits. opaque: a cursor is 1 to 131072 characters, each of A-Z, a-z, 0-9, underscore, hyphen and colon, which Studio hands back unchanged as the next request's and never reads, so the package reads it as untrusted input. Under both, 0 starts a walk and ends one. */
  readonly cursor: "decimal" | "opaque";
  /** prefix: a pattern is a literal text every key a page answers begins with. glob: a pattern in which * matches any run of characters, ? one character, [ to ] one character of a class, and a backslash takes the next character literally; Studio sends the reader's pattern as typed, trimmed, and for a folder of the key browser's tree the folder's name with each of \ * ? [ ] ^ escaped by a backslash, then the separator and *. The engine matches a glob pattern, and Studio does not hold a page's keys to it. */
  readonly pattern: "prefix" | "glob";
  /** none: the walk counts no total, so a page answers a total of 0. database: a page's total is the engine's own count of every key of the database walked, whatever the pattern. walk: a page's total is the count of the keys the walk covers. */
  readonly totalScope: "none" | "database" | "walk";
  /** true: the walk also answers one level at a time. A request that asks for a level is answered the keys directly under its pattern, which hold no separator after it, and the folders one separator deeper, each a prefix that begins with the pattern and ends at the first separator after it, each once, at most the request's count of keys and folders together, and the cursor of that level. A request that does not ask for one is the walk of keys. A level walk nests by a separator of one UTF-16 code unit, under a prefix pattern, no total, no numbered database and no count hint. An object: the same level walk, whose rootKind names the object kind whose tree rows are the walk's first segment. Left out, the walk answers keys only. */
  readonly levels?: true | KeyScanRootedLevels;
  /** numbered: the walk reads one numbered database, a container of the model's one container level. A request may name it by its number, and a request that names none walks the database the session is in. Studio does not hold the number to the databases the server has, so stating it makes every numbered database of a connection reachable by whoever may open the connection, and a number the server lacks is the package's refusal. Left out, the walk reads the key space the session reaches and a request names no database. */
  readonly database?: "numbered";
  /** hint: a request's count is a size the engine aims a page at, and a page may hold more keys than it, up to Studio's bound on a page's list. Left out, a page holds at most the request's count of keys. */
  readonly count?: "hint";
}

/** A level walk whose first segment tree rows name. rootKind: the object kind a row of which named n stands for the folder n followed by the separator, on which the object tree offers Browse Keys opening the walk there; stated only on an engine whose object model has no container level, naming a kind the model states and the object tree lists. */
export interface KeyScanRootedLevels {
  readonly rootKind: ObjectKindId;
}

/** One container level, in the engine's own words. id: its structural role, catalog for the outer of two levels or a lone catalog, and schema for the inner of two levels or a lone schema, as containerLevels admits them. */
export interface ContainerLevel {
  readonly id: "catalog" | "schema";
  /** The engine's own word for one container of the level, singular. */
  readonly label: string;
  readonly labelPlural: string;
}

/** Which container paths the engine accepts as an address. exact: only a path naming every level. prefixes: a path naming one level up to every level. A path longer than the levels is refused either way. */
export type ContainerPathShapes = "exact" | "prefixes";

/** One object kind and what its objects offer. role: relation, a thing rows are read from; routine, a thing that is called and has source; group, a thing that holds routines; attached, a thing that belongs to another object; config, a thing defined by text or a document. */
export interface ObjectKind {
  readonly id: ObjectKindId;
  readonly role: "relation" | "routine" | "group" | "attached" | "config";
  /** The engine's own word for one object of the kind, singular. */
  readonly label: string;
  readonly labelPlural: string;
  /** The language an object of the kind's definition is written in, stated exactly where the engine reads the definition back and shows it as the object's source; left out where an object of the kind has no source. */
  readonly sourceLanguage?: MonacoLanguageId;
  /** true where an object of the kind has columns the engine describes, so its row opens onto them; left out where it has none. */
  readonly hasColumns?: true;
  /** true where an object of the kind can have its definition edited and applied back; left out where it cannot. */
  readonly acceptsSourceEdits?: true;
  /** The kinds nested under an object of the kind, each once; left out where none is. */
  readonly childKinds?: readonly ObjectKindId[];
  /** The kind an object of the kind hangs off, rather than off its container; left out where it hangs off its container. */
  readonly attachedTo?: ObjectKindId;
  /** true where a row write against an object of the kind is meaningful, so the kind is offered as an import or inline edit target; left out where it is not. */
  readonly acceptsRowWrites?: true;
  /** key-browser: only the key browser enumerates the kind, a page at a time, so it draws no folder and no walk over every kind lists it; null where the object tree does. */
  readonly enumeratedBy: "key-browser" | null;
  /** true where counting and listing the kind's objects are one read, so a refused count is a refused listing; left out where they are two. */
  readonly countIsListing?: true;
  /** withheld: the kind's object names are listed to the user and never to a machine reader, which reads only their count; null where they may reach one. */
  readonly machineNames: "withheld" | null;
  readonly group?: KindGroup;
  /** true where only a session whose open names the kind in its refinement's objectKinds serves it, since only some of the engine's servers have it, so the declared model and every other session state it not; left out where every session serves it. */
  readonly servedWhereOpenNames?: true;
}

/** The folder a kind is drawn in between its container and its own folder; kinds that share an id share the folder, which takes the label of the first of them. Left out where the kind's folder is drawn in its container. */
export interface KindGroup {
  readonly id: string;
  readonly label: string;
}

/** One action a row of a named kind offers, which opens a tab running the statement the engine's query dialect writes for the object: for a provider package engine, the request the function its dialect row names at requestFunctions.rowAction writes on Studio's server. id: what that statement is asked for. activates: whether activating such a row runs the action instead of opening the kind's source, which at most one action may state for a kind. */
export interface KindRowAction {
  readonly id: string;
  readonly label: string;
  readonly kinds: readonly ObjectKindId[];
  readonly activates: boolean;
}

/** Which containers the agent's grounding walk reads, where it reads fewer than all. session-default: the one container the deepest level marks as the session's default, and each container alsoWalk names by its full path, alsoWalk left out where it names none. whenNoDefault, where the deepest level marks no default: parent-default-children reads the children of the one container the level above marks as its default, but each child skip names; left out where no container is read beyond alsoWalk. none: the walk reads no container, since every open whose policy is read-only answers no container and no object; the run is ungrounded, and the scope states neither alsoWalk nor whenNoDefault. */
export interface AgentWalkScope {
  readonly mode: "session-default" | "none";
  readonly alsoWalk?: readonly ContainerPath[];
  readonly whenNoDefault?: AgentWalkWhenNoDefault;
}

/** One container by its full path, the outermost level's name first. */
export type ContainerPath = readonly string[];

export interface AgentWalkWhenNoDefault {
  readonly walk: "parent-default-children";
  readonly skip: readonly string[];
}

/** One product the package was measured against: the engine that serves it, the versions claimed, the versions tested, and its notes, left out where it states none. */
export interface CompatibilityEntry {
  readonly engine: EngineId;
  readonly product: string;
  readonly versions: VersionRange | VersionList | ServiceVersions;
  readonly tested: readonly TestedVersion[];
  readonly notes?: readonly CompatibilityNote[];
}

/** One sentence about the product, which Studio shows as declared beside it: up to 300 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type CompatibilityNote = string;

export type ProductVersion = string;

/** Every version from one tested version to another, both included. */
export interface VersionRange {
  readonly kind: "range";
  readonly from: ProductVersion;
  readonly to: ProductVersion;
}

/** The versions named, and no other. */
export interface VersionList {
  readonly kind: "list";
  readonly list: readonly ProductVersion[];
}

/** A hosted service with no version of its own, measured on the date named. */
export interface ServiceVersions {
  readonly kind: "service";
  readonly measured: string;
}

/** A version the package's tests ran against, with the image they ran where one exists. */
export interface TestedVersion {
  readonly version: ProductVersion;
  readonly image?: ImageReference;
}

/** A container image, pinned by the full SHA-256 digest of its manifest. */
export interface ImageReference {
  readonly repository: string;
  readonly digest: string;
}

/** The tag of a tagged value, the form a value JSON cannot carry takes when it crosses a JSON boundary: an object whose own keys are exactly $ (the tag) and v (its payload). The value and payload each tag carries are stated by the value codec, @libredb/provider-sdk/values. */
export type ValueTag = "i64" | "bytes" | "ts" | "nf" | "obj";

/** How Studio draws the engine, each part optional: labels, the words its panels name the engine's objects and actions by; icon, its mark as shapes Studio draws itself; color, its identity colour. An absent part reads as Studio's default labels, neutral icon or neutral colour. */
export interface Presentation {
  readonly labels?: PresentationLabels;
  readonly icon?: PresentationIcon;
  readonly color?: IdentityColor;
}

/** The words Studio's panels name the engine's objects and actions by, in place of its default ones: the names of an object and a row, singular and plural; the actions on an object; the search field's placeholder; the maintenance cards' labels, titles and descriptions; and, each optional, the operation the vacuum action runs, the reindex card's words, and the sentences the slow query, session and table statistics panels show. Words people read, never a sentence a prompt says. */
export interface PresentationLabels {
  readonly entityName: LabelName;
  readonly entityNamePlural: LabelName;
  readonly rowName: LabelName;
  readonly rowNamePlural: LabelName;
  readonly selectAction: LabelAction;
  readonly generateAction: LabelAction;
  readonly analyzeAction: LabelAction;
  readonly vacuumAction: LabelAction;
  readonly vacuumActionOperation?: LabelMaintenanceType;
  readonly searchPlaceholder: LabelPlaceholder;
  readonly analyzeGlobalLabel: LabelAction;
  readonly analyzeGlobalTitle: LabelTitle;
  readonly analyzeGlobalDesc: LabelDescription;
  readonly vacuumGlobalLabel: LabelAction;
  readonly vacuumGlobalTitle: LabelTitle;
  readonly vacuumGlobalDesc: LabelDescription;
  readonly reindexGlobalLabel?: LabelAction;
  readonly reindexGlobalTitle?: LabelTitle;
  readonly reindexGlobalDesc?: LabelDescription;
  readonly slowQueriesEmptyState?: LabelDescription;
  readonly sessionsEmptyState?: LabelDescription;
  readonly tableStatsCaption?: LabelDescription;
}

/** A name of an object or a row, such as Topic or Messages: up to 32 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type LabelName = string;

/** An action's or a maintenance card's label: up to 48 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type LabelAction = string;

/** The search field's placeholder: up to 80 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type LabelPlaceholder = string;

/** A maintenance card's title: up to 96 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type LabelTitle = string;

/** A sentence a card or a panel shows: up to 512 UTF-16 code units with no control character (U+0000 to U+001F, U+007F to U+009F), so no line break, no line or paragraph separator (U+2028, U+2029), no bidi embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069) and no direction mark (U+200E, U+200F, U+061C). */
export type LabelDescription = string;

/** The maintenance operation the vacuum action runs, where it is not vacuum. */
export type LabelMaintenanceType = "vacuum" | "analyze" | "reindex" | "kill" | "optimize" | "check";

/** The engine's mark: up to 24 shapes Studio draws in order, inside its own 24-unit frame and with its own stroke, which a filled shape may state it is drawn without. A shape is data, never markup: no other element, attribute or text is read. */
export interface PresentationIcon {
  readonly shapes: readonly IconShape[];
}

/** One shape of a mark: an object whose one key names the shape. */
export type IconShape = IconCircleShape | IconEllipseShape | IconRectShape | IconPathShape | IconPolylineShape;

/** A circle. */
export interface IconCircleShape {
  readonly circle: IconCircle;
}

/** An ellipse. */
export interface IconEllipseShape {
  readonly ellipse: IconEllipse;
}

/** A rectangle. */
export interface IconRectShape {
  readonly rect: IconRect;
}

/** A path. */
export interface IconPathShape {
  readonly path: IconPath;
}

/** A polyline. */
export interface IconPolylineShape {
  readonly polyline: IconPolyline;
}

/** A circle: its centre and radius. */
export interface IconCircle {
  readonly cx: IconCoordinate;
  readonly cy: IconCoordinate;
  readonly r: IconCoordinate;
  readonly fill?: IconFill;
  readonly stroke?: IconStroke;
}

/** An ellipse: its centre and its two radii. */
export interface IconEllipse {
  readonly cx: IconCoordinate;
  readonly cy: IconCoordinate;
  readonly rx: IconCoordinate;
  readonly ry: IconCoordinate;
  readonly fill?: IconFill;
  readonly stroke?: IconStroke;
}

/** A rectangle: its corner, its size and, optionally, its corners' radius. */
export interface IconRect {
  readonly x: IconCoordinate;
  readonly y: IconCoordinate;
  readonly width: IconCoordinate;
  readonly height: IconCoordinate;
  readonly rx?: IconCoordinate;
  readonly fill?: IconFill;
  readonly stroke?: IconStroke;
}

/** A path: its data. */
export interface IconPath {
  readonly d: IconPathData;
  readonly fill?: IconFill;
  readonly stroke?: IconStroke;
}

/** A polyline: its points. */
export interface IconPolyline {
  readonly points: IconPoints;
  readonly fill?: IconFill;
  readonly stroke?: IconStroke;
}

/** A coordinate or a length on the mark's 24-unit grid, from 0 to 24. */
export type IconCoordinate = number;

/** A path's data in the SVG path grammar: up to 512 characters, beginning with a moveto, of the grammar's command letters (M, L, H, V, C, S, Q, T, A and Z, each in either case), digits, signs, dots, commas and spaces. */
export type IconPathData = string;

/** A polyline's points: up to 256 characters of digits, signs, dots, commas and spaces. */
export type IconPoints = string;

/** A filled shape's stroke: none, so Studio draws it without its own stroke. Only a shape whose fill is the mark's colour or a fixed colour states it, since an unfilled shape without a stroke draws nothing. */
export type IconStroke = "none";

/** A shape's fill: none, its default, the mark's colour, or a fixed colour. */
export type IconFill = "none" | "currentColor" | string;

/** One of the identity colours of Studio's theme (src/styles/theme.css), each a hue's base or its -alt step. */
export type IdentityColor =
  | "hue-amber"
  | "hue-amber-alt"
  | "hue-blue"
  | "hue-blue-alt"
  | "hue-cyan"
  | "hue-cyan-alt"
  | "hue-emerald"
  | "hue-emerald-alt"
  | "hue-fuchsia"
  | "hue-fuchsia-alt"
  | "hue-green"
  | "hue-green-alt"
  | "hue-indigo"
  | "hue-indigo-alt"
  | "hue-lime"
  | "hue-lime-alt"
  | "hue-mauve"
  | "hue-mist"
  | "hue-neutral"
  | "hue-olive"
  | "hue-orange"
  | "hue-orange-alt"
  | "hue-pink"
  | "hue-pink-alt"
  | "hue-purple"
  | "hue-purple-alt"
  | "hue-red"
  | "hue-red-alt"
  | "hue-rose"
  | "hue-rose-alt"
  | "hue-sky"
  | "hue-sky-alt"
  | "hue-slate"
  | "hue-slate-alt"
  | "hue-stone"
  | "hue-taupe"
  | "hue-teal"
  | "hue-teal-alt"
  | "hue-violet"
  | "hue-violet-alt"
  | "hue-yellow"
  | "hue-yellow-alt"
  | "hue-zinc";
