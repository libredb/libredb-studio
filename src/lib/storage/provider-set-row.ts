import {
  PROVIDER_SET_ACTIONS,
  type ProviderSetAction,
  type ProviderSetHistoryRow,
  ProviderSetRowError,
  type ProviderSetSave,
  type ProviderSetVersion,
  type ProviderSetVersionSummary,
  REPLICA_STATES,
  type ReplicaState,
  type StoredConnectionEngine,
  type StoredConnectionEngines,
  type StoredProviderPlan,
  type StoredReplica,
} from "./types";

/**
 * The rows of the three provider set tables as both drivers return them, and the one reading of the `connections` rows
 * the removal warning takes. A value this version does not know (an action, a state, a version that is no positive
 * integer) throws by name: a row written by a newer version or by hand is never read as one this version understands.
 * For a row of `provider_set_versions` the error is a `ProviderSetRowError` with the row's number, which tells a row that
 * was read and refused from a store that did not answer.
 */

/** Columns of `provider_set_versions` without `document`. */
export interface ProviderSetSummaryRow {
  version: number | string;
  digest: string;
  author: string;
  action: string;
  subject: string;
  created_at: string;
}

export interface ProviderSetVersionRow extends ProviderSetSummaryRow {
  document: string;
}

/** Columns of `provider_set_plans`. */
export interface ProviderPlanRow {
  id: string;
  base_version: number | string;
  document: string;
  digest: string;
  action: string;
  subject: string;
  report: string;
  author: string;
  created_at: string;
  expires_at: string;
}

/** Columns of `provider_replicas`. */
export interface ReplicaRow {
  replica: string;
  running_version: number | string | null;
  running_digest: string | null;
  state: string;
  detail: string | null;
  booted_at: string;
  seen_at: string;
}

export const SET_SUMMARY_COLUMNS = "version, digest, author, action, subject, created_at";
export const SET_VERSION_COLUMNS = `${SET_SUMMARY_COLUMNS}, document`;
export const PLAN_COLUMNS =
  "id, base_version, document, digest, action, subject, report, author, created_at, expires_at";
export const REPLICA_COLUMNS = "replica, running_version, running_digest, state, detail, booted_at, seen_at";

/** Makes the error of a row that is refused from its sentence. */
type RowRefusal = (message: string) => Error;

const plainError: RowRefusal = (message) => new Error(message);

function integerOf(value: number | string, minimum: number, where: string, refusal = plainError): number {
  const integer = Number(value);
  if (!Number.isSafeInteger(integer) || integer < minimum) throw refusal(`${where} is ${value}`);
  return integer;
}

function actionOf(value: string, where: string, refusal = plainError): ProviderSetAction {
  const action = PROVIDER_SET_ACTIONS.find((known) => known === value);
  if (action === undefined)
    throw refusal(`${where} has action ${JSON.stringify(value)}, which this version does not know`);
  return action;
}

function stateOf(value: string, where: string): ReplicaState {
  const state = REPLICA_STATES.find((known) => known === value);
  if (state === undefined)
    throw new Error(`${where} has state ${JSON.stringify(value)}, which this version does not know`);
  return state;
}

export function setSummaryFromRow(row: ProviderSetSummaryRow): ProviderSetVersionSummary {
  const where = `provider_set_versions row ${row.version}`;
  const refusal: RowRefusal = (message) => new ProviderSetRowError(Number(row.version), message);
  return {
    version: integerOf(row.version, 1, `${where}: version`, refusal),
    digest: row.digest,
    author: row.author,
    action: actionOf(row.action, where, refusal),
    subject: row.subject,
    createdAt: row.created_at,
  };
}

export function setVersionFromRow(row: ProviderSetVersionRow): ProviderSetVersion {
  return { ...setSummaryFromRow(row), document: row.document };
}

/** `row` as the history gives it: read, or named by its number with why it cannot be read. */
export function historyRow(row: ProviderSetVersionRow): ProviderSetHistoryRow {
  try {
    const read = setVersionFromRow(row);
    return { version: read.version, row: read };
  } catch (error) {
    if (!(error instanceof ProviderSetRowError)) throw error;
    return { version: error.version, unreadable: error.message };
  }
}

/** The version `save` writes, the one above its base. */
export function savedVersion(save: ProviderSetSave): ProviderSetVersion {
  return {
    version: save.baseVersion + 1,
    digest: save.digest,
    author: save.author,
    action: save.action,
    subject: save.subject,
    createdAt: save.now,
    document: save.document,
  };
}

/** The version's columns in `SET_VERSION_COLUMNS` order, as every store writes them. */
export function setVersionValues(version: ProviderSetVersion): (string | number)[] {
  return [
    version.version,
    version.digest,
    version.author,
    version.action,
    version.subject,
    version.createdAt,
    version.document,
  ];
}

export function planFromRow(row: ProviderPlanRow): StoredProviderPlan {
  const where = `provider_set_plans row ${row.id}`;
  return {
    id: row.id,
    baseVersion: integerOf(row.base_version, 0, `${where}: base_version`),
    document: row.document,
    digest: row.digest,
    action: actionOf(row.action, where),
    subject: row.subject,
    report: row.report,
    author: row.author,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

export function replicaFromRow(row: ReplicaRow): StoredReplica {
  const where = `provider_replicas row ${row.replica}`;
  return {
    replica: row.replica,
    runningVersion:
      row.running_version === null ? null : integerOf(row.running_version, 1, `${where}: running_version`),
    runningDigest: row.running_digest,
    state: stateOf(row.state, where),
    detail: row.detail,
    bootedAt: row.booted_at,
    seenAt: row.seen_at,
  };
}

/** The replica's columns in `REPLICA_COLUMNS` order, as both drivers bind them. */
export function replicaValues(row: StoredReplica): (string | number | null)[] {
  return [row.replica, row.runningVersion, row.runningDigest, row.state, row.detail, row.bootedAt, row.seenAt];
}

/** The plan's columns in `PLAN_COLUMNS` order, as both drivers bind them. */
export function planValues(plan: StoredProviderPlan): (string | number)[] {
  return [
    plan.id,
    plan.baseVersion,
    plan.document,
    plan.digest,
    plan.action,
    plan.subject,
    plan.report,
    plan.author,
    plan.createdAt,
    plan.expiresAt,
  ];
}

function textOrNull(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

/**
 * The connections of every `connections` row, by owner: each list element that is an object gives its `id`, `name`
 * and `type`, and nothing else of it is read; an element that is not an object is no connection (the rule of
 * ./connection-secrets.ts). A row whose text does not parse, or parses as no list, is named, never dropped.
 */
export function connectionEnginesOf(rows: readonly { user_id: string; data: string }[]): StoredConnectionEngines {
  const connections: StoredConnectionEngine[] = [];
  const unreadable: StoredConnectionEngines["unreadable"] = [];
  for (const row of rows) {
    let list: unknown;
    try {
      list = JSON.parse(row.data);
    } catch {
      // JSON.parse of text throws only a SyntaxError.
      unreadable.push({ owner: row.user_id, reason: "not-json" });
      continue;
    }
    if (!Array.isArray(list)) {
      unreadable.push({ owner: row.user_id, reason: "not-a-list" });
      continue;
    }
    for (const element of list) {
      if (typeof element !== "object" || element === null || Array.isArray(element)) continue;
      const record = element as Record<string, unknown>;
      connections.push({
        owner: row.user_id,
        id: textOrNull(record, "id"),
        name: textOrNull(record, "name"),
        type: textOrNull(record, "type"),
      });
    }
  }
  return { connections, unreadable };
}
