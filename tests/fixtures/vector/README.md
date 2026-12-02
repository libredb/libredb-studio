# Vector fixtures

The vector family's test data, read instead of a live server by each engine's own unit tests, which hold the vector types and functions of `src/lib/db/vector/`, the console grammar and the results grid's renderer and copy over that engine's captures, and by the tests of the shared live writers that derive them.
Each section below names its files, the source they come from and the command that writes them; no file is edited by hand.

## `milvus/` and `expected-scores.json`

What Milvus 3.0.2 answered over its REST API before any vector provider client existed, and what its seed says it inserted.
`tests/fixtures/milvus/` is another directory: the provider's own captures over gRPC, taken by its harness.
Captured from the `milvus` service of `database-compose.yml`, seeded as `docker/milvus/README.md` says, by `tests/live/vector-evidence.ts`, which runs by hand and never by `bun run test`.
A provider package keeps its own vector captures beside its other fixtures.
It calls one surface per file, records a pass or the verbatim failure, and renders the generated blocks below from the files and its run report, so no value in them was typed by hand.

### Provenance

<!-- generated:provenance -->
| Engine | Image | Digest | Server version | Captured | Runtime |
|---|---|---|---|---|---|
| milvus | `milvusdb/milvus:v3.0.2` | `sha256:5f13bf88e110a517911c3e6dd8172454e90042c21e606a868084615a4302c8a0` | 3.0.2 | 2026-10-03T14:40:45.520Z to 2026-10-03T14:40:45.560Z | bun 1.4.2 |
<!-- /generated:provenance -->

### How they were captured

```sh
docker compose -p libredb-studio -f database-compose.yml up -d --wait milvus
docker compose -p libredb-studio -f database-compose.yml up -d milvus-seed
docker wait libredb-milvus-seed
bun tests/live/vector-evidence.ts --report <a report file outside the repository>
bun tests/live/vector-evidence.ts --readme --report <the same report file>
```

The harness first requires the server to be running and healthy, and stops with no retry when it is not.
It reads the seed's manifest by running the seed's one-shot with `--manifest` and the server's pinned image, stops when the manifest records another build, then sends every request one at a time.
Every answer must have the outcome its capture declares and hold the claim its capture states, and every derived cell must equal its REST cell as float32 where the two have the same shape; otherwise nothing is written.
A run replaces `milvus/` and `expected-scores.json` whole.
`--readme` with a report that holds no cross-check of an engine keeps the cross-check lines the README holds for it.

### The files

- `manifest.json`: the seed's manifest as the seed printed it: the server's pinned image, its digest, its version and the date the seed printed it, then each collection's declaration, its row or point count, and its first rows (every row of `edge_values`) with every vector as the server stores it.
- `describe-*.json`: the describe answer of every seeded collection.
- `query-*.json`: cells of every vector type as Milvus returns them.
  Milvus REST returns `Float16Vector`, `BFloat16Vector`, `BinaryVector` and `Int8Vector` cells as base64, which is why no expected cell is derived from REST.
- `milvus/query-emb_list.json` and `milvus/search-max-sim.json`: the embedding list of `emb_list`, a struct array whose vector subfield `chunks[emb]` is indexed with `MAX_SIM_COSINE`; REST answers the struct array as its elements, and the search ranks id 3 first for id 3's own list.
- `search-*.json`: one search per metric.
  `milvus/search-l2-origin.json` answers 25.0 for (3,4) against the origin, because Milvus `L2` is the squared distance.
- `search-non-finite.json`: the self-search of the `edge_values` sparse row whose value 3.4e38 gives an inner product above the float32 maximum.
  Milvus REST answers HTTP 200 with a 0-byte body, because REST cannot encode the score, and the capture records that answer as it is, with the outcome `empty-body`.
