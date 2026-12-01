/**
 * The RabbitMQ object surface: three static kinds under one container level, the virtual host.
 *
 * A stream is a relation whose columns are the fixed shape of a read result; a queue and an exchange are
 * configuration, shown as labelled JSON parts and never read. Every kind's count comes from its own listing page,
 * so a kind whose count is unavailable has no listing either (`countIsListing`).
 */
import type {
  ColumnSchema,
  Container,
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
} from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import {
  exchangesSampledFrom,
  queryError,
  queuesSampledFrom,
  STREAMS_HIDDEN_SENTENCE,
  streamsSampledFrom,
  unknownKind,
  VhostAccessError,
  vhostUnavailableSentence,
} from "./errors";
import { RABBITMQ_LISTING_PAGE_SIZE } from "./limits";
import type { GetOptions, ManagementClient, PageAnswer, QueuePageRow, StreamPageRow } from "./management/client";
import { RABBITMQ_STREAM_COLUMNS } from "./results";

/** One kind of the object model, as the path checks read it. */
export interface ObjectKindSpec {
  readonly id: string;
  readonly attachedTo?: string | null;
}

/** The object model the path checks read: its container levels, its path shapes and its kinds. */
export interface ObjectModel {
  readonly containerLevels: readonly { readonly id: string; readonly label: string }[];
  readonly containerPathShapes?: string | null;
  readonly objectKinds: readonly ObjectKindSpec[];
}

/** The object model the manifest states: one container level, the virtual host, and the three kinds. */
export const RABBITMQ_OBJECT_MODEL: ObjectModel = manifest.engines[0].objects;

// ============================================================================
// The readers (one GET per folder, from the listing pages of the management API)
// ============================================================================

/** One page of the Streams listing, read for a folder: the streams in the broker's ascending byte order. */
export interface StreamListing {
  readonly streams: readonly StreamPageRow[];
  readonly count: KindCount;
  readonly filteredCount: number;
}

/**
 * The Streams page the last stream listing of a virtual host read, held for the column read that follows it: the
 * object surface reads a folder's listing and then its columns, and a stream's columns are a constant table, so the
 * second read needs only the names. Held for one virtual host, and taken once.
 */
export interface StreamListingMemo {
  put(vhost: string, listing: StreamListing): void;
  take(vhost: string): StreamListing | undefined;
}

export function createStreamListingMemo(): StreamListingMemo {
  let held: { readonly vhost: string; readonly listing: StreamListing } | undefined;
  return {
    put(vhost, listing) {
      held = { vhost, listing };
    },
    take(vhost) {
      const found = held?.vhost === vhost ? held.listing : undefined;
      held = undefined;
      return found;
    },
  };
}

const QUEUE_TYPES: ReadonlySet<string> = new Set(["classic", "quorum"]);
const STREAM = "stream";
const DEFAULT_EXCHANGE_LABEL = "(AMQP default)";

// ============================================================================
// The path checks: a package copy of Studio's shared ones, worded as they worded them for the legacy provider
// ============================================================================

/**
 * The container paths the model accepts: the declared levels for `exact`, every leading slice of them for
 * `prefixes`. Every value but `prefixes` reads as `exact`, absent included, so a model that names no policy fails
 * closed.
 */
function acceptedContainerShapes(model: ObjectModel): readonly (readonly { readonly label: string }[])[] {
  const levels = model.containerLevels;
  if (model.containerPathShapes !== "prefixes") return [levels];
  return levels.map((_, index) => levels.slice(0, index + 1));
}

/**
 * Refuses a container path that is not one of the shapes the model describes, the shapes spelled by their levels'
 * labels in lower case. It raises rather than reading a segment and carrying on: `undefined` bound where a segment
 * belongs answers an empty folder that looks exactly like a container holding nothing.
 */
function assertContainerPathShape(model: ObjectModel, container: readonly string[]): void {
  const shapes = acceptedContainerShapes(model);
  if (shapes.some((shape) => shape.length === container.length)) return;
  const rendered =
    shapes.length === 0
      ? "nothing: this declaration carries no container level"
      : shapes.every((shape) => shape.length === 0)
        ? "empty"
        : shapes.map((shape) => `[${shape.map((level) => level.label.toLowerCase()).join(", ")}]`).join(" or ");
  throw queryError(`A RabbitMQ container path is ${rendered}, received ${JSON.stringify(container)}`);
}

