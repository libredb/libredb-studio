/**
 * Generate Test Data's request for a MongoDB collection (`mongodbInsert`, the dialect row's `requestFunctions.insert`),
 * handed what Studio hands it (`testDataRequestArguments`) and a stub of Studio's value writer that records each ask
 * and answers a fixed text, so every case reads what the package chose and not a random value.
 *
 * The cases hold 1.3.0's document arm of Studio's dialog (`inferDocumentFakerType`, `documentFieldValue` and
 * `setNestedValue` in src/components/TestDataGenerator.tsx at 1.3.0): a field's name rule reads its last segment
 * (#1468), the type the session inferred decides the value's JSON type, and only `_id` is left to the server.
 */
import { describe, expect, test } from "bun:test";
import {
  checkFunctionAnswer,
  type DialectRequestColumn,
  type TestDataValueWriter,
  testDataRequestArguments,
} from "@libredb/provider-sdk/calls";
import { mongodbInsert } from "../../src/test-data";

/** One ask of the value writer: the column the uniqueness is kept by, the name and the type a rule reads, the row. */
interface Ask {
  readonly column: string;
  readonly name: string;
  readonly type: string;
  readonly row: number;
}

/**
 * A writer that records each ask and answers `answer(ask)`, by default a text no number rule reads as a number, as
 * Studio's writer answers a name it has no rule for.
 */
function recordingWriter(answer: (ask: Ask) => string = ({ name }) => `text of ${name}`): {
  readonly asks: Ask[];
  readonly value: TestDataValueWriter;
} {
  const asks: Ask[] = [];
  return {
    asks,
    value: (column, name, type, row) => {
      const ask = { column, name, type, row };
      asks.push(ask);
      return answer(ask);
    },
  };
}

/** The request `mongodbInsert` writes for `columns`, held to its slot's form, read back as JSON. */
function inserted(
  columns: readonly DialectRequestColumn[],
  value: TestDataValueWriter,
  scope: { rows?: number; unique?: readonly string[]; readOnly?: boolean } = {},
  path: readonly string[] = ["shop", "users"],
): { readonly database: string; readonly collection: string; readonly documents: Record<string, unknown>[] } {
  const handed = testDataRequestArguments(
    path,
    columns,
    { rows: scope.rows ?? 2, unique: scope.unique ?? [], readOnly: scope.readOnly ?? false },
    value,
  );
  const text = mongodbInsert(...handed);
  expect(checkFunctionAnswer("/editor/dialect/requestFunctions/insert", text, handed)).toEqual({
    kind: "read",
    answer: text,
  });
  return JSON.parse(text as string);
}

const column = (name: string, type: string): DialectRequestColumn => ({ name, type });

