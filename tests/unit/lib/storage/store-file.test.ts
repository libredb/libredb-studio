import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as dataDir from "@/lib/data-dir";
import { storeFile } from "@/lib/storage/store-file";

const LOCATION = { storageFile: "/data/s.db", dataDirectory: "/data", libredbFile: "/stores/s.libredb" };
const original = process.env.STORAGE_PROVIDER;

afterEach(() => {
  if (original === undefined) delete process.env.STORAGE_PROVIDER;
  else process.env.STORAGE_PROVIDER = original;
});

describe("storeFile", () => {
  test.each([
    ["sqlite", LOCATION.storageFile],
    ["libredb", LOCATION.libredbFile],
    ["postgres", null],
    ["local", null],
  ])("%s", (type, file) => {
    const location = spyOn(dataDir, "storageLocation").mockReturnValue(LOCATION);
    try {
      process.env.STORAGE_PROVIDER = type;
      expect(storeFile()).toBe(file);
    } finally {
      location.mockRestore();
    }
  });
});
