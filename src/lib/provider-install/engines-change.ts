/**
 * The save of Admin, Engines, POST /api/admin/engines (docs/PROVIDER_HOST.md, "Choosing the engines"): the packages to
 * have in use, one package to have in use beside those of the newest version, or the version to go back to. Each is a new
 * version of the provider set, written over the version the page was drawn from and no other, so of two saves from one
 * version the second is refused. It applies at the next start of each running copy, and nothing here restarts one.
 *
 * Every save and every refusal is an audit event, which says how many engines change and never names a connection.
 */
import type { BoundedJson } from "@/lib/api/bounded-json";
import { type AuditReason, emitAuditEvent } from "@/lib/audit";
import { ProviderSetConflict, ProviderSetRowError, type ProviderSetStore } from "@/lib/storage/types";
import { isJsonObject } from "./document-forms";
import { engineTotal } from "./engine-counts";
import type { NewestVersion } from "./engines-answer-types";
import {
  accessOf,
  type EnginesDependencies,
  type EnginesReading,
  enginesBody,
  EnginesStoreError,
  ofStore,
  readEngines,
  readFurther,
  storeUnavailable,
} from "./engines-screen";
import { type ReadOnlyAccess, readOnlySentence } from "./engines-sentences";
import {
  addedChoice,
  backSubject,
  type ChoiceContent,
  enginesOf,
  newestContent,
  type ReadVersion,
  readVersion,
  savedChoice,
  wayBack,
} from "./engines-view";
import type { ScreenAnswer } from "./screen";
import { choiceDocument } from "./set";
import { readStoredSet } from "./stored-set";

const ROUTE = "POST /api/admin/engines";

/** The most packages one save names, more than any server holds. */
const MOST_NAMES = 512;

/** The most bytes of a body the route reads: that many names at their longest. */
export const ENGINES_BODY_MAX_BYTES = 128 * 1024;

/** What a body asks for: the packages to have in use, one more package, or the version to go back to. */
type EnginesRequest = { readonly from: number } & (
  { readonly inUse: readonly string[] } | { readonly add: string } | { readonly restore: number }
);

const isVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const areNames = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= MOST_NAMES &&
  value.every((name) => typeof name === "string") &&
  new Set(value).size === value.length;

/** The request in `read`, or null where it is not one. */
function readRequest(read: BoundedJson): EnginesRequest | null {
  if (!read.ok || !isJsonObject(read.body) || Object.keys(read.body).length !== 2) return null;
  const { from, inUse, add, restore } = read.body;
  if (!isVersion(from)) return null;
  if (areNames(inUse)) return { from, inUse };
  if (typeof add === "string") return { from, add };
  return isVersion(restore) ? { from, restore } : null;
}

/** A change that is not carried out: its answer and the reason in the audit log. */
class Refusal {
  constructor(
    readonly audit: AuditReason,
    readonly answer: ScreenAnswer,
  ) {}
}

function refuse(audit: AuditReason, status: number, reason: string, error: string, extra = {}): Refusal {
  return new Refusal(audit, { status, body: { error, reason, ...extra } });
}

const invalid = (status: number, reason: string, error: string) =>
  refuse("engine_choice_invalid", status, reason, error);
const readOnly = (error: string) => refuse("engine_choice_read_only", 409, "choice-read-only", error);

/** The refusal of a change made from a version that is not the newest any more. */
function moved(newest: ReadVersion | undefined): Refusal {
  const row = newest?.content ? newest.row : null;
  const version: NewestVersion = {
    version: newest?.version ?? 0,
    author: row?.author ?? null,
    createdAt: row?.createdAt ?? null,
  };
  const error = `Version ${version.version} was saved after this page was read.`;
  return refuse("engine_choice_conflict", 409, "choice-moved", error, { newest: version });
}

/** The refusal of a change `access` keeps away. */
function refusedAccess(access: ReadOnlyAccess, reading: EnginesReading): Refusal {
  const { choice, rows, versions } = reading;
  const running = { source: choice.source, version: "version" in choice ? choice.version : null };
  return readOnly(readOnlySentence(access, { rows, running, newest: versions[0]?.version ?? 0 }));
}

