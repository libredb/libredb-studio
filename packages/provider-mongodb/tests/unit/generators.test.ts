/**
 * What a tree click and Generate Query write for a MongoDB collection or view, through the dialect's request functions
 * the manifest names (`editor.dialect.requestFunctions`), handed what Studio hands them (`dialectRequestArguments`).
 *
 * The describes "generateTableQuery", "generateSelectQuery" and "outermostFieldPaths" hold the MongoDB titles of
 * Studio's tests/unit/lib/query-generators.test.ts at 99045ca7a, their assertions kept, the calls of Studio's
 * `generateTableQuery` and `generateSelectQuery` made to the package's functions, which take no engine and no
 * capabilities. The legacy cases planted capabilities that declared no container level, so a one-segment path named
 * a collection alone; the package's paths are its manifest's, a database and a collection, so each case names the
 * database too and the document carries it.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type DialectRequestColumn, dialectRequestArguments } from "@libredb/provider-sdk/calls";
import { mongodbCount, mongodbSelect, mongodbTable, outermostFieldPaths } from "../../src/generators";

/** A request function's text; MongoDB's two answer one for every path they read, never null. */
function written(slot: string, path: readonly string[], text: string | null): string {
  if (text === null) throw new Error(`${slot} answered null for ${JSON.stringify(path)}`);
  return text;
}

/** The click Studio runs for `path`, handed what Studio hands a request function, its answer held to the slot. */
function table(path: readonly string[], columns: readonly DialectRequestColumn[] = []): string {
  const text = written("mongodbTable", path, mongodbTable(...dialectRequestArguments(path, columns)));
  expect(checkFunctionAnswer("/editor/dialect/requestFunctions/table", text, [path, columns])).toEqual({
    kind: "read",
    answer: text,
  });
  return text;
}

/** Generate Query for `path`, handed what Studio hands a request function, its answer held to the slot. */
function select(path: readonly string[], columns: readonly DialectRequestColumn[] = []): string {
  const text = written("mongodbSelect", path, mongodbSelect(...dialectRequestArguments(path, columns)));
  expect(checkFunctionAnswer("/editor/dialect/requestFunctions/select", text, [path, columns])).toEqual({
    kind: "read",
    answer: text,
  });
  return text;
}

const sampleColumns: DialectRequestColumn[] = [
  { name: "id", type: "integer" },
  { name: "name", type: "varchar(255)" },
];

describe("generateTableQuery", () => {
  test("JSON (MongoDB) generates JSON find query", () => {
    const parsed = JSON.parse(table(["shop", "users"]));
    expect(parsed.collection).toBe("users");
    expect(parsed.operation).toBe("find");
    expect(parsed.options.limit).toBe(50);
    // The database is the segment of the declared database level, emitted even for the connected one.
    expect(parsed.database).toBe("shop");
    expect(table(["shop", "users"])).toBe(
      JSON.stringify(
        { database: "shop", collection: "users", operation: "find", filter: {}, options: { limit: 50 } },
        null,
        2,
      ),
    );
  });

  test("a path that is not a database and a collection is refused, naming the declared shape", () => {
    // A collection that lost its database would read the connected database's same-named collection (#843).
    for (const path of [["users"], ["shop", "sales", "users"], []]) {
      expect(() => mongodbTable(...dialectRequestArguments(path, []))).toThrow(
        `Cannot generate a query: the object path is [schema, name], received ${JSON.stringify(path)}.`,
      );
      expect(() => mongodbSelect(...dialectRequestArguments(path, []))).toThrow(
        `Cannot generate a query: the object path is [schema, name], received ${JSON.stringify(path)}.`,
      );
    }
  });

  test("a name holding a character no request may hold is written as its JSON escape, which reads back as the name", () => {
    // JSON writes a C0 control as an escape but leaves a C1 control, a format character and the line and paragraph
    // separators as they are, and Studio refuses a request holding any of them, so the functions write each as the
    // `\u` escape JSON reads back as the same character.
    const collection = "or\u0085d\u200ber\u2028s\u202e";
    const text = table(["sh\u2029op", collection]);
    expect(text).not.toMatch(/[\u0085\u200b\u2028\u2029\u202e]/u);
    expect(JSON.parse(text)).toMatchObject({ database: "sh\u2029op", collection });
    expect(JSON.parse(select(["shop", collection], [{ name: "a\u200eb", type: "string" }]))).toMatchObject({
      collection,
      options: { projection: { "a\u200eb": 1 } },
    });
  });
});