describe("mongodbInsert", () => {
  test("writes one insertMany addressed as the tree click is: the database, the collection, the operation, then the documents", () => {
    const { value } = recordingWriter();
    const request = inserted([column("name", "string")], value, { rows: 3 });
    expect(Object.keys(request)).toEqual(["database", "collection", "operation", "documents"]);
    expect(request).toMatchObject({ database: "shop", collection: "users", operation: "insertMany" });
    expect(request.documents).toHaveLength(3);
  });

  test("a path that is not a database and a collection is refused with the address sentence", () => {
    const { value } = recordingWriter();
    expect(() =>
      mongodbInsert(...testDataRequestArguments(["users"], [], { rows: 1, unique: [], readOnly: false }, value)),
    ).toThrow('Cannot generate a query: the object path is [schema, name], received ["users"].');
  });

  test("a field's name rule reads its last segment, the column it is kept distinct by is the whole path, and every row is asked", () => {
    const { asks, value } = recordingWriter();
    inserted(
      [column("address", "object"), column("address.city", "string"), column("user.first_name", "string")],
      value,
      { rows: 2, unique: ["address.city"] },
    );
    expect(asks).toEqual([
      { column: "address.city", name: "city", type: "string", row: 0 },
      { column: "user.first_name", name: "first_name", type: "string", row: 0 },
      { column: "address.city", name: "city", type: "string", row: 1 },
      { column: "user.first_name", name: "first_name", type: "string", row: 1 },
    ]);
  });

  test("dotted fields are rebuilt as nested documents, a parent field is not written over its children, and __proto__ is a field like any other", () => {
    const { value } = recordingWriter(({ name, type }) => (type === "decimal" ? "1.25" : `text of ${name}`));
    const [document] = inserted(
      [
        column("address", "object"),
        column("address.city", "string"),
        column("address.geo", "object"),
        column("address.geo.lat", "double"),
        column("__proto__.polluted", "string"),
      ],
      value,
      { rows: 1 },
    ).documents;
    expect(Object.keys(document ?? {})).toEqual(["address", "__proto__"]);
    const address = document?.address as Record<string, unknown>;
    expect(address.city).toBe("text of city");
    expect(typeof (address.geo as Record<string, unknown>).lat).toBe("number");
    expect(Object.hasOwn(document ?? {}, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("a parent listed after its children is not written over them", () => {
    const { value } = recordingWriter();
    const [document] = inserted([column("address.city", "string"), column("address", "object")], value, {
      rows: 1,
    }).documents;
    expect(document?.address).toEqual({ city: "text of city" });
  });

  test("a dotted numeric field is asked under its last segment", () => {
    const { asks, value } = recordingWriter(() => "19");
    const [document] = inserted([column("stats.price", "int")], value, { rows: 1 }).documents;
    expect(asks).toEqual([{ column: "stats.price", name: "price", type: "int", row: 0 }]);
    expect(document?.stats).toEqual({ price: 19 });
  });

  test("_id is left to the server, while another *_id field and id are generated as 1.3.0 generated them", () => {
    const { asks, value } = recordingWriter(({ type }) => (type === "int" ? "7" : "free text"));
    const [document] = inserted(
      [column("_id", "objectId"), column("owner_id", "objectId"), column("customer_id", "string"), column("id", "int")],
      value,
      { rows: 1 },
    ).documents;
    expect(document).not.toHaveProperty("_id");
    expect(document?.owner_id).toEqual({ $oid: expect.stringMatching(/^[0-9a-f]{24}$/) });
    expect(document?.customer_id).toBe("free text");
    expect(document?.id).toBe(7);
    expect(asks.map(({ column }) => column)).not.toContain("_id");
  });

  test("each type the session inferred gives the value's JSON type, Extended JSON where plain JSON has none", () => {
    const { value } = recordingWriter(({ type }) =>
      type === "int" || type === "number" ? "42" : type === "decimal" || type === "double" ? "3.14" : "free text",
    );
    const documents = inserted(
      [
        column("qty", "number"),
        column("n", "int"),
        column("count", "long"),
        column("score", "double"),
        column("price", "decimal"),
        column("active", "boolean"),
        column("tags", "array"),
        column("meta", "object"),
        column("deleted", "null"),
        column("createdAt", "date"),
        column("ref", "uuid"),
        column("notes", "mixed(null|string)"),
        column("gone", "mixed(null|undefined)"),
        column("since", "mixed(date|string)"),
      ],
      value,
      { rows: 5 },
    ).documents;
    for (const document of documents) {
      expect(document.qty).toBe(42);
      expect(document.n).toBe(42);
      expect(document.count).toEqual({ $numberLong: "42" });
      expect(document.score).toBe(3.14);
      expect(document.price).toEqual({ $numberDecimal: "3.14" });
      expect(typeof document.active).toBe("boolean");
      expect(document.tags).toEqual([]);
      expect(document.meta).toEqual({});
      expect(document.deleted).toBeNull();
      expect(document.createdAt).toEqual({
        $date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      });
      expect(document.ref).toEqual({
        $uuid: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
      });
      expect(document.notes).toBe("free text");
      expect(document.gone).toBeNull();
      expect(document.since).toHaveProperty("$date");
    }
  });

  test("a numeric field keeps the number its name picked, and asks for a plain number where the name picked text", () => {
    // A price's text is a number and is kept; a phone's is not, so the field asks again under a name no rule reads.
    const { asks, value } = recordingWriter(({ name, type }) =>
      name === "price" ? "99.99" : name === "phone" ? "+1-555-0123" : type === "int" ? "12" : "free text",
    );
    const [document] = inserted([column("price", "int"), column("phone", "long"), column("views", "long")], value, {
      rows: 1,
    }).documents;
    expect(document?.price).toBe(99.99);
    expect(document?.phone).toEqual({ $numberLong: "12" });
    expect(document?.views).toEqual({ $numberLong: "12" });
    expect(asks).toEqual([
      { column: "price", name: "price", type: "int", row: 0 },
      { column: "phone", name: "phone", type: "long", row: 0 },
      { column: "phone", name: "", type: "int", row: 0 },
      { column: "views", name: "views", type: "long", row: 0 },
      { column: "views", name: "", type: "int", row: 0 },
    ]);
  });

  test("a double or decimal field that asks again asks for a decimal", () => {
    const { asks, value } = recordingWriter(({ type }) => (type === "decimal" ? "1.50" : "free text"));
    const [document] = inserted([column("ratio", "double")], value, { rows: 1 }).documents;
    expect(document?.ratio).toBe(1.5);
    expect(asks.at(-1)).toEqual({ column: "ratio", name: "", type: "decimal", row: 0 });
  });

  test("a numeric field the writer answers no number for is refused, never written as null", () => {
    const { value } = recordingWriter();
    expect(() => inserted([column("n", "int")], value, { rows: 1 })).toThrow(
      "Studio's value writer answered no number for the int field n.",
    );
  });

  test("the request is written whatever the connection's read-only mode, as 1.3.0 wrote it: running it is decided when it runs", () => {
    const { value } = recordingWriter();
    expect(inserted([column("name", "string")], value, { readOnly: true }).documents).toHaveLength(2);
  });
});