/** What a save of `inUse` writes over the newest version, or why it writes nothing. */
function savedContent(inUse: readonly string[], { rows, versions }: EnginesReading): ChoiceContent | Refusal {
  const newest = versions[0]?.content ?? null;
  const known = new Set([...rows, ...(newest?.choice ?? [])].map((entry) => entry.package));
  const unknown = inUse.find((name) => !known.has(name));
  if (unknown !== undefined) {
    const error = `No provider package of this server or of the saved choice has the name ${unknown}.`;
    return invalid(400, "choice-unknown", error);
  }
  return savedChoice(new Set(inUse), rows, newest);
}

const unchanged = (version: number) =>
  invalid(400, "choice-unchanged", `Version ${version} already has these engines in use.`);

/** What adding the package `name` writes over the newest version, or why it writes nothing. */
function addedContent(name: string, { rows, versions, packages }: EnginesReading): ChoiceContent | Refusal {
  const row = rows.find((candidate) => candidate.package === name);
  if (row === undefined || row.state === "refused") {
    return invalid(400, "choice-unknown", `No provider package that can be added has the name ${name}.`);
  }
  const [newest] = versions;
  // Without a choice every engine is in use, and a choice of this one alone would take the others out of it.
  if (!newest?.content?.choice) return invalid(400, "choice-unchanged", "Every engine is in use already.");
  const content = addedChoice(name, newest.content);
  const count = (entries: ChoiceContent["choice"]) => enginesOf(entries, packages).types.length;
  // A package of the operator's is in use without an entry, and one that only says so is no version of its own.
  return count(content.choice) === count(newest.content.choice) ? unchanged(newest.version) : content;
}

/** The version `version` of the store, null where it holds none. */
async function versionOf(
  store: ProviderSetStore,
  version: number,
  versions: readonly ReadVersion[],
): Promise<ReadVersion | null> {
  const listed = versions.find((line) => line.version === version);
  if (listed !== undefined) return listed;
  return ofStore(async () => {
    try {
      const row = await store.readProviderSetVersion(version);
      return row && readVersion({ version, row });
    } catch (error) {
      if (error instanceof ProviderSetRowError) return { version, content: null };
      throw error;
    }
  });
}

/**
 * What going back to `version` writes over the newest version, or why it writes nothing. Where the newest cannot be read
 * it is written over the newest one that can, so that the packages that one installs are not lost.
 */
async function restoredContent(
  version: number,
  store: ProviderSetStore,
  { packages, versions, areAll }: EnginesReading,
): Promise<ChoiceContent | Refusal> {
  const read = await readFurther(store, { versions, areAll }, (so) => newestContent(so.versions) !== null);
  const newest = newestContent(read.versions);
  if (version === 0) return wayBack(0, null, newest, packages);
  const line = await versionOf(store, version, versions);
  if (line === null) return invalid(404, "choice-version", `There is no version ${version}.`);
  if (line.content === null) return readOnly(`Version ${version} cannot be read, so Studio cannot go back to it.`);
  return wayBack(version, line.content, newest, packages);
}

/** Whether a package `content` has in use is on this server and was not refused. */
function hasUsableEngine({ choice }: ChoiceContent, { rows }: EnginesReading): boolean {
  const inUse = new Set(choice.filter((entry) => entry.inUse).map((entry) => entry.package));
  return rows.some((row) => inUse.has(row.package) && row.state !== "refused");
}

/** What a change came to: the version it wrote and the facts of its audit event, or why it wrote none. */
type Outcome = Refusal | { readonly target: string; readonly details: string };

