/**
 * A stub S3 server for e2e/s3-provider.spec.ts: plain HTTP on a loopback port the system picks, holding the buckets
 * and objects the spec hands it, as text by key. It answers ListBuckets and a whole ListObjectsV2 page of a bucket by
 * prefix and delimiter, in the documents the S3 provider package reads, checks no signature and pages nothing. Any
 * other request answers S3's error document and is kept in `unanswered`, so a failing spec can say which read the stub
 * lacks; every request is kept in `requests`.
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

/** One unpaged ListObjectsV2 answer, its names URL-encoded as `encoding-type=url` asks. */
function objectList(objects: Readonly<Record<string, string>>, prefix: string, delimiter: string): string {
  const contents: string[] = [];
  const folders = new Set<string>();
  for (const [key, body] of Object.entries(objects)) {
    if (!key.startsWith(prefix)) continue;
    const end = delimiter === "" ? -1 : key.indexOf(delimiter, prefix.length);
    if (end >= 0) {
      folders.add(key.slice(0, end + delimiter.length));
      continue;
    }
    contents.push(
      `<Contents><Key>${encodeURIComponent(key)}</Key><LastModified>${WRITTEN}</LastModified><Size>${Buffer.byteLength(body)}</Size></Contents>`,
    );
  }
  const prefixes = [...folders].map(
    (folder) => `<CommonPrefixes><Prefix>${encodeURIComponent(folder)}</Prefix></CommonPrefixes>`,
  );
  return `${XML}<ListBucketResult><EncodingType>url</EncodingType><IsTruncated>false</IsTruncated>${contents.join("")}${prefixes.join("")}</ListBucketResult>`;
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
      const { searchParams } = url;
      return answer(200, objectList(objects, searchParams.get("prefix") ?? "", searchParams.get("delimiter") ?? ""));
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
