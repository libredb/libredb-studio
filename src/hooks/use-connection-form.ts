"use client";

import { appFetch } from "@/lib/config/base-path";
import { useState, useCallback, useMemo } from "react";
import {
  DatabaseConnection,
  ConnectionEnvironment,
  ENVIRONMENT_COLORS,
  SSLMode,
  SSLConfig,
  SSHTunnelConfig,
  type QueryWarning,
} from "@/lib/types";
import { describeWarning } from "@/components/results-grid/utils";
import {
  connectionFieldRefusal,
  connectionFieldShown,
  engineConnectionForm,
  hostUriSchemes,
  isFileBased,
  offersSshTunnel,
  sslPanelOffered,
  type ConnectionField,
} from "@/lib/db-ui-config";
import {
  type ConnectionFormSpec,
  declaredFieldStarts,
  isDeclaredField,
  savedDeclaredValues,
} from "@/lib/db/connection-form";
import {
  BODY_CONNECTION_FIELDS,
  type BodyConnectionField,
  type BodyFieldValues,
  initialFieldValues,
  isBodyConnectionField,
  savedFieldValue,
  savedFieldValues,
} from "@/lib/db/connection-fields";
import { connectionFormLayout, type DrawnField } from "@/lib/db/connection-field-layout";
import { servedPasteRows } from "@/lib/db/connection-string";
import type {
  ImportedContext,
  ImportedField,
  ImportedFieldName,
  ImportedSsl,
  ServerImportAnswer,
  ServerImportReading,
} from "@/lib/connection-import";
import {
  firstPasteClaimant,
  type ParsedConnection,
  parsePaste,
  readPaste,
  type ServerPasteAnswer,
} from "@/lib/connection-string-parser";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import { parseHostUri, tlsModeAfterScheme, withDeclaredTls, type HostUriResult } from "@/lib/connection-host-uri";
import { newLocalId } from "@/lib/ids";
import { type ClientCatalog, engineRefusal, servedEngine } from "@/lib/catalog/client-catalog";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { unusedPaste } from "@/lib/catalog/engines-not-in-use";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { enginePresentation } from "@/lib/engine-presentation";
import type { WriteReach } from "@/lib/db/write-reach";
import { credentialWarningFor } from "@/lib/db/credential-warnings";
import { hostReadingHint, readHostName } from "@/lib/db/connection-field-rules";

/**
 * Whether this editor OWNS a connection field or merely carries it.
 *
 * `buildConnection` rebuilds the whole connection from form state, so every field
 * without an input here used to disappear on save — silently, because a rebuilt
 * object looks complete. Three of them had consequences nobody would connect to a
 * rename: `seedId`/`managed` are a seed copy's provenance, and losing them made the
 * connection stop matching its seed, so the next load re-created the seed copy over
 * the top and discarded the edit entirely; `agentUser`/`agentPassword` are the
 * least-privilege execution profile (#328), so losing them downgrades an agent run to
 * the connection's main credentials without saying so.
 *
 * A `Record<keyof DatabaseConnection, ...>` rather than a list of names to copy, for
 * the reason `secret-fields.ts` gives about credentials: the failure mode of a
 * list is silence, and silence is exactly how this bug survived. A field added to
 * `DatabaseConnection`, `SSLConfig` or `SSHTunnelConfig` now fails `bun run typecheck`
 * until someone decides whether the editor owns it.
 *
 * `edited` is not "always written" — the form omits a value it has none for, which is
 * how turning TLS or the tunnel off actually clears them. It means the FORM decides.
 * `conditional` is preserved only while the related form setting remains unchanged.
 *
 * A field an engine declares for itself (`declaredFields` of its form) is no member of `DatabaseConnection`, so it has
 * no row here: the form owns every field the chosen engine declares, as `edited`, and writes it by its declared save
 * rule (`buildConnection`); a field the chosen engine declares with no dialog (`operatorOnlyFields` of its form) has no
 * box, so it is `preserved` by rule: an edit carries the value the target holds (`preservedOperatorOnlyFields`). A key
 * the target holds that the chosen engine does not declare is not carried, as no key outside this record is.
 */
type FieldOwnership = "edited" | "preserved" | "conditional";

const DRAWN_FIELDS_EDITED = Object.fromEntries(BODY_CONNECTION_FIELDS.map((field) => [field, "edited"])) as Record<
  BodyConnectionField,
  "edited"
>;

const FIELD_OWNERSHIP: Record<keyof DatabaseConnection, FieldOwnership> = {
  // Every core field the dialog's one renderer draws: its box owns it, so emptying the box, or choosing None, has to
  // CLEAR it. `preserved` would go on sending a credential, a context or a choice the user took away.
  ...DRAWN_FIELDS_EDITED,
  id: "edited",
  name: "edited",
  type: "edited",
  host: "edited",
  port: "edited",
  queryTimeout: "edited",
  connectionString: "edited",
  createdAt: "edited",
  // Preserve a custom color while the environment is unchanged; otherwise use its palette.
  color: "conditional",
  environment: "edited",
  ssl: "edited",
  sshTunnel: "edited",
  // The checkbox owns it, so unticking it has to CLEAR it. `preserved` would make the
  // box unticked on screen while the saved connection still skipped its scan.
  skipObjectScan: "edited",
  // The checkbox owns it, so unticking it has to CLEAR it (#1089): `preserved` would leave the box
  // unticked on screen while the saved connection went on refusing writes.
  readOnly: "edited",
  // The checkbox owns it, so unticking it has to CLEAR it (#786): `preserved` would keep a
  // connection sending its password without TLS after the user took the consent back.
  allowInsecureAuth: "edited",
  group: "preserved",
  managed: "preserved",
  seedId: "preserved",
  // The AI access panel's boxes own the agent credential, the MCP tick and the column values tick (#3632): emptying a box, or unticking, has to
  // CLEAR it. Where no panel is drawn (the published library) no control changes them, so an edit saves them as loaded.
  agentUser: "edited",
  agentPassword: "edited",
  agentReadRoots: "preserved",
  mcp: "edited",
  agentColumnValues: "edited",
};

const SSL_OWNERSHIP: Record<keyof SSLConfig, FieldOwnership> = {
  mode: "edited",
  caCert: "edited",
  clientCert: "edited",
  clientKey: "edited",
  rejectUnauthorized: "preserved",
};

const SSH_TUNNEL_OWNERSHIP: Record<keyof SSHTunnelConfig, FieldOwnership> = {
  enabled: "edited",
  host: "edited",
  port: "edited",
  username: "edited",
  authMethod: "edited",
  password: "edited",
  privateKey: "edited",
  passphrase: "edited",
  hostKeyFingerprint: "preserved",
};

/** What survives an edit untouched. Empty for a new connection, which has no past. */
function preservedFields<T extends object>(
  source: T | null | undefined,
  ownership: Record<keyof T, FieldOwnership>,
): Partial<T> {
  if (!source) return {};
  const carried: Partial<T> = {};
  for (const key of Object.keys(ownership) as (keyof T)[]) {
    if (ownership[key] !== "preserved") continue;
    const value = source[key];
    if (value !== undefined) carried[key] = value;
  }
  return carried;
}

/**
 * The fields the chosen engine declares for itself with no dialog (`operatorOnlyFields` of its form) that the edited
 * connection holds, each as it holds it: no box draws one, so an edit carries it, as every field the form does not own
 * is carried. Empty for a new connection and for an engine that declares none, so a connection switched to another
 * engine carries none of the earlier engine's.
 */
function preservedOperatorOnlyFields(
  config: Pick<ConnectionFormSpec, "operatorOnlyFields">,
  source: DatabaseConnection | null | undefined,
): Readonly<Record<string, unknown>> {
  if (!source) return {};
  const held = source as unknown as Readonly<Record<string, unknown>>;
  const carried: Record<string, unknown> = {};
  for (const field of config.operatorOnlyFields ?? []) {
    if (Object.hasOwn(held, field) && held[field] !== undefined) carried[field] = held[field];
  }
  return carried;
}

/**
 * The connection-scoped fields of a new connection, as the dialog first shows them.
 *
 * One object both seeds the state and drives the reset on close (#1125), so a field
 * added here cannot be left out of the reset: the reset walks a setter map whose type is
 * mapped over `keyof typeof CONNECTION_FORM_DEFAULTS`, which fails `bun run typecheck`
 * until the new field has a setter. Before this object the reset was a hand-kept list,
 * and it missed the TLS, SSH, environment and Advanced fields, so the next new
 * connection was tested and saved with the previous one's certificates and tunnel.
 *
 * The transient dialog state (`testResult`, the paste input, the degraded-save
 * acknowledgement) is not here: it resets on every close, edit mode included.
 *
 * A new connection names no engine, and so no port, until the person chooses one:
 * the dialog draws the engine's form once one is chosen, and choosing it sets the engine's port.
 */
export const CONNECTION_FORM_DEFAULTS = {
  type: null as string | null,
  name: "",
  host: "localhost",
  port: "",
  queryTimeout: "",
  connectionString: "",
  connectionMode: "host" as "host" | "connectionString",
  // Unlabelled until the user picks a label: Other shows no badge, where Local put a
  // LOCAL badge on every connection nobody labelled, cloud ones included.
  environment: "other" as ConnectionEnvironment,
  // SSL/TLS
  showSSL: false,
  sslMode: "disable" as SSLMode,
  caCert: "",
  clientCert: "",
  clientKey: "",
  // Advanced
  showAdvanced: false,
  // A leftover choice would open the next connection with no object list and no
  // explanation, which reads as an engine that answered nothing.
  skipObjectScan: false,
  // A leftover mode would make the next connection, on an engine whose provider enforces it, refuse
  // every write with nobody having asked it to.
  readOnly: false,
  // A leftover consent would send the next connection's password without TLS, a risk nobody
  // accepted for it (#786).
  allowInsecureAuth: false,
  // SSH tunnel. A leftover tunnel sends the next connection through the previous one's
  // bastion, with that bastion's password or private key.
  showSSH: false,
  sshEnabled: false,
  sshHost: "",
  sshPort: "22",
  sshUsername: "",
  sshAuthMethod: "password" as "password" | "privateKey",
  sshPassword: "",
  sshPrivateKey: "",
  sshPassphrase: "",
  // The AI access panel (#3632): the agent credential, and the tick that lists the connection to the owner's MCP tokens.
  agentUser: "",
  agentPassword: "",
  mcp: false,
  agentColumnValues: false,
  // Every core field the dialog's one renderer draws, as the empty box, which is also where choosing an engine starts
  // it. A leftover credential, context or choice would reach the next connection, another server,
  // as one nobody typed for it, so each is reset with the rest.
  ...initialFieldValues(),
};