/** Carries out `request`. */
async function change(request: EnginesRequest, user: string, deps: EnginesDependencies): Promise<Outcome> {
  const store = await ofStore(deps.store);
  const reading = await readEngines(store, deps);
  const [newest] = reading.versions;
  const access = accessOf(reading.choice, newest);
  const isRestore = "restore" in request;
  if (!access.writable && access.reason !== "choice-unreadable") return refusedAccess(access, reading);
  if (store === null) return refusedAccess({ writable: false, reason: "browser-storage" }, reading);
  if (request.from !== (newest?.version ?? 0)) return moved(newest);
  if (!access.writable && !isRestore) return refusedAccess(access, reading);

  const content = isRestore
    ? await restoredContent(request.restore, store, reading)
    : "add" in request
      ? addedContent(request.add, reading)
      : savedContent(request.inUse, reading);
  if (content instanceof Refusal) return content;
  if (!hasUsableEngine(content, reading)) {
    const error = isRestore
      ? `No engine of version ${request.restore} can be used on this server.`
      : "Tick at least one engine that can be used.";
    return invalid(400, "choice-empty", error);
  }
  const written = choiceDocument(content);
  if (newest?.content && newest.row.digest === written.digest) return unchanged(newest.version);
  // Read back as the next start reads it, so nothing is stored that it would refuse.
  const refused = readStoredSet(written);
  if (Array.isArray(refused)) {
    throw new Error(`The choice of engines Studio wrote is refused: ${refused.map(({ rule }) => rule).join(", ")}`);
  }

  const before = enginesOf(newest?.content?.choice ?? null, reading.packages).types;
  const after = enginesOf(content.choice, reading.packages).types;
  const target = `${after.length} of ${engineTotal(reading.rows)} engines`;
  const save = {
    ...written,
    baseVersion: request.from,
    author: user,
    action: "choose" as const,
    subject: isRestore ? backSubject(request.restore) : target,
    now: deps.now().toISOString(),
  };
  const row = await saveOver(store, save);
  if (row instanceof Refusal) return row;
  const added = after.filter((id) => !before.includes(id)).length;
  const removed = before.filter((id) => !after.includes(id)).length;
  return { target, details: `version ${row.version} digest ${row.digest} added ${added} removed ${removed}` };
}

/** The save itself failed, and nobody knows whether the store wrote it. */
class SaveUnconfirmed extends Error {}

/** Writes `save`, or says which version was there first. */
async function saveOver(store: ProviderSetStore, save: Parameters<ProviderSetStore["saveProviderSet"]>[0]) {
  try {
    return await store.saveProviderSet(save);
  } catch (error) {
    if (!(error instanceof ProviderSetConflict)) throw new SaveUnconfirmed("not confirmed", { cause: error });
    const [newest] = await ofStore(() => store.readProviderSetHistory(1));
    return moved(newest && readVersion(newest));
  }
}

function audit(user: string, target: string, facts: { details: string } | { reason: AuditReason }): void {
  emitAuditEvent({
    type: "provider_set",
    action: "choose",
    target,
    user,
    result: "reason" in facts ? "failure" : "success",
    ...facts,
  });
}

/** POST /api/admin/engines: `read` is its body and `user` the administrator. A save is answered as GET answers. */
export async function changeEngines(read: BoundedJson, user: string, deps: EnginesDependencies): Promise<ScreenAnswer> {
  const request = readRequest(read);
  if (request === null) {
    audit(user, ROUTE, { reason: "engine_choice_invalid" });
    const status = read.ok ? 400 : read.status;
    const error = "The body must be { from, inUse }, { from, add } or { from, restore }, as API_DOCS states.";
    return { status, body: { error, reason: "invalid-body" } };
  }
  try {
    const outcome = await change(request, user, deps);
    if (outcome instanceof Refusal) {
      audit(user, ROUTE, { reason: outcome.audit });
      return outcome.answer;
    }
    audit(user, outcome.target, { details: outcome.details });
  } catch (error) {
    if (error instanceof SaveUnconfirmed) {
      audit(user, ROUTE, { reason: "engine_choice_unavailable" });
      const sentence = "The server store did not confirm the save. Load the page again to see whether it was saved.";
      return storeUnavailable(ROUTE, error.cause, sentence);
    }
    if (!(error instanceof EnginesStoreError)) throw error;
    audit(user, ROUTE, { reason: "engine_choice_unavailable" });
    const sentence = "The server store did not answer, so nothing was saved.";
    return storeUnavailable(ROUTE, error.cause, sentence, { nothingSaved: true });
  }
  try {
    return { status: 200, body: await enginesBody(deps) };
  } catch (error) {
    if (!(error instanceof EnginesStoreError)) throw error;
    const sentence = "The choice is saved, and the server store did not answer after that. Load the page again.";
    return storeUnavailable(ROUTE, error.cause, sentence);
  }
}
