/**
 * A stub S3 server for e2e/s3-provider.spec.ts: plain HTTP on a loopback port the system picks, holding the buckets
 * and objects the spec hands it. In the documents and headers the S3 provider package reads, it answers ListBuckets,
 * ListObjectsV2 by prefix, delimiter, max-keys and continuation token, ListObjectVersions as a bucket that keeps none,
 * HeadObject, GetObject whole or by range, PutObject, and an upload in parts from its begin to its finish or abort. It
 * holds a read to its If-Match, a write to its If-Match or If-None-Match, a body to the SHA-256 it was sent with, and an
 * upload in parts to the algorithm it was begun with and to its parts' checksums, and checks no signature. Any other
 * request answers S3's error document and is kept in `unanswered`, so a failing spec can say which one the stub lacks;
 * every request is kept in `requests`.
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";

/** An object's bytes and the Content-Type it was stored with; text alone was stored with none. */
export type S3StubContent = string | { readonly bytes: Uint8Array; readonly type?: string };

/** Each bucket's objects, their contents by key. */
export type S3StubBuckets = Readonly<Record<string, Readonly<Record<string, S3StubContent>>>>;

export interface S3Stub {
  readonly port: number;
  readonly requests: string[];
  readonly unanswered: string[];
  /** What is under a key now, or undefined where nothing is. */
  read(bucket: string, key: string): { readonly bytes: Buffer; readonly type: string } | undefined;
  /** Puts an object there as another client of the server would. */
  write(bucket: string, key: string, content: S3StubContent): void;
  /** How many uploads in parts were begun and neither finished nor aborted. */
  openUploads(): number;
  /** Leaves every request `matches` names without its answer, until the function this answers is called. */
  hold(matches: (request: IncomingMessage) => boolean): () => void;
  close(): Promise<void>;
}

interface Stored {
  readonly bytes: Buffer;
  readonly type: string;
  /** Without its quotes. */
  readonly etag: string;
}

interface Upload {
  readonly path: string;
  readonly type: string | undefined;
  /** The algorithm it was begun with, the only one a part's checksum may be of. */
  readonly algorithm: string | undefined;
  readonly parts: Map<number, Stored>;
}

interface Answer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string | number>>;
  readonly body?: string | Buffer;
}

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const WRITTEN = "2026-10-09T14:03:50.000Z";
/** What S3 says of an object stored with no type. */
const NO_TYPE = "binary/octet-stream";

const md5 = (bytes: Uint8Array) => createHash("md5").update(bytes);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64");

function stored(content: S3StubContent, etag?: string): Stored {
  const { bytes, type = NO_TYPE } = typeof content === "string" ? { bytes: Buffer.from(content) } : content;
  return { bytes: Buffer.from(bytes), type, etag: etag ?? md5(bytes).digest("hex") };
}

const xml = (status: number, document: string): Answer => ({
  status,
  headers: { "content-type": "application/xml" },
  body: `${XML}${document}`,
});

const refused = (status: number, code: string, message: string): Answer =>
  xml(status, `<Error><Code>${code}</Code><Message>${message}</Message></Error>`);

function bucketList(buckets: Iterable<string>): string {
  const rows = Array.from(
    buckets,
    (name) => `<Bucket><Name>${name}</Name><CreationDate>${WRITTEN}</CreationDate></Bucket>`,
  );
  return `<ListAllMyBucketsResult><Buckets>${rows.join("")}</Buckets></ListAllMyBucketsResult>`;
}

/**
 * One ListObjectsV2 page, its names URL-encoded as `encoding-type=url` asks: the first `max-keys` keys and folders, in
 * key order, after the one the token names, which is the last name of the page before, URL-encoded. A client hands a
 * token back as it got it, so the query's own encoding is on top of that one.
 */
function objectList(objects: ReadonlyMap<string, Stored>, params: URLSearchParams): string {
  const prefix = params.get("prefix") ?? "";
  const delimiter = params.get("delimiter") ?? "";
  const after = decodeURIComponent(params.get("continuation-token") ?? "");
  /** Each name's element, in key order; a folder's is written once. */
  const entries = new Map<string, string>();
  for (const [key, { bytes }] of [...objects].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    if (!key.startsWith(prefix)) continue;
    const end = delimiter === "" ? -1 : key.indexOf(delimiter, prefix.length);
    const name = end < 0 ? key : key.slice(0, end + delimiter.length);
    if (name <= after) continue;
    const written = encodeURIComponent(name);
    entries.set(
      name,
      end < 0
        ? `<Contents><Key>${written}</Key><LastModified>${WRITTEN}</LastModified><Size>${bytes.length}</Size></Contents>`
        : `<CommonPrefixes><Prefix>${written}</Prefix></CommonPrefixes>`,
    );
  }
  const page = [...entries].slice(0, Number(params.get("max-keys") ?? 1000));
  const next = page.length < entries.size ? page.at(-1)?.[0] : undefined;
  const more = next === undefined ? "" : `<NextContinuationToken>${encodeURIComponent(next)}</NextContinuationToken>`;
  return `<ListBucketResult><EncodingType>url</EncodingType><IsTruncated>${next !== undefined}</IsTruncated>${more}${page.map(([, element]) => element).join("")}</ListBucketResult>`;
}