type ConnectionFormDefaults = typeof CONNECTION_FORM_DEFAULTS;

/**
 * Whether a form field belongs to the server it was typed for (`true`: cleared when the engine or the server changes,
 * SF-002) or says nothing about it (`false`: kept). A record over every default rather than a list, so a field added
 * to `CONNECTION_FORM_DEFAULTS` fails the typecheck until someone decides which it is; see `startNewTarget`.
 */
const TARGET_SCOPED: Record<keyof ConnectionFormDefaults, boolean> = {
  // Every core field the dialog's one renderer draws is typed for the server in the Host box, or names how to sign in
  // to it.
  ...(Object.fromEntries(BODY_CONNECTION_FIELDS.map((field) => [field, true])) as Record<BodyConnectionField, true>),
  type: false,
  name: false,
  // Set by the caller: kept, or the engine's `defaultHost`, or the pasted one.
  host: false,
  port: true,
  queryTimeout: false,
  connectionString: true,
  connectionMode: true,
  environment: false,
  showSSL: false,
  sslMode: false,
  caCert: false,
  clientCert: false,
  clientKey: false,
  showAdvanced: true,
  skipObjectScan: false,
  readOnly: false,
  allowInsecureAuth: true,
  showSSH: false,
  sshEnabled: false,
  sshHost: false,
  sshPort: false,
  sshUsername: false,
  sshAuthMethod: false,
  sshPassword: false,
  sshPrivateKey: false,
  sshPassphrase: false,
  // An agent credential signs in to the server it was typed for, as the login does; the two ticks say nothing about it.
  agentUser: true,
  agentPassword: true,
  mcp: false,
  agentColumnValues: false,
};

const TARGET_SCOPED_FIELDS = (Object.keys(TARGET_SCOPED) as (keyof ConnectionFormDefaults)[]).filter(
  (key) => TARGET_SCOPED[key],
);

interface UseConnectionFormProps {
  /** Whether the dialog offers to add an engine that is not in use, so that no sentence sends the person to somebody. */
  canAddEngines?: boolean;
  isOpen: boolean;
  onClose: () => void;
  onConnect: (conn: DatabaseConnection) => void;
  editConnection?: DatabaseConnection | null;
  /**
   * Optional API adapter: when provided, bypasses the built-in /api/db/test-connection fetch.
   *
   * `degraded` carries the same distinction the route makes: the server accepted the
   * connection and refused the health read. An adapter that does not report it keeps
   * the old two-outcome behaviour. `warnings` is what the server cautioned while the
   * connection opened (#1401), and is read the same way.
   */
  onTestConnection?: (connection: DatabaseConnection) => Promise<{
    success: boolean;
    latency?: number;
    error?: string;
    degraded?: boolean;
    message?: string;
    warnings?: QueryWarning[];
    /** A statement that fixes a refusal, shown beside `error` with a Copy button; absent shows the sentence alone. */
    fixStatement?: string;
  }>;
  /**
   * Optional API adapter: when provided, bypasses the built-in POST /api/connections/import for an import read on the
   * server, handed the engine's type and the pasted text, and answering what that route answers.
   */
  onReadConnectionImport?: (type: string, text: string) => Promise<ServerImportAnswer>;
  /**
   * Optional API adapter: when provided, bypasses the built-in POST /api/connections/paste for a paste a provider
   * package's reader reads on the server, handed the engine's type and the claimed text, and answering what that route
   * answers.
   */
  onReadConnectionPaste?: (type: string, text: string) => Promise<ServerPasteAnswer>;
}

/** What the test route answered, in the shape both call sites read. */
interface TestOutcome {
  success: boolean;
  latency?: number;
  error?: string;
  degraded?: boolean;
  message?: string;
  warnings?: QueryWarning[];
  /** The 401 body's statement that fixes the refusal, when the provider knows one (src/lib/api/errors.ts). */
  fixStatement?: string;
}

/** A refusal's fix statement, as a key of the result the dialog shows, or nothing when the probe carried none. */
function fixStatementOf(result: TestOutcome): { fixStatement?: string } {
  return result.fixStatement ? { fixStatement: result.fixStatement } : {};
}

/** The declared values of a form whose engine declares no field of its own, and of a closed dialog. */
const NO_DECLARED_VALUES: Readonly<Record<string, string>> = Object.freeze({});

/** Why the dialog refuses to edit a target holding a declared field's value that is not text (`declaredValueRefusal`). */
export interface DeclaredValueRefusal {
  readonly reason: "declared-value-not-text";
  readonly sentence: string;
}

/**
 * Why the dialog cannot edit `connection`, whose engine's form is `config`: the first field the engine declares for
 * itself that holds a value that is not text, such as a number or a list a client wrote through the storage API, which
 * the dialog could neither draw nor save without changing; null where each declared field holds text or nothing
 * (absent or null). The sentence names the field by its label, never its value.
 */
function declaredValueRefusal(config: ConnectionFormSpec, connection: DatabaseConnection): DeclaredValueRefusal | null {
  const record = connection as unknown as Readonly<Record<string, unknown>>;
  for (const [field, { label }] of Object.entries(config.declaredFields ?? {})) {
    const value = record[field];
    if (value === undefined || value === null || typeof value === "string") continue;
    return {
      reason: "declared-value-not-text",
      sentence: `This connection holds a value in ${label} that is not text, which the connection dialog cannot draw or save.`,
    };
  }
  return null;
}

/**
 * The declared values the form holds for `connection`, whose engine's form is `config`: each field its engine declares
 * for itself as the connection holds it where it holds text, its start (`declaredFieldStarts`) otherwise.
 */
function declaredValuesOf(
  config: ConnectionFormSpec,
  connection: DatabaseConnection,
): Readonly<Record<string, string>> {
  const record = connection as unknown as Readonly<Record<string, unknown>>;
  return Object.fromEntries(
    Object.entries(declaredFieldStarts(config)).map(([field, start]) => {
      const value = record[field];
      return [field, typeof value === "string" ? value : start];
    }),
  );
}

/**
 * A connection without the fields its type's `fieldShownWhen` hides under the values it holds, so a credential the
 * dialog is not drawing (a token under a key pair sign-in, or a key under a token) is never saved or sent.
 */
function withoutHiddenFields(config: ConnectionFormSpec, connection: DatabaseConnection): DatabaseConnection {
  const values = connection as Partial<Record<ConnectionField, unknown>>;
  const hidden = (Object.keys(config.fieldShownWhen ?? {}) as ConnectionField[]).filter(
    (field) => !connectionFieldShown(config, field, values),
  );
  if (hidden.length === 0) return connection;
  const shown: Partial<Record<ConnectionField, unknown>> = { ...values };
  for (const field of hidden) delete shown[field];
  return shown as DatabaseConnection;
}

/**
 * What to show for a connection that exists and answers no health data.
 *
 * The server's own sentence, because it is the only thing that says which surface
 * refused - a missing keyspace, measured on a wire-compatible server - and a house phrasing
 * would replace it with something less specific.
 */
function degradedSentence(result: TestOutcome): string {
  return result.message ?? result.error ?? "Connected, but this server answered no health data.";
}

/**
 * The caution a successful connect carries, or null when there is none to give.
 *
 * Two sources, and either one makes the outcome a caution rather than a green tick: a
 * health read the server refused (`degraded`), and what the server itself said while
 * the connection opened (#1401). The second is the only sign that a server accepted
 * a session database that does not exist, which is a connection to the wrong place
 * rather than a degraded one, so its words are given whole.
 */
function cautionSentence(result: TestOutcome): string | null {
  const reported = result.warnings?.length
    ? `The server reported: ${result.warnings.map(describeWarning).join("; ")}`
    : null;
  if (result.degraded) return reported ? `${degradedSentence(result)} ${reported}` : degradedSentence(result);
  return reported ? `Connected. ${reported}` : null;
}

/**
 * The banner's three renderings. `success` and `error` are the two outcomes the
 * banner always had; `warning` is the missing third one (#498) - a caution that is
 * neither a completed action nor a refusal, such as a degraded connect/save offer or
 * a paste that filled the form but could not apply one setting. A single field
 * instead of `success` plus a `degraded` flag, because two booleans read together is
 * exactly the shape that let a caution wear a green tick in the first place.
 */
type TestResultTone = "success" | "warning" | "error";

/**
 * Which read-only control the connection dialog draws (#1089), from the write reach Studio grants the engine, read from
 * its entry in the page's engine catalog (`grants.writeReach`):
 * - `toggle` where every write path is gated (`guarded`), so the mode changes what the connection may send; never on a
 *   copy of a seed, which keeps `id: "seed:<id>"` and whose fields the server re-resolves from the operator's file and
 *   discards, so a toggle there would change nothing it claims to;
 * - `fixed` where Studio has no write path (`none`): a label stating the fact, seed copy included, since there is no
 *   choice to offer;
 * - `none` where a write path is open: the factory refuses `readOnly: true` there.
 */
export function readOnlyControl(
  reach: WriteReach,
  editConnection: DatabaseConnection | null | undefined,
): "toggle" | "fixed" | "none" {
  if (reach === "none") return "fixed";
  return reach === "guarded" && editConnection?.seedId === undefined ? "toggle" : "none";
}

/**
 * The statuses whose answer from POST /api/connections/import carries a sentence of Studio's the dialog shows as it is:
 * a malformed request (400), custom connections off (403), a text or body over its bound (413) and a spent rate limit
 * (429). Every other status, a 500 among them, is a failed read in the dialog's own fixed sentence.
 */
const IMPORT_REFUSAL_STATUSES: ReadonlySet<number> = new Set([400, 403, 413, 429]);

/** The statuses the paste route refuses a request with in a sentence of its own, read as that refusal. */
const PASTE_REFUSAL_STATUSES: ReadonlySet<number> = new Set([400, 403, 413, 429]);

/** The failure of a paste's server reading, for a failed read and for any answer of another shape. */
const PASTE_FAILED: ServerPasteAnswer = Object.freeze({ outcome: "failed" });

/** Whether `value` is a plain record of texts. */
function isTextRecord(value: unknown): value is Readonly<Record<string, string>> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string")
  );
}

/** Whether `value` is a list of texts. */
function isTextList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * `answer`, what the paste route or a host's adapter answered, read as data again: a reading of one of the route's
 * shapes, a refusal of the request's sentence, or a failure, for any answer of another shape.
 */
