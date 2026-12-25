import { afterEach, describe, expect, test } from "bun:test";
import {
  adminFileAccess,
  adminFileAccessSetting,
  INVALID_ADMIN_FILE_ACCESS_SETTING,
} from "@/lib/config/admin-file-access";

describe("config/admin-file-access", () => {
  const original = process.env.LIBREDB_ADMIN_FILE_ACCESS;

  afterEach(() => {
    if (original === undefined) delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
    else process.env.LIBREDB_ADMIN_FILE_ACCESS = original;
  });

  function set(value: string | undefined): void {
    if (value === undefined) delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
    else process.env.LIBREDB_ADMIN_FILE_ACCESS = value;
  }

  test.each([
    [undefined, "database"],
    ["", "database"],
    ["  ", "database"],
    ["database", "database"],
    ["full", "full"],
    [" 'FULL' ", "full"],
    ['"Database"', "database"],
  ] as const)("%p is read as %p", (value, expected) => {
    set(value);
    expect(adminFileAccess()).toBe(expected);
  });

  test("any other value is refused, and never read as either", () => {
    for (const value of ["true", "all", "'full"]) {
      set(value);
      expect(adminFileAccessSetting()).toEqual({ invalid: value });
      expect(() => adminFileAccess()).toThrow(INVALID_ADMIN_FILE_ACCESS_SETTING);
    }
  });
});
