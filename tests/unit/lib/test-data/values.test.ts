/**
 * Studio's value writer for Generate Test Data's request written by a provider package (`testDataValueWriter`): the
 * text Studio's own generator picks for a name and a type, the rules its SQL INSERT uses, kept distinct within one
 * writer for a column under a unique constraint. And the rules themselves: which generator a column's type picks, and
 * which types have none (`inferFakerType`).
 */
import { describe, expect, test } from "bun:test";
import { FAKE, inferFakerType, testDataValueWriter } from "@/lib/test-data/values";

describe("testDataValueWriter", () => {
  test("answers the text Studio's rules pick for the name and the type", () => {
    const value = testDataValueWriter(new Set());
    expect(value("contact", "email", "string", 0)).toBe("user1@example.com");
    expect(value("contact", "email", "string", 4)).toBe("user5@example.com");
    expect(value("n", "n", "int", 0)).toMatch(/^\d+$/);
    expect(value("price", "price", "decimal", 0)).toMatch(/^\d+\.\d{2}$/);
    expect(value("born", "born", "date", 0)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("answers a value of the type's kind where the name picks a generator of another (#3748)", () => {
    const value = testDataValueWriter(new Set());
    for (let row = 0; row < 20; row++) {
      expect(value("price_cents", "price_cents", "INTEGER", row)).toMatch(/^\d+$/);
      expect(value("phone", "phone", "BIGINT", row)).toMatch(/^\d+$/);
      expect(value("shipping_date", "shipping_date", "DATE", row)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(value("status", "status", "BOOLEAN", row)).toMatch(/^(true|false)$/);
    }
  });

  test("answers a state, a company, a hex color and an IPv4 address for columns of those names", () => {
    const value = testDataValueWriter(new Set());
    const states = ["California", "New York", "Texas", "Florida", "Illinois", "Pennsylvania", "Ohio", "Georgia"];
    const companies = [
      "Acme Corp",
      "TechStart",
      "GlobalSync",
      "NovaTech",
      "DataFlow",
      "CloudPeak",
      "ByteWise",
      "NetSphere",
    ];
    for (let row = 0; row < 20; row++) {
      expect(states).toContain(value("state", "state", "string", row));
      expect(companies).toContain(value("company", "company", "string", row));
      expect(value("color", "color", "string", row)).toMatch(/^#[0-9a-f]{6}$/);
      const ip = value("ip", "ip", "string", row);
      expect(ip).toMatch(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/);
      for (const octet of ip.split(".")) expect(Number(octet)).toBeLessThan(256);
    }
  });

  test("answers free text where the rules pick a column an INSERT leaves out, an auto-increment key", () => {
    const value = testDataValueWriter(new Set());
    for (const name of ["id", "owner_id"]) {
      expect(["Sample text", "Test data", "Example value", "Test content", "Placeholder"]).toContain(
        value(name, name, "string", 0),
      );
    }
  });

  test("keeps a unique column distinct within one writer, by the column it is handed and not by the name", () => {
    const value = testDataValueWriter(new Set(["contact.email", "contact.city"]));
    const emails = Array.from({ length: 10 }, (_, row) => value("contact.email", "email", "string", row));
    expect(new Set(emails).size).toBe(10);
    for (const email of emails) expect(email).toMatch(/^user\d+\.[0-9a-f]{6}@example\.com$/);
    const cities = Array.from({ length: 10 }, (_, row) => value("contact.city", "city", "string", row));
    expect(new Set(cities).size).toBe(10);
    // A column outside the set is written as the rules pick it, unsuffixed.
    expect(value("other.email", "email", "string", 0)).toBe("user1@example.com");
  });

  test("gives each writer a token of its own, so a second run writes no value the first wrote", () => {
    const run = () => {
      const value = testDataValueWriter(new Set(["email"]));
      return Array.from({ length: 5 }, (_, row) => value("email", "email", "string", row));
    };
    const first = run();
    const second = run();
    expect(first.filter((email) => second.includes(email))).toEqual([]);
  });

  test("redraws a unique column whose generator has a format of its own until the run has not used the value", () => {
    const value = testDataValueWriter(new Set(["code"]));
    const codes = Array.from({ length: 20 }, (_, row) => value("code", "code", "uuid", row));
    expect(new Set(codes).size).toBe(20);
  });
});

/** The generator the rules pick for a column of a name no rule reads, so its type alone decides. */
const byType = (type: string) => inferFakerType("c", type).generator;

describe("inferFakerType reads the type's family (#3825)", () => {
  test("a REAL or a MONEY column is decimal, so a name rule of text is refused", () => {
    expect(inferFakerType("phone", "REAL").generator).toBe("decimal");
    expect(inferFakerType("email", "REAL").generator).toBe("decimal");
    expect(inferFakerType("quantity", "REAL").generator).toBe("decimal");
    expect(inferFakerType("state", "MONEY").generator).toBe("decimal");
    expect(inferFakerType("price", "MONEY").generator).toBe("price");
  });

  test.each(["real", "money", "smallmoney", "dec(10,2)", "double precision", "Float64", "BIGNUMERIC", "binary_double"])(
    "%s is decimal",
    (type) => {
      expect(byType(type)).toBe("decimal");
    },
  );

  test.each([
    "int",
    "INTEGER",
    "tinyint",
    "smallint",
    "mediumint",
    "bigint",
    "int2",
    "int8",
    "int unsigned",
    "bigint(20) unsigned",
    "UNSIGNED BIG INT",
    "UInt64",
    "uhugeint",
    "varint",
    "Nullable(Int32)",
    "LowCardinality(Nullable(UInt8))",
    "NUMBER(10,2)",
    // A name that holds the word, declared for an integer: a domain, or a free declaration
    "LONGINT",
    "UNSIGNED_INT",
    "positive_int",
    "posint",
    "nonneg_integer",
    "app.positive_bigint",
    "app.point_count",
    "interval_minutes",
    "SimpleAggregateFunction(sum, UInt64)",
  ])("%s is an integer", (type) => {
    expect(byType(type)).toBe("integer");
  });

  test.each([
    // Geometric
    "point",
    "Nullable(Point)",
    "line",
    "lseg",
    "box",
    "path",
    "polygon",
    "circle",
    "geometry(Point,4326)",
    "geography",
    "linestring",
    "MultiPolygon",
    "geometrycollection",
    "geomcollection",
    "postgis.geometry",
    "extensions.geography",
    "MDSYS.SDO_GEOMETRY",
    "ST_POINT",
    "ST_POLYGON",
    "DB2GSE.ST_MULTILINESTRING",
    "DB2GSE.ST_GEOMETRY",
    // Spans of time
    "interval",
    "INTERVAL DAY(2) TO SECOND(6)",
    // Ranges
    "int4range",
    "int8range",
    "int8multirange",
    "numrange",
    "nummultirange",
    "daterange",
    "tsrange",
    "tstzrange",
    "RANGE<DATE>",
    // Arrays and other types built of members
    "integer[]",
    "text[]",
    "character varying(20)[]",
    "INTEGER[3]",
    "ARRAY",
    "Array(Int32)",
    "array<int>",
    "map<string,int>",
    "row(a integer)",
    "STRUCT(a INTEGER)[]",
    "Tuple(Int32, String)",
    "Nested(a UInt8)",
    "UNION(num INTEGER, str VARCHAR)",
    "vector",
    "vector(3)",
    "extensions.vector",
    "halfvec",
    "sparsevec",
    // Network addresses that hold no IP address
    "macaddr",
    "macaddr8",
    // Bit strings
    "bit",
    "bit varying(8)",
  ])("%s has no generator, whatever the column's name", (type) => {
    for (const name of ["c", "email", "price", "home_id"]) expect(inferFakerType(name, type).generator).toBe("none");
  });

  test.each(["inet", "inet4", "cidr", "IPv4", "LowCardinality(Nullable(IPv4))"])(
    "%s is given an IPv4 address, whatever the column's name",
    (type) => {
      expect(byType(type)).toBe("ip");
      expect(inferFakerType("email", type).generator).toBe("ip");
    },
  );

  test("an INET6 is given an IPv4 address in its IPv6 form, whatever the column's name", () => {
    for (const name of ["c", "email", "client_ip"]) {
      expect(inferFakerType(name, "inet6").generator).toBe("ipv6");
      expect(testDataValueWriter(new Set())(name, name, "INET6", 0)).toMatch(/^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/);
    }
    // The address has a format of its own, so a unique column draws again and takes no suffix.
    const unique = testDataValueWriter(new Set(["client_ip"]));
    expect(unique("client_ip", "client_ip", "INET6", 0)).toMatch(/^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/);
  });

  test.each([
    // PostgreSQL reads it as an empty array, of a JSON type or of a domain over one
    "json[]",
    "jsonb[]",
    "jsonpath[]",
    "json_doc[]",
    "app.jsonb_object[]",
    '"json-doc"[]',
    // DuckDB reads it as an empty map, and as a struct whose members are null
    "MAP(VARCHAR, JSON)",
    "Map(String, UInt64)",
    "STRUCT(a INTEGER)",
    "STRUCT(kind VARCHAR, body JSON)",
  ])("%s is given {}, whatever the column's name", (type) => {
    for (const name of ["c", "email", "price"]) expect(inferFakerType(name, type).generator).toBe("json");
  });

  test("a UNIQUEIDENTIFIER is given a UUID", () => {
    expect(byType("uniqueidentifier")).toBe("uuid");
  });

  // Each took a generated value before #3825, and none is the name of a type that has no generator.
  test.each([
    "VARIANT",
    "price_range",
    "geo_code",
    "geometry_note",
    "duration",
    "list",
    "map",
    "public.path",
    "orange",
  ])("%s is free text, which a name rule still reads", (type) => {
    expect(byType(type)).toBe("text");
    expect(inferFakerType("email", type).generator).toBe("email");
  });

  test("a word inside a declaration's parentheses is not its type", () => {
    expect(byType("enum('int','point')")).toBe("text");
    expect(byType("Enum8('int' = 1)")).toBe("text");
    expect(byType("set('int')")).toBe("text");
    expect(byType("varchar(20)")).toBe("text");
    expect(byType("timestamp(3) without time zone")).toBe("datetime");
  });

  test("the value writer answers free text for a type with no generator, since the package decides what it leaves out", () => {
    const value = testDataValueWriter(new Set());
    expect(["Sample text", "Test data", "Example value", "Test content", "Placeholder"]).toContain(
      value("home", "home", "point", 0),
    );
  });

  test("every other generator the type picks is one that writes a value", () => {
    for (const type of ["real", "int", "inet", "uniqueidentifier", "date", "time", "json", "text", "boolean"])
      expect(Object.keys(FAKE)).toContain(byType(type));
  });
});
