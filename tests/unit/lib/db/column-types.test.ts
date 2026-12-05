/**
 * The declared-type maps for the drivers that hand back a wire code instead of
 * a type name. Every expectation here was measured against a live engine - the
 * probe tables and the verbatim driver metadata are in the module's own comments.
 */

import { describe, test, expect } from "bun:test";
import { oracleColumnTypes, postgresColumnType, postgresColumnTypes } from "@/lib/db/providers/sql/column-types";

describe("postgresColumnType", () => {
  test("names the built-in OIDs the way PostgreSQL names them", () => {
    // Measured on PostgreSQL 18.4 over `r5_types`: pg reports these OIDs, and
    // `format_type(oid, NULL)` spells them like this.
    expect(postgresColumnType(20)).toBe("bigint");
    expect(postgresColumnType(1700)).toBe("numeric");
    expect(postgresColumnType(701)).toBe("double precision");
    expect(postgresColumnType(16)).toBe("boolean");
    expect(postgresColumnType(1043)).toBe("character varying");
    expect(postgresColumnType(25)).toBe("text");
    expect(postgresColumnType(1114)).toBe("timestamp without time zone");
    expect(postgresColumnType(1184)).toBe("timestamp with time zone");
    expect(postgresColumnType(1082)).toBe("date");
    expect(postgresColumnType(3802)).toBe("jsonb");
    expect(postgresColumnType(2950)).toBe("uuid");
    expect(postgresColumnType(17)).toBe("bytea");
    expect(postgresColumnType(23)).toBe("integer");
  });

  test("names a built-in array type", () => {
    expect(postgresColumnType(1009)).toBe("text[]");
  });

  test("is absent for an OID it cannot name rather than guessing", () => {
    // dvdrental's `film.rating` is the enum `mpaa_rating`, OID 16504 in that database.
    // A user-defined OID is per-database, so no static table can name it without a userTypes map.
    expect(postgresColumnType(16504)).toBeUndefined();
  });

  test("resolves user-defined OIDs from the provided userTypes map", () => {
    const userTypes = new Map<number, string>([
      [16504, "mpaa_rating"],
      [17000, "vector"],
    ]);
    expect(postgresColumnType(16504, userTypes)).toBe("mpaa_rating");
    expect(postgresColumnType(17000, userTypes)).toBe("vector");
    expect(postgresColumnType(18000, userTypes)).toBeUndefined();
  });

  test("built-in types always take precedence over the userTypes map", () => {
    // Even if a map erroneously claims OID 23 (integer) is "custom_int", the static built-in wins
    const spoofed = new Map<number, string>([[23, "custom_int"]]);
    expect(postgresColumnType(23, spoofed)).toBe("integer");
  });
});

describe("the per-driver result wrappers", () => {
  test("postgres: names what it can and skips the field that carries no OID", () => {
    expect(postgresColumnTypes([{ name: "a", dataTypeID: 20 }, { name: "b" }])).toEqual({
      columnTypes: { a: "bigint" },
    });
  });

  test("postgres: names user-defined types using userTypes map", () => {
    const userTypes = new Map<number, string>([[16504, "mpaa_rating"]]);
    expect(
      postgresColumnTypes(
        [
          { name: "a", dataTypeID: 20 },
          { name: "rating", dataTypeID: 16504 },
          { name: "c", dataTypeID: 99999 },
        ],
        userTypes,
      ),
    ).toEqual({
      columnTypes: { a: "bigint", rating: "mpaa_rating" },
    });
  });

  test("postgres: a result with no fields at all declares nothing", () => {
    expect(postgresColumnTypes(undefined)).toEqual({});
  });

  test("oracle: dbTypeName is Oracle's own spelling, taken as it comes", () => {
    expect(oracleColumnTypes([{ name: "ID", dbTypeName: "NUMBER" }, { name: "X" }])).toEqual({
      columnTypes: { ID: "NUMBER" },
    });
    expect(oracleColumnTypes(undefined)).toEqual({});
  });
});