- `expected-fields.json`: the `VectorFieldInfo[]` expected from every seeded collection, derived from the manifest by `tests/live/vector-evidence-derive.ts`; the Milvus provider's schema tests reproduce it from its own captures.
- `expected-cells.json`: the expected cells in Studio's cell form, derived from the manifest and never from REST base64: dense vectors as numbers, binary vectors as byte arrays, a sparse vector as an index map in ascending index order, and a float16 element that overflowed as `null`.
  `excluded` names each vector field with no expected cell and why: a BM25 function's output, which the seed never writes.
- `expected-scores.json`: the score of the non-finite self-search.
  The Milvus score `Infinity` is derived from the manifest, because REST cannot carry it: the row's value squared, summed in float32, passes the float32 maximum.

### Encoding

Each capture is `{ "$captured": {...}, "outcome": "pass" | "fail" | "empty-body", "payload": {...} }`.
`$captured` holds `engine`, `image`, `digest`, `version` (the server's own), `date`, `runtime`, `surface`, and `request` (`method`, `path`, `headers` and `body` as sent).
`payload` holds `status`, `bodyBytes` and `body`, the exact text the server sent, because a JSON parser rounds an integer above 2^53: read it with `quoteUnsafeIntegers` (`@libredb/provider-sdk/values`).
A negative zero is written as `-0.0`, which `JSON.parse` reads back as `-0`: the Milvus seed stores one in `edge_values`, and `JSON.stringify` alone would write it as `0`.
No password, key or token is in any file: the Milvus `authorization` header is written as `<token>`, and the harness refuses to write a file that holds any form of the credential it sent.

### The cross-check

<!-- generated:cross-check -->
| Engine | Cells equal to REST as float32 | Cells REST answers in another shape | Cells no capture holds |
|---|---|---|---|
| milvus | 26 | 40 | 31 |

- milvus: default/docs_varchar pk vc-0000 f16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0001 f16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0002 f16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0003 f16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0004 f16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0000 bf16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0001 bf16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0002 bf16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0003 bf16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0004 bf16: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0000 bin: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0001 bin: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0002 bin: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0003 bin: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0004 bin: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0000 i8: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0001 i8: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0002 i8: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0003 i8: cell: REST holds string.
- milvus: default/docs_varchar pk vc-0004 i8: cell: REST holds string.
- milvus: default/edge_values id 1 f16: cell: REST holds string.
- milvus: default/edge_values id 2 f16: cell: REST holds string.
- milvus: default/edge_values id 3 f16: cell: REST holds string.
- milvus: default/edge_values id 4 f16: cell: REST holds string.
- milvus: default/edge_values id 5 f16: cell: REST holds string.
- milvus: default/edge_values id 1 bf16: cell: REST holds string.
- milvus: default/edge_values id 2 bf16: cell: REST holds string.
- milvus: default/edge_values id 3 bf16: cell: REST holds string.
- milvus: default/edge_values id 4 bf16: cell: REST holds string.
- milvus: default/edge_values id 5 bf16: cell: REST holds string.
- milvus: default/edge_values id 1 bin: cell: REST holds string.
- milvus: default/edge_values id 2 bin: cell: REST holds string.
- milvus: default/edge_values id 3 bin: cell: REST holds string.
- milvus: default/edge_values id 4 bin: cell: REST holds string.
- milvus: default/edge_values id 5 bin: cell: REST holds string.
- milvus: default/edge_values id 1 i8: cell: REST holds string.
- milvus: default/edge_values id 2 i8: cell: REST holds string.
- milvus: default/edge_values id 3 i8: cell: REST holds string.
- milvus: default/edge_values id 4 i8: cell: REST holds string.
- milvus: default/edge_values id 5 i8: cell: REST holds string.
<!-- /generated:cross-check -->

### Catalog

<!-- generated:catalog -->
| File | Outcome | Request | Surface |
|---|---|---|---|
| `milvus/describe-default-docs_int64.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.docs_int64 |
| `milvus/describe-default-docs_varchar.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.docs_varchar |
| `milvus/describe-default-edge_values.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.edge_values |
| `milvus/describe-default-emb_list.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.emb_list |
| `milvus/describe-default-fts.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.fts |
| `milvus/describe-default-large_topk.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.large_topk |
| `milvus/describe-default-pk_partitioned.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.pk_partitioned |
| `milvus/describe-default-scratch.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.scratch |
| `milvus/describe-default-shadowed.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.shadowed |
| `milvus/describe-default-unloaded_big.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.unloaded_big |
| `milvus/describe-default-wide_768.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of default.wide_768 |
| `milvus/describe-probe_db-notes.json` | pass | `POST /v2/vectordb/collections/describe` | collections/describe of probe_db.notes |
| `milvus/query-docs_int64.json` | pass | `POST /v2/vectordb/entities/query` | entities/query of docs_int64 seq 0 to 4 with vec |
| `milvus/query-docs_varchar.json` | pass | `POST /v2/vectordb/entities/query` | entities/query of docs_varchar vc-0000 to vc-0004 with every vector field |
| `milvus/query-edge_values.json` | pass | `POST /v2/vectordb/entities/query` | entities/query of every edge_values row with every vector field |
| `milvus/query-emb_list.json` | pass | `POST /v2/vectordb/entities/query` | entities/query of every emb_list row with vec and its embedding list |
| `milvus/search-bm25.json` | pass | `POST /v2/vectordb/entities/search` | entities/search, BM25, fts.text_sparse, the text vector index |
| `milvus/search-cosine.json` | pass | `POST /v2/vectordb/entities/search` | entities/search, COSINE, docs_int64.vec, the vector of seq 0 |
| `milvus/search-hamming-binary.json` | pass | `POST /v2/vectordb/entities/search` | entities/search, HAMMING, docs_varchar.bin, the bytes of vc-0000 |
| `milvus/search-ip-bfloat16.json` | pass | `POST /v2/vectordb/entities/search` | entities/search, IP, docs_varchar.bf16, the vector of vc-0000 |
| `milvus/search-ip-sparse.json` | pass | `POST /v2/vectordb/entities/search` | entities/search, IP, docs_varchar.sparse, the vector of vc-0000 |
| `milvus/search-l2-float16.json` | pass | `POST /v2/vectordb/entities/search` | entities/search, L2, docs_varchar.f16, the vector of vc-0000 |
| `milvus/search-l2-int8.json` | pass | `POST /v2/vectordb/entities/search` | entities/search, L2, docs_varchar.i8, the vector of vc-0000 |
| `milvus/search-l2-origin.json` | pass | `POST /v2/vectordb/entities/search` | entities/search, L2, edge_values.f32, (3,4) of the metric-probe row against the origin |
| `milvus/search-max-sim.json` | pass | `POST /v2/vectordb/entities/search` | entities/search, MAX_SIM_COSINE, emb_list.chunks[emb], the embedding list of id 3 |
| `milvus/search-non-finite.json` | empty-body | `POST /v2/vectordb/entities/search` | entities/search, IP, edge_values.sp, the self-search of the 3.4e38 row |
<!-- /generated:catalog -->

## `routes/`

The Milvus console's route table as test data, generated by `tests/live/vector-routes.ts` from a pinned source, which it refuses when its sha256 differs, and never edited by hand.

- `milvus-v1.json`: the 15 routes of the Milvus console's v1 table, every one a `POST` under `/v2/vectordb/`, each with every body key Milvus's REST reference names, its type and whether it is required.
  The source is `rest-summary-v3.0.x.tsv`, a one-row-per-endpoint summary of that reference at milvus-io/web-content v3.0.x, commit 78d9def7, kept with the design research; its sha256 is `e85963fdb0aaf506f89ba0cc3825fbd480d61c671fa08b7ef7f6245acdabb723`.

```sh
bun tests/live/vector-routes.ts --tsv <rest-summary-v3.0.x.tsv>
```

The Milvus provider holds its `routes.ts` equal to the v1 file route for route.

## `corpus/`

The console grammar's corpus, generated by `tests/live/vector-corpus.ts` and never edited by hand.

- `milvus-requests.json`: the nine Milvus console requests of the design's examples, written for this repository.

```sh
bun tests/live/vector-corpus.ts
```