function serverPasteAnswer(answer: unknown): ServerPasteAnswer {
  if (typeof answer !== "object" || answer === null) return PASTE_FAILED;
  const { outcome, error, sentence, discardPaste, fields, notices, cautions } = answer as Record<string, unknown>;
  if (outcome === undefined && typeof error === "string") return { error };
  if (outcome === "unclaimed") return { outcome };
  if (outcome === "refused" && typeof sentence === "string" && typeof discardPaste === "boolean") {
    return { outcome, sentence, discardPaste };
  }
  if (outcome === "read" && isTextRecord(fields) && isTextList(notices) && isTextList(cautions)) {
    return { outcome, fields, notices, cautions };
  }
  return PASTE_FAILED;
}

/**
 * What the dialog draws for `answer`, what the import route or a host's adapter answered: the entries read, as the
 * panel's result, which the form reads as data again before it fills from one; a refusal's sentence; or a failure,
 * for a failed read and for any answer of another shape.
 */
function serverImportReading(answer: unknown): ServerImportReading {
  if (typeof answer !== "object" || answer === null) return { kind: "failed" };
  const { outcome, entries, refusals, error } = answer as Record<string, unknown>;
  if (outcome === "read" && Array.isArray(entries) && Array.isArray(refusals)) {
    return { kind: "read", result: { contexts: entries, refusals } };
  }
  if (outcome === undefined && typeof error === "string") return { kind: "refused", sentence: error };
  return { kind: "failed" };
}

/**
 * The engine the form is for. A new connection names none until the person chooses one,
 * and the dialog draws nothing that reads the engine until then, so a call with none is a defect of its
 * caller, never a state a person can reach.
 *
 * @throws {Error} When no engine is chosen.
 */
function chosenType(type: string | null): string {
  if (type === null) {
    throw new Error("No engine is chosen: the connection dialog draws this only once the person chooses an engine.");
  }
  return type;
}

/**
 * Engine `id` as a built connection's `type`, once `catalog` has accepted it as a served engine's id (`servedEngine`,
 * which refuses any other value by name).
 *
 * @throws {UnknownProviderError} For a value the catalog does not serve, as `servedEngine` raises it.
 */
function connectionType(catalog: ClientCatalog, id: string): string {
  return servedEngine(catalog, id).id;
}

/**
 * The Host box's text read as an address, for an engine that declares `hostAcceptsUri`, with an `https://` address
 * refused where the engine declares no TLS mode verifying the server (`withDeclaredTls`); a host for every other
 * engine, whose box keeps whatever is typed, as it always has.
 */
function readHostBox(config: ConnectionFormSpec, text: string): HostUriResult {
  const schemes = hostUriSchemes(config);
  return schemes.length === 0 ? { kind: "host" } : withDeclaredTls(parseHostUri(text, schemes), config.tlsModes);
}

/**
 * Why an imported entry fills nothing, each a fixed sentence: an entry carries credentials, so a refusal never repeats
 * a value or a key it was given.
 */
const IMPORT_REFUSALS = {
  editing: "An import fills a new connection, so it is not applied while a connection is being edited.",
  shape: "The imported entry is not in the shape an import gives, so nothing was filled.",
  field: "The imported entry names a field this connection type does not take, so nothing was filled.",
  value:
    "The imported entry gives a value that is not text, or a choice this connection type does not offer, so nothing was filled.",
  ssl: "The imported entry gives an SSL / TLS setting the dialog does not offer, or certificates without an SSL mode, so nothing was filled.",
} as const;

/** Every SSL mode, keyed so a mode added to `SSLMode` fails the typecheck until an import may name it. */
const IMPORTED_SSL_MODES: Readonly<Record<SSLMode, true>> = {
  disable: true,
  require: true,
  "verify-system": true,
  "verify-ca": true,
  "verify-full": true,
};

