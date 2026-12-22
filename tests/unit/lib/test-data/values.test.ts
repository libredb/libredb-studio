/**
 * Studio's value writer for Generate Test Data's request written by a provider package (`testDataValueWriter`): the
 * text Studio's own generator picks for a name and a type, the rules its SQL INSERT uses, kept distinct within one
 * writer for a column under a unique constraint.
 */
import { describe, expect, test } from "bun:test";
import { testDataValueWriter } from "@/lib/test-data/values";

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