/** The versions under a prefix, in a bucket that never kept any: each object is its own only one. */
function versionList(objects: ReadonlyMap<string, Stored>, params: URLSearchParams): string {
  const rows = [...objects]
    .filter(([key]) => key.startsWith(params.get("prefix") ?? ""))
    .map(
      ([key, { bytes, etag }]) =>
        `<Version><Key>${encodeURIComponent(key)}</Key><VersionId>null</VersionId><IsLatest>true</IsLatest><LastModified>${WRITTEN}</LastModified><ETag>&#34;${etag}&#34;</ETag><Size>${bytes.length}</Size></Version>`,
    );
  return `<ListVersionsResult><EncodingType>url</EncodingType><IsTruncated>false</IsTruncated>${rows.join("")}</ListVersionsResult>`;
}

/** Why a request that carries a condition of what is under its key is not carried out, or undefined where it holds. */
function conditionRefusal({ headers }: IncomingMessage, there: Stored | undefined): Answer | undefined {
  const wanted = headers["if-match"];
  if (wanted !== undefined && there === undefined) return refused(404, "NoSuchKey", "The key does not exist.");
  const holds =
    (wanted === undefined || wanted === `"${there?.etag}"`) &&
    (headers["if-none-match"] === undefined || there === undefined);
  return holds ? undefined : refused(412, "PreconditionFailed", "A condition of the request did not hold.");
}

/** An object's bytes, or the range of them the request asks for. A HEAD answers the headers alone. */
function objectAnswer({ headers, method }: IncomingMessage, { bytes, type, etag }: Stored): Answer {
  const facts = { "content-type": type, etag: `"${etag}"`, "last-modified": new Date(WRITTEN).toUTCString() };
  if (method === "HEAD") return { status: 200, headers: { ...facts, "content-length": bytes.length } };
  const range = /^bytes=(\d+)-(\d+)$/.exec(headers.range ?? "");
  if (range === null) return { status: 200, headers: facts, body: bytes };
  const [first, last] = [Number(range[1]), Math.min(Number(range[2]), bytes.length - 1)];
  if (first >= bytes.length) return refused(416, "InvalidRange", "The range begins past the object.");
  return {
    status: 206,
    headers: { ...facts, "content-range": `bytes ${first}-${last}/${bytes.length}` },
    body: bytes.subarray(first, last + 1),
  };
}