const IMPORTED_SSL_FIELDS: ReadonlySet<string> = new Set<keyof ImportedSsl>([
  "mode",
  "caCert",
  "clientCert",
  "clientKey",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The SSL modes under which the dialog draws the Client Certificate and Client Private Key boxes. */
const CLIENT_CERT_SSL_MODES: ReadonlySet<SSLMode> = new Set<SSLMode>(["verify-ca", "verify-full"]);

/** An imported entry copied into plain values, so what is checked is exactly what fills the form. */
interface ImportedSnapshot {
  readonly name: string;
  readonly notices: readonly string[];
  readonly fields: readonly (readonly [ImportedFieldName, string])[];
  readonly ssl: Readonly<Partial<ImportedSsl>> | undefined;
}

/**
 * Copies an imported entry into plain values, reading each of its parts once, or undefined when it is not in the
 * shape an import gives. A part that throws while it is read is a shape the entry does not have: the error is dropped
 * unread, since it may quote the pasted text.
 */
function snapshotImported(context: ImportedContext): ImportedSnapshot | undefined {
  try {
    const entry: unknown = context;
    if (!isPlainRecord(entry)) return undefined;
    const name = entry.name;
    const notices = entry.notices;
    const fields = entry.fields;
    const ssl = entry.ssl;
    if (typeof name !== "string" || !Array.isArray(notices) || !isPlainRecord(fields)) return undefined;
    if (ssl !== undefined && !isPlainRecord(ssl)) return undefined;
    const noticeList = [...notices];
    if (!noticeList.every((notice) => typeof notice === "string")) return undefined;
    return {
      name,
      notices: noticeList as string[],
      fields: Object.entries(fields) as [ImportedFieldName, string][],
      ssl: ssl === undefined ? undefined : (Object.fromEntries(Object.entries(ssl)) as Partial<ImportedSsl>),
    };
  } catch {
    return undefined;
  }
}

/**
 * Reads one imported entry for the engine of the form `config`: the snapshot to fill the form from, or why it cannot fill it. The entry comes
 * from a parser the type declares, which runs in the browser on pasted text, so it is read as data and read once:
 * every field must be one this type takes (never the consent to send a password without TLS), every value text and,
 * for a select, one of its choices, and the SSL / TLS settings only those the dialog draws, with a mode whenever there
 * are any: none for a file-based type, which draws no SSL panel, client certificates only under the modes that draw
 * their boxes, and no certificate at all with SSL off.
 */
function readImported(
  config: ConnectionFormSpec,
  context: ImportedContext,
): { readonly refusal: string } | { readonly snapshot: ImportedSnapshot } {
  const snapshot = snapshotImported(context);
  if (snapshot === undefined) return { refusal: IMPORT_REFUSALS.shape };
  for (const [field, value] of snapshot.fields) {
    if ((field as string) === "allowInsecureAuth" || !config.connectionFields.includes(field as ConnectionField)) {
      return { refusal: IMPORT_REFUSALS.field };
    }
    const choices = config.fieldOptions?.[field as ConnectionField];
    if (typeof value !== "string" || (choices !== undefined && !choices.some((choice) => choice.value === value))) {
      return { refusal: IMPORT_REFUSALS.value };
    }
  }
  const ssl = Object.entries(snapshot.ssl ?? {});
  if (ssl.length === 0) return { snapshot };
  if (isFileBased(config) || !ssl.some(([field]) => field === "mode")) return { refusal: IMPORT_REFUSALS.ssl };
  for (const [field, value] of ssl) {
    if (
      !IMPORTED_SSL_FIELDS.has(field) ||
      typeof value !== "string" ||
      (field === "mode" && !Object.hasOwn(IMPORTED_SSL_MODES, value))
    ) {
      return { refusal: IMPORT_REFUSALS.ssl };
    }
  }
  const { mode, caCert, clientCert, clientKey } = snapshot.ssl as Partial<ImportedSsl>;
  if (
    ((clientCert !== undefined || clientKey !== undefined) && !CLIENT_CERT_SSL_MODES.has(mode as SSLMode)) ||
    (caCert !== undefined && mode === "disable")
  ) {
    return { refusal: IMPORT_REFUSALS.ssl };
  }
  return { snapshot };
}

/**
 * The input kinds that deliver a whole value at once. A pasted or dropped address is split on arrival; a typed
 * one is not, because `http://l` is already a valid address and splitting it would take the box away from the
 * user mid-word. `buildConnection` splits a typed address instead.
 */
const WHOLE_VALUE_INPUTS: ReadonlySet<string> = new Set(["insertFromPaste", "insertFromDrop"]);

/** A drawn field's setter by its own name, `setApiPath` for `apiPath`. */
type NamedFieldSetters = { readonly [F in BodyConnectionField as `set${Capitalize<F>}`]: (value: string) => void };

function setterName(field: BodyConnectionField): string {
  return `set${field.charAt(0).toUpperCase()}${field.slice(1)}`;
}

export function useConnectionForm({
  isOpen,
  onConnect,
  editConnection,
  onTestConnection,
  onReadConnectionImport,
  onReadConnectionPaste,
  canAddEngines = false,
}: UseConnectionFormProps) {
  const engineCatalog = useEngineCatalog();
  /** The formats the Paste URL box reads, from the page's catalog, for its hint and its refusal alike. */
  const pasteFormats = useMemo(() => pasteFormatsText(engineCatalog.engines), [engineCatalog]);
  /**
   * The paste rows of the page's catalog (`servedPasteRows`): the URL forms the served engines declare, read here in
   * the browser by Studio's reader, and the readers provider packages export, which claim a text here by
   * their declared prefixes and read it on Studio's server (POST /api/connections/paste), the one server the dialog
   * sends the same credentials to on Test and Save.
   */
  const pasteRows = useMemo(() => servedPasteRows(engineCatalog.engines), [engineCatalog]);
  /**
   * Engine `id`'s form, composed from its entry in the page's catalog (`engineConnectionForm`): every read of an engine's
   * form below, for every served engine.
   */
  const formOf = useCallback((id: string) => engineConnectionForm(engineCatalog, id), [engineCatalog]);
  const D = CONNECTION_FORM_DEFAULTS;
  const [type, setType] = useState<string | null>(D.type);
  const [name, setName] = useState(D.name);
  const [host, setHost] = useState(D.host);
  const [port, setPort] = useState(D.port);
  const [queryTimeout, setQueryTimeout] = useState(D.queryTimeout);
  const [isTesting, setIsTesting] = useState(false);
  const [connectionString, setConnectionString] = useState(D.connectionString);
  const [connectionMode, setConnectionMode] = useState<"host" | "connectionString">(D.connectionMode);
  const [environment, setEnvironment] = useState<ConnectionEnvironment>(D.environment);
  const [testResult, setTestResult] = useState<{
    tone: TestResultTone;
    message: string;
    latency?: number;
    fixStatement?: string;
    /** The engine not in use a pasted address is for. */
    unusedEngine?: string;
  } | null>(null);
  const [pasteInput, setPasteInput] = useState("");
  const [showPasteInput, setShowPasteInput] = useState(false);
  /**
   * The caution the user has been shown on a save and may now click past: a connection with no
   * health surface, or what the server said while it opened (#1401). The sentence itself rather
   * than a flag, so a DIFFERENT caution on the next click is shown before anything is saved.
   */
  const [acknowledgedCaution, setAcknowledgedCaution] = useState<string | null>(null);

  // SSL/TLS
  const [showSSL, setShowSSL] = useState(D.showSSL);
  const [sslMode, setSSLMode] = useState<SSLMode>(D.sslMode);
  const [caCert, setCaCert] = useState(D.caCert);
  const [clientCert, setClientCert] = useState(D.clientCert);
  const [clientKey, setClientKey] = useState(D.clientKey);

  // The Advanced accordion, drawn for an engine that places a field there.
  const [showAdvanced, setShowAdvanced] = useState(D.showAdvanced);
  /**
   * Every core field the dialog's one renderer draws, in one record keyed by field, as typed: each is held, reset,
   * loaded for an edit, imported and saved by its descriptor (src/lib/db/connection-fields.ts), so a new core field is
   * a descriptor row and never a new piece of state here. A value is stored as typed, because the field's `save` rule
   * and the provider decide what of it is sent, and a provider's refusal names the field.
   */
  const [fieldValues, setFieldValues] = useState<BodyFieldValues>(initialFieldValues);
  /** One field's setter, stable across renders as a state setter is. */
  const setField = useCallback((field: BodyConnectionField, value: string) => {
    setFieldValues((current) => (current[field] === value ? current : { ...current, [field]: value }));
  }, []);
  /**
   * Every field the chosen engine declares for itself (`declaredFields` of its form), in one record keyed by name, as
   * typed: held beside `fieldValues` and never in it, since its names are the engine's own. Started for each new target
   * from the engine's form (`declaredFieldStarts`), loaded for an edit from the target, emptied with every other
   * connection field, and saved by each field's declared save rule (`buildConnection`).
   */
  const [declaredValues, setDeclaredValues] = useState<Readonly<Record<string, string>>>(NO_DECLARED_VALUES);
  /** One declared field's setter, stable across renders as a state setter is. */
  const setDeclaredValue = useCallback((field: string, value: string) => {
    setDeclaredValues((current) => (current[field] === value ? current : { ...current, [field]: value }));
  }, []);
  // The login, read by name for the credential warning.
  const { user, password } = fieldValues;
  /**
   * Read no catalog when this connection opens (#765).
   *
   * Drawn, and written by `buildConnection`, only for an engine whose package offers the object tree
   * (`declaredObjectTree`): elsewhere there is no list to leave unread. Any engine that lists objects can hold
   * an owner too big to scan on connect, so it is not behind the Advanced accordion.
   */
  const [skipObjectScan, setSkipObjectScan] = useState(D.skipObjectScan);
  /**
   * Refuse every write on this connection (#1089). Drawn as a box only where `readOnlyControl` says `toggle`, and
   * written by `buildConnection` only where the engine's write paths are gated, so a type switch with the box ticked
   * cannot produce a connection the factory refuses while the box that clears it is hidden, nor carry a field that
   * changes no write onto an engine Studio has no write path on.
   */
  const [readOnly, setReadOnly] = useState(D.readOnly);
  /**
   * Accept that a connection with no TLS sends its password in cleartext (#786). Drawn only
   * for an engine that takes the field, and only while SSL Mode is disable; the provider refuses a
   * connection with no TLS unless this is set.
   */
  const [allowInsecureAuth, setAllowInsecureAuth] = useState(D.allowInsecureAuth);

  // SSH Tunnel
  const [showSSH, setShowSSH] = useState(D.showSSH);
  const [sshEnabled, setSSHEnabled] = useState(D.sshEnabled);
  const [sshHost, setSSHHost] = useState(D.sshHost);
  const [sshPort, setSSHPort] = useState(D.sshPort);
  const [sshUsername, setSSHUsername] = useState(D.sshUsername);
  const [sshAuthMethod, setSSHAuthMethod] = useState<"password" | "privateKey">(D.sshAuthMethod);
  const [sshPassword, setSSHPassword] = useState(D.sshPassword);
  const [sshPrivateKey, setSSHPrivateKey] = useState(D.sshPrivateKey);
  const [sshPassphrase, setSSHPassphrase] = useState(D.sshPassphrase);

  // AI access (#3632): drawn by the standalone app's AI access panel alone.
  const [agentUser, setAgentUser] = useState(D.agentUser);
  const [agentPassword, setAgentPassword] = useState(D.agentPassword);
  const [mcp, setMcp] = useState(D.mcp);
  const [agentColumnValues, setAgentColumnValues] = useState(D.agentColumnValues);

  // Every connection-scoped setter but the drawn fields', keyed like the defaults. A mapped type over the defaults'
  // keys, so a field added to CONNECTION_FORM_DEFAULTS without a setter here fails the
  // typecheck instead of silently surviving the reset below. Memoized over nothing
  // but the setters it maps, which `useState` keeps stable: the walk the map feeds
  // runs from `handleConnect`'s `useCallback`, so the map's identity has to hold
  // still for that callback to stay valid across renders. The drawn fields are reset
  // through `setField`, by `resetField`.
  const resetSetters: {
    [K in Exclude<keyof ConnectionFormDefaults, BodyConnectionField>]: (value: ConnectionFormDefaults[K]) => void;
  } = useMemo(
    () => ({
      type: setType,
      name: setName,
      host: setHost,
      port: setPort,
      queryTimeout: setQueryTimeout,
      connectionString: setConnectionString,
      connectionMode: setConnectionMode,
      environment: setEnvironment,
      showSSL: setShowSSL,
      sslMode: setSSLMode,
      caCert: setCaCert,
      clientCert: setClientCert,
      clientKey: setClientKey,
      showAdvanced: setShowAdvanced,
      skipObjectScan: setSkipObjectScan,
      readOnly: setReadOnly,
      allowInsecureAuth: setAllowInsecureAuth,
      showSSH: setShowSSH,
      sshEnabled: setSSHEnabled,
      sshHost: setSSHHost,
      sshPort: setSSHPort,
      sshUsername: setSSHUsername,
      sshAuthMethod: setSSHAuthMethod,
      sshPassword: setSSHPassword,
      sshPrivateKey: setSSHPrivateKey,
      sshPassphrase: setSSHPassphrase,
      agentUser: setAgentUser,
      agentPassword: setAgentPassword,
      mcp: setMcp,
      agentColumnValues: setAgentColumnValues,
    }),
    [],
  );
  /** Puts one connection-scoped value back to its default, a drawn field through its record. */
  const resetField = useCallback(
    (key: keyof ConnectionFormDefaults) => {
      if (isBodyConnectionField(key)) {
        setField(key, CONNECTION_FORM_DEFAULTS[key]);
        return;
      }
      (resetSetters[key] as (value: ConnectionFormDefaults[typeof key]) => void)(CONNECTION_FORM_DEFAULTS[key]);
    },
    [resetSetters, setField],
  );
  /**
   * The setter an imported value of each field the dialog lays out itself goes to. A mapped type over them, so a
   * field added to `connectionFields` outside the descriptor registry's drawn fields without a setter here fails the
   * typecheck instead of being dropped from an import; a drawn field goes to its record. Memoized over nothing but
   * setters, which `useState` keeps stable, as `resetSetters` is.
   */
  const importSetters: { readonly [K in Exclude<ImportedField, BodyConnectionField>]: (value: string) => void } =
    useMemo(
      () => ({
        host: setHost,
        port: setPort,
        // An imported connection string is the one connected with, as a pasted one is.
        connectionString: (value) => {
          setConnectionString(value);
          setConnectionMode("connectionString");
        },
      }),
      [],
    );
  /**
   * A drawn field's setter for one type: the value, with every field the type draws only while this one holds
   * another value (`fieldShownWhen`) cleared from form state, so a credential of a method no longer chosen is not
   * kept out of sight. Switching a Sign-in field to a token and back asks for the key again; loading a connection
   * to edit sets the record directly.
   */
  const applyFieldValue = useCallback(
    (forType: string, field: DrawnField, value: string) => {
      if (isBodyConnectionField(field)) setField(field, value);
      else setDeclaredValue(field, value);
      const config = formOf(forType);
      const declaredStarts = declaredFieldStarts(config);
      for (const [shown, condition] of Object.entries(config.fieldShownWhen ?? {})) {
        if (condition === undefined || condition.field !== field || condition.equals === value) continue;
        // A declared field goes back to its start, a select with no None choice to its declared one.
        if (isDeclaredField(config, shown)) {
          setDeclaredValue(shown, declaredStarts[shown]);
          continue;
        }
        resetField(shown as keyof ConnectionFormDefaults);
      }
    },
    [setField, setDeclaredValue, resetField, formOf],
  );
  /** A drawn field's setter as the dialog's renderer calls it, for the type the dialog shows. */
  const setFieldValue = useCallback(
    (field: DrawnField, value: string) => applyFieldValue(chosenType(type), field, value),
    [type, applyFieldValue],
  );
  const resetConnectionFields = useCallback(() => {
    for (const key of Object.keys(CONNECTION_FORM_DEFAULTS) as (keyof ConnectionFormDefaults)[]) {
      resetField(key);
    }
    // No engine's declared field is a connection-scoped default: the record is emptied whole.
    setDeclaredValues(NO_DECLARED_VALUES);
  }, [resetField]);
  /**
   * Why the dialog cannot edit `target`: the page's engine catalog does not serve its type (`engineRefusal`), or a field
   * its engine declares for itself holds a value that is not text (`declaredValueRefusal`); null where it can.
   */
  const targetRefusal = useCallback(
    (target: DatabaseConnection) =>
      engineRefusal(engineCatalog, target.type) ?? declaredValueRefusal(formOf(target.type), target),
    [engineCatalog, formOf],
  );

  /**
   * Opens the Advanced accordion where a field the type declares there holds a value, so a loaded or imported value is
   * never filled out of sight: `values` the core fields' values and `declared` the declared fields' values, read as a
   * save writes them, as the dialog lays the form out.
   */
  const revealAdvanced = useCallback(
    (forType: string, values: BodyFieldValues, declared: Readonly<Record<string, string>>) => {
      const config = formOf(forType);
      const layout = connectionFormLayout(config, {
        ...savedFieldValues(values),
        ...savedDeclaredValues(config, declared),
      });
      if (layout.advanced.some(({ field }) => (declared[field] ?? "") !== "")) setShowAdvanced(true);
    },
    [formOf],
  );

  const isEditMode = !!editConnection;

  /*
    The four values that describe the last thing the dialog showed, rather than the
    connection being edited: the health verdict, the paste box, and the degraded-save
    acknowledgement.

    One function, two callers, because the two lists drifted once already: closing the
    dialog cleared all four while applying a new edit target cleared none, so a host that
    swaps `editConnection` without closing inherited the previous target's "click again"
    and saved the next one on its first click having reported nothing (#1180). Two copies
    of this list would be free to diverge again, so there is one.
  */
  const withdrawTransientState = () => {
    setTestResult(null);
    setShowPasteInput(false);
    setPasteInput("");
    // The next connection typed into this dialog has not been warned about anything.
    setAcknowledgedCaution(null);
  };

  // Populate form when editing.
  //
  // Adjusted while rendering rather than in an effect, per React's "adjusting some
  // state when a prop changes": these are user-editable inputs, so they have to be
  // state, and an effect committed a frame of the new connection's defaults before
  // repopulating. The `{ conn }` wrapper is a sentinel, not decoration — `null` means
  // "no prop applied yet", which is what lets the FIRST render apply the target;
  // seeding the state from `editConnection` directly would skip mount, and today's
  // effect does run on mount. Comparing on `.conn` keeps exactly the identity
  // semantics of the effect's old `[editConnection]` dependency.
  //
  // A target whose type the page's engine catalog does not serve (FND-1, or an engine only
  // refused packages name), which a host application can hand the published dialog, is
  // withdrawn to as any new target is and seeds nothing else: no
  // type, no engine config, no field. The form keeps its defaults and `editRefusal` below
  // says why, so the dialog refuses it by name instead of throwing in render or drawing
  // the record as a new connection, which names no engine. This runs whatever `isOpen` is.
  const [appliedEdit, setAppliedEdit] = useState<{ conn: DatabaseConnection | null | undefined } | null>(null);
  if (!appliedEdit || appliedEdit.conn !== editConnection) {
    setAppliedEdit({ conn: editConnection });
    if (editConnection) {
      // The transient values below belong to whatever was on screen, not to this target,
      // so applying a new one withdraws them exactly as closing the dialog does. Without
      // this the previous target's degraded-save acknowledgement carried over and the
      // next connection was saved on its first click having reported nothing (#1180).
      withdrawTransientState();
      resetConnectionFields();
    }
    if (editConnection && targetRefusal(editConnection) === null) {
      setType(editConnection.type);
      setName(editConnection.name);
      setHost(editConnection.host || "localhost");
      setPort(editConnection.port?.toString() || formOf(editConnection.type).defaultPort);
      setQueryTimeout(editConnection.queryTimeout?.toString() ?? "");
      setConnectionString(editConnection.connectionString || "");
      setEnvironment(editConnection.environment || CONNECTION_FORM_DEFAULTS.environment);
      if (editConnection.connectionString) {
        setConnectionMode("connectionString");
      }
      // Every drawn field overwritten, not set only where the connection carries it: a connection that carries no
      // value for a field must show the field's start, or the previously edited connection's value is saved onto it.
      const loaded = initialFieldValues();
      for (const field of BODY_CONNECTION_FIELDS) loaded[field] = editConnection[field] ?? loaded[field];
      setFieldValues(loaded);
      const declared = declaredValuesOf(formOf(editConnection.type), editConnection);
      setDeclaredValues(declared);
      revealAdvanced(editConnection.type, loaded, declared);
      // Overwritten, not set only when true: a connection that reads its catalog has to
      // show an unticked box, or the previously edited connection's choice is saved onto
      // it and the catalog silently stops being read.
      setSkipObjectScan(editConnection.skipObjectScan === true);
      // Overwritten, not set only when true, for the no-scan choice's reason: a connection that is not
      // read-only must show an unticked box, or the last one edited is saved onto it.
      setReadOnly(editConnection.readOnly === true);
      // Overwritten for the same reason: a connection that never accepted a cleartext password must
      // show an unticked box, or the last one edited is saved onto it.
      setAllowInsecureAuth(editConnection.allowInsecureAuth === true);
      // Overwritten for the same reason: the next save writes what the panel shows.
      setAgentUser(editConnection.agentUser ?? "");
      setAgentPassword(editConnection.agentPassword ?? "");
      setMcp(editConnection.mcp === true);
      setAgentColumnValues(editConnection.agentColumnValues === true);
      // SSL
      if (editConnection.ssl) {
        setSSLMode(editConnection.ssl.mode);
        setCaCert(editConnection.ssl.caCert || "");
        setClientCert(editConnection.ssl.clientCert || "");
        setClientKey(editConnection.ssl.clientKey || "");
        if (editConnection.ssl.mode !== "disable") setShowSSL(true);
      }
      // SSH
      if (editConnection.sshTunnel?.enabled) {
        setSSHEnabled(true);
        setShowSSH(true);
        setSSHHost(editConnection.sshTunnel.host);
        setSSHPort(editConnection.sshTunnel.port.toString());
        setSSHUsername(editConnection.sshTunnel.username);
        setSSHAuthMethod(editConnection.sshTunnel.authMethod);
        setSSHPassword(editConnection.sshTunnel.password || "");
        setSSHPrivateKey(editConnection.sshTunnel.privateKey || "");
        setSSHPassphrase(editConnection.sshTunnel.passphrase || "");
      }
    }
  }

  // Reset the form when the dialog closes, AND when the edit target goes away while it
  // is already closed — adjusted while rendering for the same reason as the block
  // above, and placed here so the two still run in the order the two effects did.
  //
  // The second trigger is what keeps the previous connection's credentials out of the
  // next dialog. Editing X and then clearing the target while closed leaves X's name,
  // user, password and database in this state, and the Add-Connection dialog opens with
  // them. The shell happens to clear `editConnection` and `isOpen` in the same handler,
  // so `isOpen` co-changes today — but that is the caller's business, and a credential
  // leak may not rest on it, so the guard covers the transition on its own terms.
  //
  // Presence, not identity: X -> Y is a new edit target, which the block above
  // repopulates in full, and re-running the reset for it would only rewrite the same
  // constants. The sentinel IS seeded from the props, unlike `appliedEdit` above,
  // because there is nothing for a mount pass to do: in edit mode the body skips the
  // field block entirely, and the four transient values it clears already start out
  // null/false/"".
  const [lastReset, setLastReset] = useState({ isOpen, isEditMode });
  if (isOpen !== lastReset.isOpen || isEditMode !== lastReset.isEditMode) {
    setLastReset({ isOpen, isEditMode });
    if (!isOpen) {
      withdrawTransientState();
      if (!editConnection) {
        // Every connection-scoped field, from the same object that seeded it (#1125).
        resetConnectionFields();
      }
    }
  }

  /**
   * Withdraws the result banner and the save acknowledgement when any field changes (SF-043): a Test result describes
   * the fields it was run on, so it must not stand beside different ones, and a caution clicked past for them must not
   * save these on the first click.
   */
  const withdrawResult = useCallback(() => {
    setTestResult(null);
    setAcknowledgedCaution(null);
  }, []);

  /** The refusal of the Host box's address the dialog is showing, if it is showing one, so an edit can clear it. */
  const [hostRefusal, setHostRefusal] = useState<{ tone: TestResultTone; message: string } | null>(null);
  const showHostRefusal = useCallback((sentence: string) => {
    const refusal = { tone: "error" as const, message: sentence };
    setHostRefusal(refusal);
    setTestResult(refusal);
  }, []);

  /**
   * The form emptied for another engine or server, so nothing typed for one is sent to another (SF-002): every
   * credential the server reads (password or token, private key and passphrase, the consent to a cleartext password),
   * every engine-specific context field (user, database, schema, warehouse, role, connection string and the rest) and
   * every field the engine declares for itself, a sign-in method, an API key pair or an auth database among them, goes
   * back to its default. Kept: what says nothing
   * about the server (name, environment, query timeout, the read-only and no-scan choices, as `applyImported` keeps
   * them), the Host box as `nextHost` gives it, and the network path, the SSL / TLS panel and the SSH tunnel, which a
   * type switch has always kept (`buildConnection` sends them only to an engine that offers them) and whose secrets go
   * to the user's own bastion or stay in the TLS handshake, never to the database server.
   */
  const startNewTarget = useCallback(
    (next: string, nextHost: string) => {
      for (const key of TARGET_SCOPED_FIELDS) resetField(key);
      setFieldValues(initialFieldValues());
      // Every declared field is typed for the server and the engine it was typed for.
      setDeclaredValues(declaredFieldStarts(formOf(next)));
      setType(next);
      setHost(nextHost);
      setPort(formOf(next).defaultPort);
      // The next server has not been warned about anything.
      setAcknowledgedCaution(null);
    },
    [resetField, formOf],
  );

  /**
   * The type as the dialog chooses it. Another engine opens with no credential or engine-specific field of the one
   * chosen before it (`startNewTarget`); its Host box keeps what was typed, unless the engine declares `defaultHost`,
   * which it then holds. Choosing the engine already chosen keeps everything typed for it.
   */
  const chooseType = useCallback(
    (next: string) => {
      if (next === type) return;
      startNewTarget(next, formOf(next).defaultHost ?? host);
    },
    [type, host, startNewTarget, formOf],
  );

  /**
   * The Host box's setter as the dialog calls it: the text, and the input kind that delivered it. For an engine
   * that declares `hostAcceptsUri`, a pasted or dropped `http(s)://` address fills Host and Port and raises SSL
   * Mode for `https://`, never lowering it, and a refused one says which part to remove. Everything else, and
   * every engine that declares nothing, is stored as typed. The edit load above calls the plain state setter, so
   * a stored host shows as it was saved.
   */
  const setHostFromInput = (text: string, inputType?: string) => {
    setHost(text);
    // A refusal is about the text it read, so an edit takes it away; any other result stays until the next test.
    setTestResult((current) => (current !== null && current === hostRefusal ? null : current));
    if (inputType === undefined || !WHOLE_VALUE_INPUTS.has(inputType)) return;
    splitHostAddress(text);
  };

  /**
   * A paste or drop into the Host box, given its own text before the box inserts it. For an engine that declares
   * `hostAcceptsUri`, an address (a `scheme://` text) replaces whatever the box holds and is split as a whole-value
   * paste is, so a prefilled `localhost` never prefixes it; the caller then cancels the box's own insertion.
   * Anything else returns false and is left to the box, which inserts it at the caret.
   */
  const takeHostAddress = (text: string): boolean => {
    if (readHostBox(formOf(chosenType(type)), text).kind === "host") return false;
    setHostFromInput(text, "insertFromPaste");
    return true;
  };

  /** Fills Host, Port and SSL Mode from an accepted address, or shows the refusal of a refused one. */
  const splitHostAddress = (text: string) => {
    const config = formOf(chosenType(type));
    const hostBox = readHostBox(config, text);
    if (hostBox.kind === "host") return;
    if (hostBox.kind === "refused") {
      showHostRefusal(hostBox.sentence);
      return;
    }
    setHost(hostBox.host);
    setPort(String(hostBox.port));
    const mode = tlsModeAfterScheme(hostBox.scheme, sslMode, config.tlsModes) ?? sslMode;
    if (mode !== sslMode) {
      setSSLMode(mode);
      setShowSSL(true);
    }
  };

  /**
   * The Host box as the user leaves it: a typed address is split as a paste is, so the dialog shows the host, port
   * and SSL Mode that Test Connection and Save will use, rather than splitting only inside `buildConnection`. A
   * keystroke never splits, because `http://l` is already a whole address.
   */
  const settleHost = () => splitHostAddress(host);

  const buildConnection = useCallback((): DatabaseConnection => {
    const engine = connectionType(engineCatalog, chosenType(type));
    const config = formOf(engine);
    // The Host box read here, because every test and save passes through this function: an address typed rather
    // than pasted is split now, and its scheme raises SSL Mode exactly as a paste does. A refused address never
    // reaches this point (`validateHostAddress`).
    const hostBox = readHostBox(config, host);
    const address = hostBox.kind === "uri" ? hostBox : undefined;
    const effectiveSslMode = address
      ? (tlsModeAfterScheme(address.scheme, sslMode, config.tlsModes) ?? sslMode)
      : sslMode;
    const sslConfig: SSLConfig | undefined =
      effectiveSslMode !== "disable"
        ? {
            mode: effectiveSslMode,
            ...(caCert ? { caCert } : {}),
            ...(clientCert ? { clientCert } : {}),
            ...(clientKey ? { clientKey } : {}),
            ...(editConnection?.ssl?.mode === effectiveSslMode
              ? preservedFields(editConnection.ssl, SSL_OWNERSHIP)
              : {}),
          }
        : undefined;

    const sshConfig: SSHTunnelConfig | undefined = sshEnabled
      ? {
          enabled: true,
          host: sshHost,
          port: parseInt(sshPort) || 22,
          username: sshUsername,
          authMethod: sshAuthMethod,
          ...(sshAuthMethod === "password" ? { password: sshPassword } : {}),
          ...(sshAuthMethod === "privateKey" ? { privateKey: sshPrivateKey } : {}),
          ...(sshPassphrase ? { passphrase: sshPassphrase } : {}),
          // A pinned host key belongs to this SSH endpoint, not to a replacement bastion.
          ...(editConnection?.sshTunnel?.host === sshHost && editConnection.sshTunnel.port === (parseInt(sshPort) || 22)
            ? preservedFields(editConnection.sshTunnel, SSH_TUNNEL_OWNERSHIP)
            : {}),
        }
      : undefined;

    /*
      Write only the addressing fields this engine actually takes — the same list the
      modal renders inputs from, which is now true: the dialog draws a box only for a field
      the engine declares (src/lib/db/connection-field-layout.ts), so a box exists exactly
      where a value is written. It did not hold when this comment was first written, and the gap was
      silent in both directions - some engines drew boxes nothing carried,
      while a key-value engine had its ACL user discarded by a list that omitted the field its own
      provider authenticates with. A file-addressed engine takes a
      path and nothing else, yet this used to write `host: "localhost"`, an empty user
      and password, and a port parsed out of an empty string. That looks harmless and
      is not: a seed descriptor carries none of them, so a copy the editor had touched
      stopped matching its seed, which discarded the user's edit on the next load and
      made the agent panel refuse a connection it had just accepted.
    */
    const addressedFields = new Set<string>(config.connectionFields);
    const savedFields: Partial<DatabaseConnection> = {};
    for (const field of BODY_CONNECTION_FIELDS) {
      const saved = addressedFields.has(field) ? savedFieldValue(field, fieldValues[field]) : undefined;
      if (saved !== undefined) Object.assign(savedFields, { [field]: saved });
    }
    // Every field the engine declares for itself, by its declared save rule. Its names are the engine's own, never a
    // core field's, so neither writes the other's.
    Object.assign(savedFields, savedDeclaredValues(config, declaredValues));

    // A field the type hides under the values below (`fieldShownWhen`) is dropped last, so one saved connection
    // holds one credential.
    return withoutHiddenFields(config, {
      // First, so a form-owned field always wins.
      ...preservedFields(editConnection, FIELD_OWNERSHIP),
      ...preservedOperatorOnlyFields(config, editConnection),
      id: editConnection?.id || newLocalId(),
      name: name || `${engine}-connection`,
      type: engine,
      ...(addressedFields.has("host") ? { host: address?.host ?? host } : {}),
      ...(addressedFields.has("port") ? { port: address?.port ?? parseInt(port) } : {}),
      // Every drawn field the engine takes, by its descriptor's `save` rule (src/lib/db/connection-fields.ts): before
      // the connection-string mode below, which takes the login away again.
      ...savedFields,
      ...(queryTimeout.trim() ? { queryTimeout: Number(queryTimeout) } : {}),
      createdAt: editConnection?.createdAt || new Date(),
      environment,
      color:
        editConnection?.color && (editConnection.environment ?? CONNECTION_FORM_DEFAULTS.environment) === environment
          ? editConnection.color
          : ENVIRONMENT_COLORS[environment],
      ...(sslConfig && sslPanelOffered(config) ? { ssl: sslConfig } : {}),
      // Only for an engine that offers the tunnel (#1088). A type switch keeps the SSH state, so a
      // tunnel switched on under another engine would otherwise reach a connection with no tunnel while its
      // panel, and so the one control that turns it off, is hidden. `sshTunnel` is form-owned, so
      // an edit saved without it also clears a stored one.
      ...(sshConfig && offersSshTunnel(engineCatalog, engine) ? { sshTunnel: sshConfig } : {}),
      ...(config.showConnectionStringToggle && connectionMode === "connectionString"
        ? {
            connectionString,
            host: undefined,
            port: undefined,
            user: undefined,
            password: undefined,
          }
        : {}),
      // Written only when it says something, like every other optional field here: a
      // stored `false` is noise on every connection ever saved.
      // Only for an engine that lists objects, which is where the box is drawn: a type switch keeps it.
      ...(skipObjectScan && servedEngine(engineCatalog, engine).declaredObjectTree ? { skipObjectScan } : {}),
      // Only for an engine whose write paths are gated (#1089), the rule the tunnel follows above: a type switch keeps
      // the box's state, the factory refuses `readOnly: true` where a path is open, and where Studio has no write
      // path the field changes no write. Written only when true, like the no-scan choice: `false` and absent are one
      // mode.
      ...(readOnly && servedEngine(engineCatalog, engine).grants.writeReach === "guarded" ? { readOnly: true } : {}),
      // Only for an engine that takes it, and only while no TLS is chosen, which is the only state the
      // box is drawn in (#786): consent left over from a type switch or a TLS mode is not sent.
      ...(allowInsecureAuth && addressedFields.has("allowInsecureAuth") && sslMode === "disable"
        ? { allowInsecureAuth: true }
        : {}),
      // Written only when they say something, like the choices above (#3632).
      ...(agentUser !== "" ? { agentUser } : {}),
      ...(agentPassword !== "" ? { agentPassword } : {}),
      ...(mcp ? { mcp: true } : {}),
      // Only for an engine that declares the reading, which is where the panel draws the tick: a type switch keeps it.
      ...(agentColumnValues && servedEngine(engineCatalog, engine).declaredColumnValues
        ? { agentColumnValues: true }
        : {}),
    });
  }, [
    sslMode,
    caCert,
    clientCert,
    clientKey,
    sshEnabled,
    sshHost,
    sshPort,
    sshUsername,
    sshAuthMethod,
    sshPassword,
    sshPrivateKey,
    sshPassphrase,
    editConnection,
    name,
    type,
    host,
    port,
    queryTimeout,
    environment,
    connectionMode,
    connectionString,
    skipObjectScan,
    readOnly,
    allowInsecureAuth,
    agentUser,
    agentPassword,
    mcp,
    agentColumnValues,
    fieldValues,
    declaredValues,
    engineCatalog,
    formOf,
  ]);

  /**
   * The one place the connection is probed, for both buttons.
   *
   * The two call sites had a copy each of the adapter/fetch branch, and the copies
   * had already diverged: the save path read only `success` and threw the rest of the
   * answer away, which is how a degraded outcome became indistinguishable from a
   * refusal.
   */
  const probeConnection = useCallback(
    async (conn: DatabaseConnection): Promise<TestOutcome> => {
      // Platform adapter: use callback instead of fetch
      if (onTestConnection) return await onTestConnection(conn);

      const response = await appFetch("/api/db/test-connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(conn),
      });

      return await response.json();
    },
    [onTestConnection],
  );

  const validateQueryTimeout = useCallback(() => {
    const value = Number(queryTimeout);
    if (queryTimeout.trim() && (!Number.isInteger(value) || value < 1 || value > 2147483647)) {
      setTestResult({
        tone: "error",
        message: "Query timeout must be a whole number between 1 and 2147483647 milliseconds.",
      });
      return false;
    }
    return true;
  }, [queryTimeout]);

  /**
   * Why the engine's declaration refuses the address in the Host box, said before anything is sent, as the timeout is:
   * a URI its Host URI schemes refuse, or a text its host reading reads no host from (a blank box is left to the
   * field's required rule); undefined where it refuses nothing.
   */
  const hostAddressRefusal = useCallback((): string | undefined => {
    const config = formOf(chosenType(type));
    const hostBox = readHostBox(config, host);
    if (hostBox.kind === "refused") return hostBox.sentence;
    return config.hostReading !== undefined && host.trim() !== "" && readHostName(config.hostReading, host) === null
      ? config.hostReading.refusal
      : undefined;
  }, [type, host, formOf]);

  const validateHostAddress = useCallback(() => {
    const sentence = hostAddressRefusal();
    if (sentence === undefined) return true;
    showHostRefusal(sentence);
    return false;
  }, [hostAddressRefusal, showHostRefusal]);

  /**
   * Why the engine's declared field checks (`fieldRules`) refuse the connection as it would be sent, so the value
   * judged is the value written; the refusal names the field and never the value, as the timeout's does. Undefined
   * where they refuse nothing.
   */
  const fieldRulesRefusal = useCallback(
    (): string | undefined => connectionFieldRefusal(formOf(chosenType(type)), buildConnection()),
    [type, buildConnection, formOf],
  );

  const validateFieldRules = useCallback(() => {
    const refusal = fieldRulesRefusal();
    if (refusal === undefined) return true;
    // A refusal of the Host box's own text is drawn under the box too, as a refused address is, and an edit of the box
    // takes it away (SF-025): a Host text its rules refuse was otherwise named only in the result banner.
    const hostAlone: ConnectionFormSpec = { ...formOf(chosenType(type)), connectionFields: ["host"] };
    if (connectionFieldRefusal(hostAlone, buildConnection()) === refusal) {
      showHostRefusal(refusal);
    } else {
      setTestResult({ tone: "error", message: refusal });
    }
    return false;
  }, [type, fieldRulesRefusal, buildConnection, showHostRefusal, formOf]);

  const handleTestConnection = useCallback(async () => {
    if (!validateQueryTimeout() || !validateHostAddress() || !validateFieldRules()) return;
    setIsTesting(true);
    setTestResult(null);

    try {
      const result = await probeConnection(buildConnection());
      const caution = cautionSentence(result);

      setTestResult({
        // A degraded connection IS connected, so it is not an error - but saying
        // "Connected successfully" and nothing else is what hid the missing
        // monitoring surface until the dashboard showed an error page. It is not a
        // plain success either: it is the same caution `handleConnect` offers below,
        // so it gets the same warning tone rather than the green tick. A server's own
        // caution at connect is the same class (#1401).
        tone: !result.success ? "error" : caution !== null ? "warning" : "success",
        message: result.success
          ? (caution ?? `Connected successfully${result.latency ? ` (${result.latency}ms)` : ""}`)
          : result.error || "Connection failed",
        ...(result.success ? {} : fixStatementOf(result)),
        latency: result.latency,
      });
    } catch {
      setTestResult({ tone: "error", message: "Network error - could not reach server" });
    } finally {
      setIsTesting(false);
    }
  }, [buildConnection, probeConnection, validateQueryTimeout, validateHostAddress, validateFieldRules]);

  const handleConnect = useCallback(async () => {
    if (!validateQueryTimeout() || !validateHostAddress() || !validateFieldRules()) return;
    setIsTesting(true);
    setTestResult(null);

    try {
      const conn = buildConnection();
      const result = await probeConnection(conn);

      if (!result.success) {
        setTestResult({ tone: "error", message: result.error || "Connection failed", ...fixStatementOf(result) });
        return;
      }

      /*
        A server that connects and runs statements is usable, so the save no longer
        depends on its health surface answering. Three published engines
        were unsaveable on that gate alone - one whose health read asks for a
        keyspace the build does not have, plus two (whose health reads died on the
        prepared-statement protocol until 2026-08-24) -
        while the editor and the object browser worked in full.

        What the save may NOT become is silent. The first click reports what the server
        refused, or what it cautioned while the connection opened (#1401), in its own
        words, and saves nothing; only a second click that meets the SAME caution saves.
        The acknowledgement is withdrawn when the dialog closes, and when a different edit
        target is applied while it stays open, so the next connection shown here is told
        too.
      */
      const caution = cautionSentence(result);
      if (caution !== null && caution !== acknowledgedCaution) {
        setAcknowledgedCaution(caution);
        setTestResult({
          // The save is being OFFERED, not refused, and not yet completed either - a
          // sentence that asks the user to click again does not belong under a
          // "success" tick (#498). This is the same class as the cautioned
          // `handleTestConnection` message above: connected, but the server answered
          // no health data or said something the user has to see first.
          tone: "warning",
          // The button's own label, because the dialog renders two of them: "Save
          // Changes" when editing and "Establish Connection" when creating, and naming
          // a button that is not on screen is worse than naming none.
          message: `${caution} Click ${isEditMode ? "Save Changes" : "Establish Connection"} again to save it anyway.`,
        });
        return;
      }

      onConnect(conn);
      /*
        A dialog a host keeps open after the save never runs the close path, so the
        save itself has to reset: every connection-scoped field from the same object
        that seeded it, the same walk (#1155). The hand-kept list this replaced
        cleared only the credentials, so the host, TLS, SSH tunnel and environment
        of the connection just saved stayed in the dialog and reached the next
        one's test and save.

        Edit mode resets nothing but the banner: the dialog is still bound to the
        connection just saved, the close path deliberately leaves an edit target's
        state alone for the same reason, and a half-cleared form would save a
        credential-less connection on a second "Save Changes" click.

        The acknowledgement is withdrawn here too, not only on close: the next
        connection typed into this same open dialog has not been warned about
        anything, and must not be saved on its first click.
      */
      if (!isEditMode) {
        resetConnectionFields();
        setAcknowledgedCaution(null);
      }
      setTestResult(null);
    } catch {
      setTestResult({ tone: "error", message: "Network error - could not reach server" });
    } finally {
      setIsTesting(false);
    }
  }, [
    buildConnection,
    acknowledgedCaution,
    isEditMode,
    onConnect,
    probeConnection,
    resetConnectionFields,
    validateQueryTimeout,
    validateHostAddress,
    validateFieldRules,
  ]);

  /**
   * Sends a claimed paste to be read on the server by the reader the engine's provider package exports: exactly
   * `{ type, text }` posted to POST /api/connections/paste, or handed to the host's `onReadConnectionPaste` in its
   * place, and answers what the route answered, read as data again (`serverPasteAnswer`). Only a POST body carries the
   * text, never a URL, and nothing here logs or keeps it.
   */
  const readPasteOnServer = useCallback(
    async (engine: string, text: string): Promise<ServerPasteAnswer> => {
      if (onReadConnectionPaste) return serverPasteAnswer(await onReadConnectionPaste(engine, text));
      const response = await appFetch("/api/connections/paste", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: engine, text }),
      });
      if (response.status !== 200 && !PASTE_REFUSAL_STATUSES.has(response.status)) return PASTE_FAILED;
      return serverPasteAnswer(await response.json());
    },
    [onReadConnectionPaste],
  );

  /** Fills the form from `parsed`, what the paste rows read of the Paste URL box, or says why it filled nothing. */
  const applyPasted = useCallback(
    (parsed: ParsedConnection | null) => {
      if (!parsed) {
        // An address of an engine that is on the server and not in use is named, and fills no other engine's form.
        const named = unusedPaste(engineCatalog.notInUse ?? [], pasteInput, canAddEngines);
        if (named !== null) {
          setTestResult({ tone: "warning", message: named.sentence, unusedEngine: named.engine });
          return;
        }
        setTestResult({
          tone: "error",
          // The list the box's hint shows, from one module, so the two cannot drift (SF-024).
          message: `Could not parse connection string. ${pasteFormats === "" ? "No engine in use reads one." : `Supported formats: ${pasteFormats}`}`,
        });
        return;
      }
      // A spelling the parser refuses as a whole applies nothing, its type included, and the paste stays open with its
      // text so it can be corrected.
      // A refusal whose text may hold a secret clears the box instead, and shows that engine's form, filling nothing: its
      // sentence names a box of that form.
      if (parsed.refusal) {
        if (parsed.discardPaste) {
          setPasteInput("");
          chooseType(parsed.type);
        }
        setTestResult({ tone: "error", message: parsed.refusal });
        return;
      }

      // Auto-switch DB type. A paste for another engine, or one naming another server than the Host box holds, starts
      // from an empty form, so the previous engine's or account's password, token, key, passphrase, database or schema
      // is never sent to the server the paste names (SF-002); one naming the same server fills in over what is typed.
      const parsedForm = formOf(parsed.type);
      // The host a text names: by the engine's host reading where it declares one, so an account and its URL are one
      // host; the text trimmed and lower-cased otherwise, and where the reading reads none.
      const reading = parsedForm.hostReading;
      const identity = (text: string) =>
        (reading === undefined ? null : readHostName(reading, text)) ?? text.trim().toLowerCase();
      const newTarget = parsed.type !== type || (parsed.host !== undefined && identity(parsed.host) !== identity(host));
      if (newTarget) startNewTarget(parsed.type, parsedForm.defaultHost ?? host);
      if (parsed.host) setHost(parsed.host);
      // A parse with no port (an np:/lpc: server, #1211) still switched the type above, so
      // the port is that type's default, as `chooseEngine` in ConnectionModal sets it,
      // rather than the previous engine's.
      const port = parsed.port || parsedForm.defaultPort;
      if (port) setPort(port);
      if (parsed.user) setField("user", parsed.user);
      if (parsed.password) setField("password", parsed.password);
      if (parsed.database) setField("database", parsed.database);
      // A paste that names a server names its warehouse too, or none: a leftover one would go to the new host and
      // resume, and bill, the previous DSN's compute there.
      if (parsed.host) setField("warehouse", parsed.warehouse ?? "");
      // A scheme that IS the transport (an https:// URL) carries TLS that no
      // field can express. Without this the form keeps its "disable" default and the
      // connection goes out as plaintext HTTP to a TLS port.
      if (parsed.sslMode) setSSLMode(parsed.sslMode);
      // The other fields a provider package's reader filled, each one Studio's server held to the engine's declaration:
      // a core field the renderer draws, or a field the engine declares for itself.
      for (const [field, value] of Object.entries(parsed.fields ?? {})) {
        if (isBodyConnectionField(field)) setField(field, value);
        else setDeclaredValue(field, value);
      }

      // A provider whose form offers the URI mode (`showConnectionStringToggle`) switches to it,
      // so the pasted string is what gets connected with rather than a lossy re-assembly
      // of the fields parsed out of it.
      if (parsedForm.showConnectionStringToggle && parsed.connectionString) {
        setConnectionString(parsed.connectionString);
        setConnectionMode("connectionString");
      }

      // Auto-fill name if empty
      if (!name) {
        const dbName = parsed.database || parsed.host || parsed.type;
        setName(`${dbName}`);
      }

      setShowPasteInput(false);
      setPasteInput("");
      // What a provider package's reader did not apply, in its own sentences, is a caution over the fields it filled.
      if (parsed.cautions !== undefined) {
        setTestResult({ tone: "warning", message: [...parsed.cautions, parsed.notice].filter(Boolean).join(" ") });
        return;
      }
      setTestResult({
        tone: "success",
        message: ["Connection string parsed successfully. Review the fields and connect.", parsed.notice]
          .filter(Boolean)
          .join(" "),
      });
    },
    [
      engineCatalog,
      canAddEngines,
      pasteInput,
      pasteFormats,
      name,
      type,
      host,
      setField,
      setDeclaredValue,
      chooseType,
      startNewTarget,
      formOf,
    ],
  );

  /**
   * Reads the Paste URL box over the page's paste rows: a text whose first claimant reads in the browser is read and
   * filled at once (`parsePaste`); one whose first claimant is a provider package's reader is sent to the server
   * (`readPaste` with `readPasteOnServer`), and an unclaimed answer hands it on to the next row that claims it. It
   * answers nothing for a text read at once, whose form is filled when it returns, and for a text sent, the promise
   * that settles once the form is filled or the refusal is shown.
   */
  const handlePasteConnectionString = useCallback((): Promise<void> | undefined => {
    const trimmed = pasteInput.trim();
    if (!trimmed) return undefined;
    const first = firstPasteClaimant(trimmed, pasteRows);
    if (first === undefined || first.reads === "browser") {
      applyPasted(parsePaste(trimmed, pasteRows));
      return undefined;
    }
    return readPaste(trimmed, pasteRows, readPasteOnServer).then(applyPasted, () => {
      setTestResult({ tone: "error", message: "Network error - could not reach server" });
    });
  }, [pasteInput, pasteRows, applyPasted, readPasteOnServer]);

  /**
   * Fills the form from one entry of the import the type declares (`connectionImport` in connection-form.ts). The entry
   * replaces every connection-scoped field, so nothing typed for another server, a password, a certificate, an SSH
   * tunnel or a connection string left in the paste box, is sent to this one: the form is reset, as a save resets it,
   * and then filled. The type, the environment, a name already typed and the choices about how to connect (read-only,
   * the object scan and the query timeout) are kept; with no name, the entry's own is used, and with no port, the
   * type's default. Only a new connection is filled: an edited one keeps fields the form does not own, such as an
   * agent's credentials, which belong to the server it was saved for. A refused entry fills nothing and says why in
   * the result banner. Returns whether the form was filled.
   */
  const applyImported = useCallback(
    (context: ImportedContext): boolean => {
      const engine = chosenType(type);
      const read: { readonly refusal: string } | { readonly snapshot: ImportedSnapshot } = isEditMode
        ? { refusal: IMPORT_REFUSALS.editing }
        : readImported(formOf(engine), context);
      if ("refusal" in read) {
        setTestResult({ tone: "error", message: read.refusal });
        return false;
      }
      const entry = read.snapshot;
      // What the reset below clears but the entry must not replace, captured before the reset.
      const kept = {
        engine,
        environment,
        name: name !== "" ? name : entry.name,
        readOnly,
        skipObjectScan,
        queryTimeout,
      };
      resetConnectionFields();
      setShowPasteInput(false);
      setPasteInput("");
      setType(kept.engine);
      setEnvironment(kept.environment);
      setName(kept.name);
      setReadOnly(kept.readOnly);
      setSkipObjectScan(kept.skipObjectScan);
      setQueryTimeout(kept.queryTimeout);
      setPort(formOf(engine).defaultPort);
      const config = formOf(engine);
      const imported = initialFieldValues();
      // Each declared field the entry does not name starts as a new form's does.
      const declared: Record<string, string> = { ...declaredFieldStarts(config) };
      for (const [field, value] of entry.fields) {
        if (isBodyConnectionField(field)) {
          imported[field] = value;
        } else if (isDeclaredField(config, field)) {
          declared[field] = value;
        } else {
          // `readImported` admitted only a field the engine takes, so a field neither drawn by core's renderer nor
          // declared by the engine is one of the fields the dialog lays out itself.
          importSetters[field as Exclude<ImportedField, BodyConnectionField>](value);
        }
      }
      setFieldValues(imported);
      setDeclaredValues(declared);
      revealAdvanced(engine, imported, declared);
      const ssl = entry.ssl;
      if (ssl?.mode !== undefined) {
        setSSLMode(ssl.mode);
        setShowSSL(ssl.mode !== "disable");
        setCaCert(ssl.caCert ?? "");
        setClientCert(ssl.clientCert ?? "");
        setClientKey(ssl.clientKey ?? "");
      }
      // The next server has not been warned about anything.
      setAcknowledgedCaution(null);
      setTestResult(
        entry.notices.length === 0
          ? { tone: "success", message: `Filled from ${entry.name}. Review the fields and connect.` }
          : { tone: "warning", message: `Filled from ${entry.name}. ${entry.notices.join(" ")}` },
      );
      return true;
    },
    [
      isEditMode,
      type,
      environment,
      name,
      readOnly,
      skipObjectScan,
      queryTimeout,
      resetConnectionFields,
      importSetters,
      revealAdvanced,
      formOf,
    ],
  );

  /**
   * Sends a pasted text to be read on the server for the chosen engine, whose import its provider package reads
   * (`runs: "server"` in src/lib/connection-import.ts): exactly `{ type, text }` posted to
   * POST /api/connections/import, or handed to the host's `onReadConnectionImport` in its place, and answers what the
   * panel draws. Only a POST body carries the text, never a URL, and nothing here logs or keeps it.
   */
  const readImportOnServer = useCallback(
    async (text: string): Promise<ServerImportReading> => {
      const engine = chosenType(type);
      if (onReadConnectionImport) return serverImportReading(await onReadConnectionImport(engine, text));
      const response = await appFetch("/api/connections/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: engine, text }),
      });
      if (response.status !== 200 && !IMPORT_REFUSAL_STATUSES.has(response.status)) return { kind: "failed" };
      return serverImportReading(await response.json());
    },
    [type, onReadConnectionImport],
  );

  /**
   * The engine picker's entries: every engine the page's catalog serves, in the picker's order (`inPickerOrder`),
   * each with its location, which the dialog groups by, its presentation
   * (`enginePresentation`), a provider package's engine with the icon and colour its presentation declares, or the
   * neutral icon and colour where it declares none, and the compatible products its package declares.
   */
  const dbTypes = useMemo(
    () =>
      inPickerOrder(engineCatalog.engines).map((engine) => {
        const { label, icon, color } = enginePresentation(engine);
        const products: readonly string[] = engine.relatives.map(({ product }) => product);
        return { value: engine.id, location: engine.client.location, label, icon, color, products };
      }),
    [engineCatalog],
  );
  // The refusal of the Host box's address, drawn under the box as well as in the result banner; an edit clears both.
  const hostError = testResult !== null && testResult === hostRefusal ? testResult.message : undefined;
  // The host the Host box names, under an engine that declares a host reading and where the reading reads one.
  const hostReading = type === null ? undefined : formOf(type).hostReading;
  const hostHint = hostReading === undefined ? undefined : hostReadingHint(hostReading, host);
  // With no engine chosen there is no control to draw and no credential to warn about.
  const readOnlyShown =
    type === null ? "none" : readOnlyControl(servedEngine(engineCatalog, type).grants.writeReach, editConnection);
  // The warning reads the credential `buildConnection` would send: a user left in state by another engine is not
  // this engine's, so it does not count where this engine takes no user name. It blocks nothing.
  const credentialWarning =
    type === null
      ? undefined
      : credentialWarningFor(formOf(type).credentialWarnings ?? [], {
          user: formOf(type).connectionFields.includes("user") ? user : "",
          password,
        });

  /**
   * Each drawn field's value and setter by its own name (`apiPath`, `setApiPath`), derived from the record, for
   * a caller that reads one field: the dialog itself reads the record through `fieldValues` and `setFieldValue`.
   */
  const fieldsByName = {
    ...fieldValues,
    ...(Object.fromEntries(
      BODY_CONNECTION_FIELDS.map((field) => [setterName(field), (value: string) => setFieldValue(field, value)]),
    ) as NamedFieldSetters),
  };

  return {
    /**
     * Why the edit target cannot be edited: the page's engine catalog does not serve its type, which is missing, not
     * text or names no engine (FND-1), or names an engine only refused packages name, with the server's sentence; or a
     * field its engine declares for itself holds a value that is not text (`declaredValueRefusal`). Null without a
     * target and for a target the dialog can edit, a provider package's engine's included. Derived on every render,
     * never stored.
     */
    editRefusal: editConnection ? targetRefusal(editConnection) : null,
    // Connection fields
    type,
    setType: chooseType,
    fieldValues,
    declaredValues,
    setFieldValue,
    ...fieldsByName,
    name,
    setName,
    host,
    setHost: setHostFromInput,
    takeHostAddress,
    settleHost,
    hostError,
    /** "Studio connects to <host>." for a Host box its engine's host reading reads, drawn under the box. */
    hostHint,
    port,
    setPort,
    queryTimeout,
    setQueryTimeout,
    connectionString,
    setConnectionString,
    connectionMode,
    setConnectionMode,
    environment,
    setEnvironment,

    // UI state
    isTesting,
    testResult,
    setTestResult,
    withdrawResult,
    pasteInput,
    setPasteInput,
    showPasteInput,
    setShowPasteInput,
    isEditMode,

    // SSL/TLS
    showSSL,
    setShowSSL,
    sslMode,
    setSSLMode,
    caCert,
    setCaCert,
    clientCert,
    setClientCert,
    clientKey,
    setClientKey,

    // Advanced
    showAdvanced,
    setShowAdvanced,
    skipObjectScan,
    setSkipObjectScan,
    /** Whether the dialog draws the no-scan choice: only for a chosen engine that lists objects. */
    offersObjectScanChoice: type !== null && servedEngine(engineCatalog, type).declaredObjectTree,
    readOnly,
    setReadOnly,
    allowInsecureAuth,
    setAllowInsecureAuth,

    // SSH Tunnel
    showSSH,
    setShowSSH,
    sshEnabled,
    setSSHEnabled,
    sshHost,
    setSSHHost,
    sshPort,
    setSSHPort,
    sshUsername,
    setSSHUsername,
    sshAuthMethod,
    setSSHAuthMethod,
    sshPassword,
    setSSHPassword,
    sshPrivateKey,
    setSSHPrivateKey,
    sshPassphrase,
    setSSHPassphrase,

    // AI access
    agentUser,
    setAgentUser,
    agentPassword,
    setAgentPassword,
    mcp,
    setMcp,
    agentColumnValues,
    setAgentColumnValues,

    // Handlers
    handleTestConnection,
    handleConnect,
    /**
     * The connection a save would write from the fields as they stand, for a reader that checks it before the save,
     * as the AI access panel checks its agent credential (#3632). Only once an engine is chosen.
     */
    buildConnection,
    hostAddressRefusal,
    fieldRulesRefusal,
    handlePasteConnectionString,
    applyImported,
    readImportOnServer,

    // Derived data
    dbTypes,
    pasteFormats,
    readOnlyControl: readOnlyShown,
    credentialWarning,
  };
}

/** The connection form the dialog draws: the form hook's answer. */
export type ConnectionForm = ReturnType<typeof useConnectionForm>;
