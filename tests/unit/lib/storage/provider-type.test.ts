import { describe, test, expect, beforeEach } from "bun:test";
import {
  getStorageProviderType,
  SERVER_STORE_PROVIDERS,
  SERVER_STORES,
  storageProviderProblem,
  storageSharedByReplicas,
} from "@/lib/storage/provider-type";

// Clean env before every test to prevent leakage
beforeEach(() => {
  delete process.env.STORAGE_PROVIDER;
});

describe("storage provider type: getStorageProviderType", () => {
  test('returns "local" when STORAGE_PROVIDER not set', () => {
    expect(getStorageProviderType()).toBe("local");
  });

  test('returns "local" for empty string', () => {
    process.env.STORAGE_PROVIDER = "";
    expect(getStorageProviderType()).toBe("local");
  });

  test('returns "sqlite" when STORAGE_PROVIDER=sqlite', () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    expect(getStorageProviderType()).toBe("sqlite");
  });

  test('returns "postgres" when STORAGE_PROVIDER=postgres', () => {
    process.env.STORAGE_PROVIDER = "postgres";
    expect(getStorageProviderType()).toBe("postgres");
  });

  test('returns "libredb" when STORAGE_PROVIDER=libredb', () => {
    process.env.STORAGE_PROVIDER = "libredb";
    expect(getStorageProviderType()).toBe("libredb");
  });

  test('returns "local" for unknown values', () => {
    process.env.STORAGE_PROVIDER = "redis";
    expect(getStorageProviderType()).toBe("local");
  });

  test("is case-insensitive", () => {
    process.env.STORAGE_PROVIDER = "SQLite";
    expect(getStorageProviderType()).toBe("sqlite");
  });
});

describe("storage provider type: storageProviderProblem", () => {
  test("is null while the value is unset, blank or a name Studio knows", () => {
    expect(storageProviderProblem()).toBeNull();
    for (const value of ["", "  ", "local", "LOCAL", ...SERVER_STORE_PROVIDERS]) {
      process.env.STORAGE_PROVIDER = value;
      expect(storageProviderProblem(), value).toBeNull();
    }
  });

  test("says of any other value what is used instead and which names there are", () => {
    // The reader does not trim, so a name with a space around it is one it does not know.
    for (const value of ["postgress", " sqlite"]) {
      process.env.STORAGE_PROVIDER = value;
      expect(storageProviderProblem(), value).toBe(
        `Studio does not know this storage and uses ${getStorageProviderType()} instead; the ones it knows are local, sqlite, libredb, postgres`,
      );
    }
  });
});

describe("storage provider type: storageSharedByReplicas", () => {
  test("only the server database store is one every replica shares", () => {
    expect(storageSharedByReplicas("postgres")).toBe(true);
    expect(storageSharedByReplicas("sqlite")).toBe(false);
    expect(storageSharedByReplicas("libredb")).toBe(false);
    expect(storageSharedByReplicas("local")).toBe(false);
  });

  test("reads the configured type when given none", () => {
    process.env.STORAGE_PROVIDER = "postgres";
    expect(storageSharedByReplicas()).toBe(true);
  });
});

describe("storage provider type: SERVER_STORE_PROVIDERS", () => {
  test("names the providers that keep a server store, which are exactly the values STORAGE_PROVIDER accepts", () => {
    expect(SERVER_STORE_PROVIDERS).toEqual(["sqlite", "libredb", "postgres"]);
    expect(Object.isFrozen(SERVER_STORE_PROVIDERS)).toBe(true);
    for (const type of SERVER_STORE_PROVIDERS) {
      process.env.STORAGE_PROVIDER = type;
      expect(getStorageProviderType()).toBe(type);
    }
  });

  test("are named in a sentence as SERVER_STORES has them", () => {
    expect(SERVER_STORES).toBe("sqlite, libredb or postgres");
  });
});