/** Refuses an object path no shape of this kind admits: the levels then the name, the attached kind's segment required. */
function assertObjectPathShape(model: ObjectModel, spec: ObjectKindSpec, kind: string, path: readonly string[]): void {
  const levels = model.containerLevels.map((level) => level.label.toLowerCase());
  const attachedTo = spec.attachedTo;
  const shape = attachedTo === undefined || attachedTo === null ? [...levels, "name"] : [...levels, attachedTo, "name"];
  if (shape.length === path.length) return;
  throw queryError(`A RabbitMQ "${kind}" path is [${shape.join(", ")}], received ${JSON.stringify(path)}`);
}

/** The sentence a bulk describe cut by its caller's limit says, as every provider says it. */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

function vhostOf(capabilities: ObjectModel, container: readonly string[]): string {
  assertContainerPathShape(capabilities, container);
  return container[0] as string;
}

function requireKind(capabilities: ObjectModel, kind: string): ObjectKindSpec {
  const spec = capabilities.objectKinds.find((each) => each.id === kind);
  if (spec === undefined) throw unknownKind(kind);
  return spec;
}

/** UTF-8 byte order, the broker's own. */
const sortsAfterStream = (type: string): boolean => Buffer.compare(Buffer.from(type), Buffer.from(STREAM)) > 0;

const statusOf = (state: string | null) => (state === null || state === "running" ? {} : { status: state });

/**
 * The Streams page read as its folder: rows whose type sorts after "stream" are skipped, the stream rows that follow
 * are kept and reversed into ascending order. Complete when a non-stream row follows them or the virtual host holds
 * no more than one page; a floor when streams reach the page's end; hidden when other types fill the page.
 */
export function readStreamPage(page: PageAnswer<StreamPageRow>): StreamListing {
  let index = 0;
  while (index < page.items.length && sortsAfterStream(page.items[index].type)) index += 1;
  const start = index;
  while (index < page.items.length && page.items[index].type === STREAM) index += 1;
  const streams = page.items.slice(start, index).reverse();
  const followed = index < page.items.length;
  const filteredCount = page.filteredCount;
  if (followed || filteredCount <= RABBITMQ_LISTING_PAGE_SIZE)
    return { streams, count: { count: streams.length }, filteredCount };
  if (streams.length === 0) return { streams, count: { unavailable: STREAMS_HIDDEN_SENTENCE }, filteredCount };
  // The page can hold fewer than 500 streams when other types sort into it; the sentence names what it held.
  const sampledFrom = streamsSampledFrom(filteredCount, streams.length);
  return { streams, count: { count: streams.length, sampledFrom }, filteredCount };
}

function queueRows(page: PageAnswer<QueuePageRow>): readonly QueuePageRow[] {
  return page.items.filter((row) => QUEUE_TYPES.has(row.type));
}

async function readStreams(client: ManagementClient, vhost: string, options?: GetOptions): Promise<StreamListing> {
  return readStreamPage(await client.get("streams-page", { vhost }, options));
}

/** Every virtual host this account may list; "/" is marked as the walk's default, not as a session the broker holds. */
export async function listVhosts(client: ManagementClient, options?: GetOptions): Promise<Container[]> {
  return (await client.get("vhosts", {}, options)).map((row) => ({
    path: [row.name],
    name: row.name,
    level: 0,
    ...(row.name === "/" ? { isSessionDefault: true } : {}),
  }));
}

/**
 * The three folders' counts: the Queues page, the Streams page and the exchange page, each its own GET and its own
 * permit. A folder the account may not list counts as unavailable with the permissions sentence, never 0.
 */
