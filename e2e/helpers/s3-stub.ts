/**
 * A stub S3 server for e2e/s3-provider.spec.ts: plain HTTP on a loopback port the system picks, holding the buckets
 * and objects the spec hands it, as text by key. It answers ListBuckets and ListObjectsV2 by prefix, delimiter,
 * max-keys and continuation token, in the documents the S3 provider package reads, and checks no signature. Any other
 * request answers S3's error document and is kept in `unanswered`, so a failing spec can say which read the stub lacks;
 * every request is kept in `requests`.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** Each bucket's objects, their contents by key. */
export type S3StubBuckets = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface S3Stub {
  readonly port: number;
  readonly requests: string[];
  readonly unanswered: string[];
  close(): Promise<void>;
}

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const WRITTEN = "2026-10-09T14:03:50.000Z";

function bucketList(buckets: S3StubBuckets): string {
  const rows = Object.keys(buckets).map(
    (name) => `<Bucket><Name>${name}</Name><CreationDate>${WRITTEN}</CreationDate></Bucket>`,
  );
  return `${XML}<ListAllMyBucketsResult><Buckets>${rows.join("")}</Buckets></ListAllMyBucketsResult>`;
}

/**
 * One ListObjectsV2 page, its names URL-encoded as `encoding-type=url` asks: the first `max-keys` keys and folders, in
 * key order, after the one the token names, which is the last name of the page before, URL-encoded. A client hands a
 * token back as it got it, so the query's own encoding is on top of that one.
 */
function objectList(objects: Readonly<Record<string, string>>, params: URLSearchParams): string {
  const prefix = params.get("prefix") ?? "";
  const delimiter = params.get("delimiter") ?? "";
  const after = decodeURIComponent(params.get("continuation-token") ?? "");
  /** Each name's element, in key order; a folder's is written once. */
  const entries = new Map<string, string>();
  for (const key of Object.keys(objects).toSorted()) {
    if (!key.startsWith(prefix)) continue;
    const end = delimiter === "" ? -1 : key.indexOf(delimiter, prefix.length);
    const name = end < 0 ? key : key.slice(0, end + delimiter.length);
    if (name <= after) continue;
    const written = encodeURIComponent(name);
    entries.set(
      name,
      end < 0
        ? `<Contents><Key>${written}</Key><LastModified>${WRITTEN}</LastModified><Size>${Buffer.byteLength(objects[key])}</Size></Contents>`
        : `<CommonPrefixes><Prefix>${written}</Prefix></CommonPrefixes>`,
    );
  }
  const page = [...entries].slice(0, Number(params.get("max-keys") ?? 1000));
  const next = page.length < entries.size ? page.at(-1)?.[0] : undefined;
  const more = next === undefined ? "" : `<NextContinuationToken>${encodeURIComponent(next)}</NextContinuationToken>`;
  return `${XML}<ListBucketResult><EncodingType>url</EncodingType><IsTruncated>${next !== undefined}</IsTruncated>${more}${page.map(([, element]) => element).join("")}</ListBucketResult>`;
}

export async function startS3Stub(buckets: S3StubBuckets): Promise<S3Stub> {
  const requests: string[] = [];
  const unanswered: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const line = `${request.method ?? "?"} ${request.url ?? "/"}`;
    requests.push(line);
    const answer = (status: number, body: string) =>
      response.writeHead(status, { "content-type": "application/xml" }).end(body);
    if (request.method === "GET" && url.pathname === "/") return answer(200, bucketList(buckets));
    const objects = buckets[url.pathname.slice(1)];
    if (request.method === "GET" && objects !== undefined && url.searchParams.get("list-type") === "2") {
      return answer(200, objectList(objects, url.searchParams));
    }
    unanswered.push(line);
    return answer(
      501,
      `${XML}<Error><Code>NotImplemented</Code><Message>The stub answers no ${line}</Message></Error>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    unanswered,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
