# Vector fixtures

What Qdrant 1.19.1 answered over its REST API before any vector provider client existed, and what its seed says it inserted.
The package's unit tests read these files instead of a live server: its schema, source and results tests, and the checks of the vector entry of `@libredb/provider-sdk` over Qdrant's cells.
`tests/fixtures/qdrant/` and `tests/fixtures/surface/` are other directories: the provider's own captures, taken by `tests/live/qdrant-evidence.ts` and `tests/live/qdrant-surface-evidence.ts`.
`../routes/` and `../corpus/` hold the console's route tables and its grammar corpus, each section below names its writer, and no file is edited by hand.

Captured from the `qdrant` service of Studio's `database-compose.yml`, seeded as `tests/fixtures/docker/README.md` says, by `tests/live/vector-evidence.ts`, which runs by hand and never by `bun run test`.
It calls one surface per file, records a pass or the verbatim failure, and renders the generated blocks below from the files and its run report, so no value in them was typed by hand.
These captures were first taken by Studio's shared vector harness, which wrote them as `tests/fixtures/vector/qdrant/` beside Milvus's; the package's copies are byte for byte that run's.

## Provenance

<!-- generated:provenance -->
| Image | Digest | Server version | Captured | Runtime |
|---|---|---|---|---|
| `ghcr.io/qdrant/qdrant/qdrant:v1.19.1` | `sha256:808d42530f48a2b88abe960165ffe81e9ec71f505d72e6404145444e0e085822` | 1.19.1 | 2026-10-03T12:30:30.811Z to 2026-10-03T12:30:30.840Z | bun 1.4.2 |
<!-- /generated:provenance -->

## How they were captured

From the package directory, with the service up and seeded as `tests/fixtures/docker/README.md` says, and the seed's manifest printed into a file outside the repository by the command that README gives:

```sh
bun tests/live/vector-evidence.ts --manifest <the manifest file> --report <a report file outside the repository>
bun tests/live/vector-evidence.ts --readme --report <the same report file>
```

The harness first requires the server to be running and healthy, and stops with no retry when it is not.
It stops when the manifest records another build than the running server's, then sends every request one at a time.
Every answer must have the outcome its capture declares and hold the claim its capture states, every derived cell must equal its REST cell as float32 where the two have the same shape, and every derived index kind must agree with the HNSW settings the collection's description states; otherwise nothing is written.
A run replaces every JSON file of this directory.
`--readme` with a report that holds no cross-check, as `{}`, renders the blocks again from the files and keeps the cross-check lines below.

## The files

- `manifest.json`: the seed's manifest as the seed printed it: the server's pinned image, its digest, its version and the date the seed printed it, then each collection's declaration, its point count, and its first points (every point of `edge_values`) with every vector as the server stores it.
- `root.json` and `aliases.json`: the server's version and its aliases.
- `describe-*.json`: the description of every seeded collection.
- `scroll-docs.json` and `retrieve-*.json`: cells of every vector type as Qdrant returns them.
- `search-*.json`: one search per metric.
  `search-euclid-origin.json` answers 5.0 for (3,4) against the origin, because Qdrant `Euclid` is the plain Euclidean distance, never the squared one.
- `search-non-finite.json`: the self-search of the `edge_values` sparse point whose value 3.4e38 gives an inner product above the float32 maximum; Qdrant prints the score as `null`.
- `expected-fields.json`: the `VectorFieldInfo[]` expected from every seeded collection, derived from the manifest by `tests/live/vector-evidence-derive.ts`; the package's schema tests reproduce it from the provider's own reads.
- `expected-cells.json`: the expected cells in Studio's cell form, derived from the manifest and never from REST: dense vectors as numbers, a multivector as its rows, a sparse vector as `{indices, values}` in ascending index order, and a float16 element that overflowed as `null`.
  `excluded` names each vector field with no expected cell and why: a `Cosine` vector, which the server normalises when it is written, and `turbo4`, which stores a reconstruction.

## Encoding