describe("outermostFieldPaths", () => {
  test("drops every path whose ancestor is listed, at any depth and in any order", () => {
    expect(outermostFieldPaths(["address.geo.lat", "address.city", "_id", "address", "address.geo"])).toEqual([
      "_id",
      "address",
    ]);
  });

  test("a shared prefix that is not a whole segment is not an ancestor", () => {
    expect(outermostFieldPaths(["address", "addressBook", "address2.city"])).toEqual([
      "address",
      "addressBook",
      "address2.city",
    ]);
  });

  test("children whose subdocument is not listed are kept, and duplicates collapse", () => {
    expect(outermostFieldPaths(["geo.lat", "geo.lng", "name", "name"])).toEqual(["geo.lat", "geo.lng", "name"]);
  });
});

describe("generateSelectQuery", () => {
  test("JSON (MongoDB) generates projection", () => {
    const parsed = JSON.parse(select(["shop", "users"], sampleColumns));
    expect(parsed.collection).toBe("users");
    expect(parsed.database).toBe("shop");
    expect(parsed.options.projection.id).toBe(1);
    expect(parsed.options.projection.name).toBe(1);
    expect(parsed.options.limit).toBe(100);
  });

  test("JSON (MongoDB) never projects a subdocument beside one of its own paths", () => {
    // Inference lists a subdocument and its dotted children side by side, and MongoDB refuses
    // a projection that names both: `Path collision at address.city remaining portion city`
    // (measured on mongo:8.2.12). The subdocument already returns every child.
    const nested = ["_id", "address", "address.city", "address.geo", "address.geo.lat", "addressBook", "name"].map(
      (name) => ({ name, type: "string" }),
    );
    const parsed = JSON.parse(select(["shop", "people"], nested));
    expect(parsed.options.projection).toEqual({ _id: 1, address: 1, addressBook: 1, name: 1 });
  });

  test("with no columns the find carries no projection", () => {
    expect(JSON.parse(select(["shop", "users"]))).toEqual({
      database: "shop",
      collection: "users",
      operation: "find",
      filter: {},
      options: { limit: 100 },
    });
  });
});

describe("a column profile's request", () => {
  test("a select asked for a sample reads that many documents at random, projected to the outermost fields", () => {
    const path = ["shop", "people"];
    const columns = ["name", "address", "address.city"].map((name) => ({ name, type: "" }));
    const scope = { namesKey: false, readOnly: false, sampleSize: 1000 };
    const text = mongodbSelect(...dialectRequestArguments(path, columns, scope));
    expect(checkFunctionAnswer("/editor/dialect/requestFunctions/select", text, [path, columns])).toEqual({
      kind: "read",
      answer: text,
    });
    // The pipeline Studio 1.3.0 profiled a collection with: the first documents alone hide a field later ones hold.
    expect(JSON.parse(text as string)).toEqual({
      database: "shop",
      collection: "people",
      operation: "aggregate",
      pipeline: [{ $sample: { size: 1000 } }, { $project: { name: 1, address: 1 } }],
    });
    // MongoDB refuses an empty $project, so a sample of no named field is the whole documents.
    expect(JSON.parse(mongodbSelect(...dialectRequestArguments(path, [], scope)) as string).pipeline).toEqual([
      { $sample: { size: 1000 } },
    ]);
  });
});

describe("generateCountQuery", () => {
  test("Generate Count Query writes a count command with an empty filter", () => {
    const path = ["shop", "users"];
    const text = mongodbCount(...dialectRequestArguments(path, sampleColumns));
    expect(checkFunctionAnswer("/editor/dialect/requestFunctions/count", text, [path, sampleColumns])).toEqual({
      kind: "read",
      answer: text,
    });
    // The legacy row's count, its address the same database and collection as the tree click's.
    expect(text).toBe(
      JSON.stringify({ database: "shop", collection: "users", operation: "count", filter: {} }, null, 2),
    );
    expect(() => mongodbCount(...dialectRequestArguments(["users"], []))).toThrow(
      'Cannot generate a query: the object path is [schema, name], received ["users"].',
    );
  });
});