export async function countKinds(
  client: ManagementClient,
  capabilities: ObjectModel,
  container: readonly string[],
): Promise<Record<string, KindCount>> {
  const vhost = vhostOf(capabilities, container);
  const [queues, streams, exchanges] = await Promise.allSettled([
    client.get("queues-page", { vhost }),
    readStreams(client, vhost),
    client.get("exchanges-page", { vhost }),
  ]);
  const refused = (reason: unknown): KindCount => {
    if (reason instanceof VhostAccessError) return { unavailable: vhostUnavailableSentence(reason.vhost) };
    throw reason;
  };
  const streamCount = streams.status === "fulfilled" ? streams.value.count : refused(streams.reason);
  let queueCount: KindCount;
  if (queues.status === "fulfilled") {
    const kept = queueRows(queues.value).length;
    const filtered = queues.value.filteredCount;
    // Streams complete gives an approximate queue total; it comes from two reads that are not atomic.
    const approximate = "count" in streamCount && !("sampledFrom" in streamCount) ? filtered - streamCount.count : null;
    queueCount =
      filtered <= RABBITMQ_LISTING_PAGE_SIZE
        ? { count: kept }
        : { count: kept, sampledFrom: queuesSampledFrom(filtered, approximate) };
  } else {
    queueCount = refused(queues.reason);
  }
  let exchangeCount: KindCount;
  if (exchanges.status === "fulfilled") {
    const { filteredCount, items } = exchanges.value;
    exchangeCount =
      filteredCount <= RABBITMQ_LISTING_PAGE_SIZE
        ? { count: items.length }
        : { count: items.length, sampledFrom: exchangesSampledFrom(filteredCount) };
  } else {
    exchangeCount = refused(exchanges.reason);
  }
  return { stream: streamCount, queue: queueCount, exchange: exchangeCount };
}

/** One folder's rows, from its kind's one page, in the broker's order; the Streams folder also fills the memo. */
export async function listKind(
  client: ManagementClient,
  capabilities: ObjectModel,
  memo: StreamListingMemo,
  container: readonly string[],
  kind: string,
): Promise<DatabaseObject[]> {
  const vhost = vhostOf(capabilities, container);
  requireKind(capabilities, kind);
  if (kind === STREAM) {
    const listing = await readStreams(client, vhost);
    memo.put(vhost, listing);
    return listing.streams.map((row) => ({ path: [vhost, row.name], name: row.name, kind, ...statusOf(row.state) }));
  }
  if (kind === "queue") {
    return queueRows(await client.get("queues-page", { vhost })).map((row) => ({
      path: [vhost, row.name],
      name: row.name,
      kind,
      ...statusOf(row.state),
    }));
  }
  return (await client.get("exchanges-page", { vhost })).items.map((row) => ({
    path: [vhost, row.name],
    name: row.name === "" ? DEFAULT_EXCHANGE_LABEL : row.name,
    kind,
  }));
}

/** A declared kind and an object path of its shape, [virtual host, name], or this provider's refusal. */
export function requireObjectPath(capabilities: ObjectModel, path: readonly string[], kind: string): void {
  const spec = requireKind(capabilities, kind);
  assertObjectPathShape(capabilities, spec, kind, path);
}

/**
 * A stream's columns are the read result's, a constant table, or on an agent-mode session the agent read's (`columns`);
 * a queue and an exchange have none. No GET.
 */
export function describeKind(
  capabilities: ObjectModel,
  path: readonly string[],
  kind: string,
  columns: readonly ColumnSchema[] = RABBITMQ_STREAM_COLUMNS,
): ObjectDetail {
  requireObjectPath(capabilities, path, kind);
  return { path, columns: kind === STREAM ? columns : [], indexes: [], foreignKeys: [] };
}

/**
 * The columns of a folder's streams, from the listing just read when the memo holds it, else from one Streams page;
 * no GET for a queue or an exchange, which have no columns. The caller's bound and a full folder are both said.
 */
export async function describeKindBatch(
  client: ManagementClient,
  capabilities: ObjectModel,
  memo: StreamListingMemo,
  container: readonly string[],
  kind: string,
  limit?: number,
  columns: readonly ColumnSchema[] = RABBITMQ_STREAM_COLUMNS,
): Promise<ObjectDetailBatch> {
  const vhost = vhostOf(capabilities, container);
  requireKind(capabilities, kind);
  if (kind !== STREAM) return { details: [] };
  const listing = memo.take(vhost) ?? (await readStreams(client, vhost));
  const cut = limit !== undefined && listing.streams.length > limit;
  const chosen = cut ? listing.streams.slice(0, limit) : listing.streams;
  const details = chosen.map((row) => ({
    path: [vhost, row.name],
    columns,
    indexes: [],
    foreignKeys: [],
  }));
  const sampled = "sampledFrom" in listing.count ? listing.count.sampledFrom : undefined;
  if (!cut && sampled === undefined) return { details };
  const reasons = [
    ...(cut ? [callerBoundTruncationReason(chosen.length)] : []),
    ...(sampled === undefined ? [] : [sampled]),
  ];
  return { details, truncated: { limit: chosen.length, reason: reasons.join(", and ") } };
}