Each capture is `{ "$captured": {...}, "outcome": "pass" | "fail", "payload": {...} }`.
`$captured` holds `engine`, `image`, `digest`, `version` (the server's own), `date`, `runtime`, `surface`, and `request` (`method`, `path`, `headers` and `body` as sent).
`payload` holds `status`, `bodyBytes` and `body`, the exact text the server sent, because a JSON parser rounds an integer above 2^53: read it with `quoteUnsafeIntegers` (`@libredb/provider-sdk/values`).
A negative zero is written as `-0.0`, which `JSON.parse` reads back as `-0`; `JSON.stringify` alone would write it as `0`.
The `qdrant` service takes no key, so no file holds a credential, and the harness refuses to write a file that holds a key or a certificate.

## The cross-check

<!-- generated:cross-check -->
| Cells equal to REST as float32 | Cells REST answers in another shape | Cells no capture holds |
|---|---|---|
| 50 | 0 | 0 |
<!-- /generated:cross-check -->

## Catalog

<!-- generated:catalog -->
| File | Outcome | Request | Surface |
|---|---|---|---|
| `aliases.json` | pass | `GET /aliases` | GET /aliases |
| `describe-docs.json` | pass | `GET /collections/docs` | GET /collections/docs |
| `describe-edge_values.json` | pass | `GET /collections/edge_values` | GET /collections/edge_values |
| `describe-empty_novec.json` | pass | `GET /collections/empty_novec` | GET /collections/empty_novec |
| `describe-payload_spread.json` | pass | `GET /collections/payload_spread` | GET /collections/payload_spread |
| `describe-plain.json` | pass | `GET /collections/plain` | GET /collections/plain |
| `describe-scratch.json` | pass | `GET /collections/scratch` | GET /collections/scratch |
| `describe-small_dtypes.json` | pass | `GET /collections/small_dtypes` | GET /collections/small_dtypes |
| `retrieve-edge_values.json` | pass | `POST /collections/edge_values/points` | POST /collections/edge_values/points, ids 1, 2, 3, with every vector |
| `retrieve-plain.json` | pass | `POST /collections/plain/points` | POST /collections/plain/points, ids 1, 2, 3, 4, 5, with every vector |
| `retrieve-small_dtypes.json` | pass | `POST /collections/small_dtypes/points` | POST /collections/small_dtypes/points, ids 0, 1, 2, 3, 4, with every vector |
| `root.json` | pass | `GET /` | GET /, the server's version |
| `scroll-docs.json` | pass | `POST /collections/docs/points/scroll` | points/scroll of docs seq 0 to 4 with every vector |
| `search-cosine.json` | pass | `POST /collections/docs/points/query` | points/query, Cosine, docs.text, the dense probe vector |
| `search-dot.json` | pass | `POST /collections/plain/points/query` | points/query, Dot, plain, the vector of id 1 |
| `search-euclid-origin.json` | pass | `POST /collections/edge_values/points/query` | points/query, Euclid, edge_values.f32, (3,4) of the metric-probe point against the origin |
| `search-euclid.json` | pass | `POST /collections/docs/points/query` | points/query, Euclid, docs.image, the vector of id 0 |
| `search-manhattan.json` | pass | `POST /collections/small_dtypes/points/query` | points/query, Manhattan, small_dtypes.manhattan, the vector of id 0 |
| `search-multivector.json` | pass | `POST /collections/docs/points/query` | points/query, Dot max_sim, docs.colbert, the multivector of id 0 |
| `search-non-finite.json` | pass | `POST /collections/edge_values/points/query` | points/query, sparse, edge_values.sp, the self-search of the 3.4e38 point |
| `search-sparse.json` | pass | `POST /collections/docs/points/query` | points/query, sparse, docs.keywords, the sparse vector of id 0 |
<!-- /generated:catalog -->

## `../routes/`

The console's route tables as test data, generated by `tests/live/vector-routes.ts` from one pinned source, which it refuses when its sha256 differs.

- `qdrant-v1.json`: the 17 operations of the console's v1 table, with the query keys v1 accepts: `consistency` and `timeout` on the eight point reads, and `with` and `completed_limit` on optimizations.
- `qdrant-full.json`: all 69 operations of Qdrant v1.19.1, with every query key.

Both come from `docs/redoc/master/openapi.json` of github.com/qdrant/qdrant at tag v1.19.1, whose sha256 is `eb3e5d71ba74e1d99124ca1a77d563bbfa47084f04a13ef9b197e339f5a4ce0a` and whose `info.version` reads `master`.
The package's `routes.test.ts` and `routes-drift.test.ts` hold `src/routes.ts` equal to the v1 file route for route.

```sh
bun tests/live/vector-routes.ts --openapi <openapi.json at v1.19.1>
```

## `../corpus/`

The console grammar's corpus, generated by `tests/live/vector-corpus.ts`.

- `qdrant-docs.json`: derived data, not the documentation itself: one block for each of the 257 `http.md` snippets under `qdrant-landing/content/documentation/headless/snippets/` of github.com/qdrant/landing_page at commit bb7f15b97237c97748fdbeea45499e2fcaba2377.
  Each block is its snippet's http block with `{collection_name}` and `<your-collection>` filled as `docs`, `{vector_name}` as `text`, `{point_id}` as `42` and `{snapshot_name}` as `snap.snapshot`, and with the prose of every comment replaced by `note`, its marker kept where it stood.
  `file` names the snippet by its path, flattened, and `sourceSha256` is the sha256 of the snippet the block came from.

```sh
git clone https://github.com/qdrant/landing_page.git <a directory outside the repository>
git -C <that directory> checkout bb7f15b97237c97748fdbeea45499e2fcaba2377
bun tests/live/vector-corpus.ts --snippets <that directory>/qdrant-landing/content/documentation/headless/snippets
```