export async function startS3Stub(initial: S3StubBuckets): Promise<S3Stub> {
  const requests: string[] = [];
  const unanswered: string[] = [];
  const buckets = new Map(
    Object.entries(initial).map(([name, objects]) => [
      name,
      new Map(Object.entries(objects).map(([key, content]) => [key, stored(content)])),
    ]),
  );
  const uploads = new Map<string, Upload>();
  let begun = 0;
  const held = new Set<{
    matches: (request: IncomingMessage) => boolean;
    released: Promise<void>;
    release: () => void;
  }>();

  /** The object that the parts a finish names make, once they are the parts that were sent. */
  function finished({ type, parts }: Upload, document: string): Stored | undefined {
    const named = [
      ...document.matchAll(
        /<PartNumber>(\d+)<\/PartNumber><ETag>"(\w+)"<\/ETag><ChecksumSHA256>([^<]+)<\/ChecksumSHA256>/g,
      ),
    ];
    const sent = named.map(([, number, etag, sum]) => {
      const part = parts.get(Number(number));
      return part?.etag === etag && sha256(part.bytes) === sum ? part.bytes : undefined;
    });
    if (sent.length === 0 || sent.length !== parts.size || !sent.every((bytes) => bytes !== undefined))
      return undefined;
    const sums = sent.map((bytes) => md5(bytes).digest());
    return stored({ bytes: Buffer.concat(sent), type }, `${md5(Buffer.concat(sums)).digest("hex")}-${sums.length}`);
  }

  /** A write of `key` in `objects`, or an action of an upload in parts of it; undefined for any other request. */
  function written(
    request: IncomingMessage,
    { pathname, searchParams }: URL,
    body: Buffer,
    objects: Map<string, Stored>,
    key: string,
  ): Answer | undefined {
    const { method, headers } = request;
    const type = headers["content-type"];
    const sum = headers["x-amz-checksum-sha256"];
    if (sum !== undefined && sum !== sha256(body)) {
      return refused(400, "BadDigest", "The SHA-256 of the request is not the one of its body.");
    }
    if (method === "PUT" && searchParams.size === 0) {
      const object = stored({ bytes: body, type });
      const refusal = conditionRefusal(request, objects.get(key));
      if (refusal !== undefined) return refusal;
      objects.set(key, object);
      return { status: 200, headers: { etag: `"${object.etag}"` } };
    }
    if (method === "POST" && searchParams.has("uploads")) {
      const id = `upload-${++begun}`;
      const algorithm = headers["x-amz-checksum-algorithm"]?.toString();
      uploads.set(id, { path: pathname, type, algorithm, parts: new Map() });
      return xml(200, `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    const id = searchParams.get("uploadId");
    if (id === null) return undefined;
    const upload = uploads.get(id);
    if (upload?.path !== pathname) return refused(404, "NoSuchUpload", "The upload does not exist.");
    if (method === "PUT" && searchParams.has("partNumber")) {
      if (sum !== undefined && upload.algorithm !== "SHA256") {
        return refused(400, "InvalidRequest", "The part's checksum is not of the algorithm the upload was begun with.");
      }
      const part = stored({ bytes: body });
      upload.parts.set(Number(searchParams.get("partNumber")), part);
      return { status: 200, headers: { etag: `"${part.etag}"` } };
    }
    if (method === "DELETE") {
      uploads.delete(id);
      return { status: 204 };
    }
    if (method !== "POST") return undefined;
    const object = finished(upload, body.toString());
    if (object === undefined) return refused(400, "InvalidPart", "The finish names other parts than were sent.");
    const refusal = conditionRefusal(request, objects.get(key));
    if (refusal !== undefined) return refusal;
    uploads.delete(id);
    objects.set(key, object);
    return xml(
      200,
      `<CompleteMultipartUploadResult><ETag>&#34;${object.etag}&#34;</ETag></CompleteMultipartUploadResult>`,
    );
  }

  function answerOf(request: IncomingMessage, body: Buffer): Answer | undefined {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const reads = request.method === "GET" || request.method === "HEAD";
    if (request.method === "GET" && url.pathname === "/") return xml(200, bucketList(buckets.keys()));
    const [, bucket, ...rest] = url.pathname.split("/");
    const objects = buckets.get(bucket);
    const key = decodeURIComponent(rest.join("/"));
    if (objects === undefined) return undefined;
    if (key === "" && request.method === "GET") {
      if (url.searchParams.get("list-type") === "2") return xml(200, objectList(objects, url.searchParams));
      if (url.searchParams.has("versions")) return xml(200, versionList(objects, url.searchParams));
    }
    if (key === "") return undefined;
    if (!reads) return written(request, url, body, objects, key);
    if (url.searchParams.size > 0) return undefined;
    const object = objects.get(key);
    // S3 answers a HEAD with no document, also where it refuses it.
    if (object === undefined) {
      return request.method === "HEAD" ? { status: 404 } : refused(404, "NoSuchKey", "The key does not exist.");
    }
    return conditionRefusal(request, object) ?? objectAnswer(request, object);
  }

  const server = createServer(async (request, response) => {
    const line = `${request.method ?? "?"} ${request.url ?? "/"}`;
    requests.push(line);
    // A client that leaves before it has sent its whole body is answered nothing.
    const body = await buffer(request).catch(() => undefined);
    if (body === undefined) return;
    await Promise.all([...held].map(({ matches, released }) => (matches(request) ? released : undefined)));
    let answer = answerOf(request, body);
    if (answer === undefined) {
      unanswered.push(line);
      answer = refused(501, "NotImplemented", `The stub answers no ${line.replaceAll("&", "&amp;")}`);
    }
    response.writeHead(answer.status, answer.headers).end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    unanswered,
    read: (bucket, key) => buckets.get(bucket)?.get(key),
    write: (bucket, key, content) => {
      const objects = buckets.get(bucket);
      if (objects === undefined) throw new Error(`The stub holds no bucket ${bucket}`);
      objects.set(key, stored(content));
    },
    openUploads: () => uploads.size,
    hold: (matches) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const entry = { matches, released: promise, release: resolve };
      held.add(entry);
      return () => {
        held.delete(entry);
        resolve();
      };
    },
    close: () => {
      // A spec that failed before its own release leaves requests held, and the server closes only after them.
      for (const { release } of held) release();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
