import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "fs";
import * as fsPromises from "fs/promises";
import { tmpdir } from "os";
import path from "path";

const debug = mock(() => {});
const info = mock(() => {});
const warn = mock(() => {});
const error = mock(() => {});
mock.module("@/lib/logger", () => ({
  logger: { debug, info, warn, error },
}));

import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import {
  createFileSource,
  DEFAULT_SEED_CONFIG_PATH,
  resetFileSourceState,
  seedConfigPath,
} from "@/lib/seed/sources/file";
import { OperatorSourceError } from "@/lib/seed/sources/types";
import { servingCommittedPackages, servingCommittedPackagesBeside } from "../../../helpers/committed-package-catalog";
import { admittedFor, admittedManifest, withFieldRules } from "../../../helpers/package-catalog";

const FIXTURES = path.resolve(__dirname, "../../../fixtures/seed-connections");
const NOT_FOUND = "Seed config file not found, seed connections disabled";
const LOADED = "Seed config loaded";

const source = createFileSource();
const load = (literalValues = false) => source.load({ literalValues });
const callsOf = (logger: typeof warn, message: string): unknown[][] =>
  (logger.mock.calls as unknown[][]).filter((call) => call[0] === message);

async function sourceErrorOf(run: () => Promise<unknown>): Promise<OperatorSourceError> {
  const thrown = await run().then(
    () => new Error("expected an OperatorSourceError, and the load succeeded"),
    (err: unknown) => err,
  );
  if (thrown instanceof OperatorSourceError) return thrown;
  throw thrown;
}

describe("the SEED_CONFIG_PATH source", () => {
  // The fixtures' PostgreSQL connections are served from its provider package (#3177), as boot admits it.
  beforeEach(() => {
    installServerCatalog(servingCommittedPackages("provider-postgres"));
    delete process.env.SEED_CONFIG_PATH;
    resetFileSourceState();
    for (const logger of [debug, info, warn, error]) logger.mockClear();
  });

  afterEach(() => {
    forgetServerCatalog();
    delete process.env.SEED_CONFIG_PATH;
  });

  it("is named after its variable", () => {
    expect(source.name).toBe("SEED_CONFIG_PATH");
  });

  describe("seedConfigPath", () => {
    it("is the default path, not explicit, when SEED_CONFIG_PATH is unset or empty", () => {
      expect(seedConfigPath()).toEqual({ path: DEFAULT_SEED_CONFIG_PATH, explicit: false });
      process.env.SEED_CONFIG_PATH = "";
      expect(seedConfigPath()).toEqual({ path: DEFAULT_SEED_CONFIG_PATH, explicit: false });
    });

    it("is the variable's value, explicit, when it is set", () => {
      process.env.SEED_CONFIG_PATH = "/srv/seed.yaml";
      expect(seedConfigPath()).toEqual({ path: "/srv/seed.yaml", explicit: true });
    });

    it("defaults to the chart's mount path", () => {
      expect(DEFAULT_SEED_CONFIG_PATH).toBe("/app/config/seed-connections.yaml");
    });
  });

  it("loads a YAML file as entries with the file's defaults merged and the path as origin", async () => {
    const file = path.join(FIXTURES, "valid-config.yaml");
    process.env.SEED_CONFIG_PATH = file;

    const result = await load();

    expect(result.status).toEqual({ state: "ok" });
    expect(result.skips).toEqual([]);
    expect(result.notes).toEqual([]);
    expect(result.entries.map((entry) => entry.connection.id)).toEqual([
      "test-postgres",
      "test-analytics",
      "test-uri",
      "test-replica",
    ]);
    expect(result.entries.every((entry) => entry.origin === file && entry.literal === false)).toBe(true);
    // test-replica sets no environment of its own: it comes from defaults.environment.
    expect(result.entries[3]?.connection.environment).toBe("production");
    // Unresolved: the loader resolves, not the source.
    expect(result.entries[0]?.connection.password).toBe("${TEST_PG_PASSWORD}");
    expect(callsOf(info, LOADED)).toEqual([
      [LOADED, { route: "seed/sources/file", connectionCount: 4, unavailableCount: 0 }],
    ]);
    expect(result.unavailable).toEqual([]);
  });

  it("hands such an entry back apart from the connections", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-file-source-"));
    try {
      const file = path.join(dir, "seed-connections.json");
      writeFileSync(
        file,
        JSON.stringify({
          version: "1",
          defaults: { environment: "staging" },
          connections: [
            { id: "acme", name: "Acme Store", type: "acmefoo", host: "acme.example", password: "CANARY", roles: ["*"] },
            { id: "pg", name: "PG", type: "postgres", host: "db", roles: ["admin"] },
          ],
        }),
      );
      process.env.SEED_CONFIG_PATH = file;

      const result = await load();

      expect(result.status).toEqual({ state: "ok" });
      expect(result.entries.map((entry) => entry.connection.id)).toEqual(["pg"]);
      expect(result.unavailable).toEqual([
        {
          entry: { id: "acme", name: "Acme Store", type: "acmefoo", roles: ["*"], environment: "staging" },
          origin: file,
        },
      ]);
      expect(callsOf(info, LOADED)).toEqual([
        [LOADED, { route: "seed/sources/file", connectionCount: 1, unavailableCount: 1 }],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a .json path as JSON", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.json");

    expect((await load()).entries.map((entry) => entry.connection.id)).toEqual(["test-postgres"]);
  });

  it("loads a minimal config with only the required fields", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "minimal-config.yaml");

    expect((await load()).entries.map((entry) => entry.connection.id)).toEqual(["minimal-pg"]);
  });

  it("marks every entry literal when the fill reads literal mode", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.yaml");

    const result = await load(true);

    expect(result.entries.map((entry) => entry.literal)).toEqual([true, true, true, true]);
    expect(result.entries[0]?.connection.password).toBe("${TEST_PG_PASSWORD}");
  });

  it("reads a provider package engine's entry in the fill's mode: in literal mode a reference text is judged as written", async () => {
    const engine = "acmefileliteral";
    forgetServerCatalog();
    installServerCatalog(
      servingCommittedPackagesBeside([admittedFor(`acme-${engine}`, admittedManifest(engine, withFieldRules))], []),
    );
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-file-source-literal-"));
    const file = path.join(dir, "seed.json");
    try {
      const entry = {
        id: "acme",
        name: "Acme",
        type: engine,
        host: "${ACME_HOST}",
        user: "acmeuser",
        roles: ["admin"],
      };
      writeFileSync(file, JSON.stringify({ version: "1", connections: [entry] }));
      process.env.SEED_CONFIG_PATH = file;

      expect((await load(false)).entries.map((loaded) => loaded.connection)).toEqual([entry]);
      const error = await sourceErrorOf(() => load(true));
      expect(error.code).toBe("invalid");
      expect(error.message).toBe(
        `Invalid seed config at ${file}: connections.0.host: Seed connection "acme": host is refused: Host is letters, digits, dots and hyphens.`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps no cache of its own: every load reads the file again", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.yaml");

    const readFile = spyOn(fsPromises, "readFile");
    try {
      const first = await load();
      const second = await load();

      expect(second.entries).not.toBe(first.entries);
      expect(readFile).toHaveBeenCalledTimes(2);
    } finally {
      readFile.mockRestore();
    }
  });

  it("reports an explicit path that does not exist as missing", async () => {
    process.env.SEED_CONFIG_PATH = "/nonexistent/path/config.yaml";

    expect(await load()).toEqual({ entries: [], unavailable: [], skips: [], notes: [], status: { state: "missing" } });
  });

  it("reports the absent default file as empty, unset or empty alike", async () => {
    expect((await load()).status).toEqual({ state: "empty" });
    process.env.SEED_CONFIG_PATH = "";
    expect((await load()).status).toEqual({ state: "empty" });
    expect(callsOf(warn, NOT_FOUND)).toEqual([
      [NOT_FOUND, { route: "seed/sources/file", path: DEFAULT_SEED_CONFIG_PATH }],
    ]);
  });

  it("refuses a config the schema refuses, naming the file", async () => {
    const file = path.join(FIXTURES, "invalid-config.yaml");
    process.env.SEED_CONFIG_PATH = file;

    const error = await sourceErrorOf(() => load());

    expect(error.code).toBe("invalid");
    expect(error.message.startsWith(`Invalid seed config at ${file}: `)).toBe(true);
  });

  it("refuses malformed JSON with the parse message", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "malformed-config.json");

    const error = await sourceErrorOf(() => load());

    expect(error.code).toBe("unparseable");
    expect(error.message).toMatch(/^Failed to parse seed config at /);
  });

  it("says where a YAML file fails to parse without quoting the file", async () => {
    const file = path.join(FIXTURES, "malformed-secret-config.yaml");
    process.env.SEED_CONFIG_PATH = file;

    const error = await sourceErrorOf(() => load());

    expect(error.message).toBe(`Failed to parse seed config at ${file}: BAD_SCALAR_START at line 8, column 15`);
    expect((error.cause as Error).message).toContain("CanaryPlaintextPassword");
  });

  it("says a YAML file fails to load without quoting an alias it names", async () => {
    const file = path.join(FIXTURES, "malformed-alias-config.yaml");
    process.env.SEED_CONFIG_PATH = file;

    const error = await sourceErrorOf(() => load());

    expect(error.message).toBe(`Failed to parse seed config at ${file}: the file is not valid YAML`);
    expect((error.cause as Error).message).toContain("CanaryAliasPassword");
  });

  it("says a JSON file fails to parse without quoting the file", async () => {
    const file = path.join(FIXTURES, "malformed-secret-config.json");
    process.env.SEED_CONFIG_PATH = file;

    const error = await sourceErrorOf(() => load());

    expect(error.message).toBe(`Failed to parse seed config at ${file}: the file is not valid JSON`);
    expect((error.cause as Error).message).toContain("CanaryPlaintextPassword");
  });

  it("refuses a read error other than a missing file as unreadable, keeping the cause", async () => {
    // Reading a directory fails with EISDIR, which must not pass for a missing file.
    process.env.SEED_CONFIG_PATH = FIXTURES;

    const error = await sourceErrorOf(() => load());

    expect(error.code).toBe("unreadable");
    expect(error.message).toBe(`Cannot read seed config at ${FIXTURES}: EISDIR`);
    expect((error.cause as NodeJS.ErrnoException).code).toBe("EISDIR");
  });

  it("names a read error that carries no code by its name, never as undefined", async () => {
    process.env.SEED_CONFIG_PATH = "/seed/no-code.yaml";
    const cause = new TypeError("no code on this error");
    const readFile = spyOn(fsPromises, "readFile").mockRejectedValueOnce(cause);

    try {
      const error = await sourceErrorOf(() => load());

      expect(error.code).toBe("unreadable");
      expect(error.message).toBe("Cannot read seed config at /seed/no-code.yaml: TypeError");
      expect(error.cause).toBe(cause);
    } finally {
      readFile.mockRestore();
    }
  });

  describe("missing file warning", () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), "seed-file-source-missing-"));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("logs a missing file once however often it is read", async () => {
      const file = path.join(dir, "seed-connections.yaml");
      process.env.SEED_CONFIG_PATH = file;

      await load();
      await load();
      await load();

      expect(callsOf(warn, NOT_FOUND)).toEqual([[NOT_FOUND, { route: "seed/sources/file", path: file }]]);
    });

    it("logs each missing path once", async () => {
      const first = path.join(dir, "first.yaml");
      const second = path.join(dir, "second.yaml");

      for (const file of [first, second, first, second]) {
        process.env.SEED_CONFIG_PATH = file;
        // oxlint-disable-next-line no-await-in-loop -- the reads are the sequence under test.
        await load();
      }

      expect(callsOf(warn, NOT_FOUND).map((call) => (call[1] as { path: string }).path)).toEqual([first, second]);
    });

    it("logs again after the file appears and disappears", async () => {
      const file = path.join(dir, "seed-connections.yaml");
      process.env.SEED_CONFIG_PATH = file;

      expect((await load()).status).toEqual({ state: "missing" });
      expect(callsOf(warn, NOT_FOUND)).toHaveLength(1);

      copyFileSync(path.join(FIXTURES, "valid-config.yaml"), file);
      expect((await load()).status).toEqual({ state: "ok" });
      expect(callsOf(warn, NOT_FOUND)).toHaveLength(1);

      unlinkSync(file);
      await load();
      await load();
      expect(callsOf(warn, NOT_FOUND)).toHaveLength(2);
    });

    it("logs again after resetFileSourceState", async () => {
      process.env.SEED_CONFIG_PATH = path.join(dir, "seed-connections.yaml");

      await load();
      resetFileSourceState();
      await load();

      expect(callsOf(warn, NOT_FOUND)).toHaveLength(2);
    });
  });

  describe("loaded config log deduplication", () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), "seed-file-source-loaded-"));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("logs an unchanged file once across repeated loads", async () => {
      const file = path.join(dir, "seed-connections.yaml");
      copyFileSync(path.join(FIXTURES, "valid-config.yaml"), file);
      process.env.SEED_CONFIG_PATH = file;

      await load();
      await load();
      await load();

      expect(callsOf(info, LOADED)).toEqual([
        [LOADED, { route: "seed/sources/file", connectionCount: 4, unavailableCount: 0 }],
      ]);
    });

    it("logs an unchanged reload at DEBUG, with the same fields", async () => {
      process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.yaml");

      await load();
      await load();
      await load();

      expect(callsOf(debug, LOADED)).toEqual([
        [LOADED, { route: "seed/sources/file", connectionCount: 4, unavailableCount: 0 }],
        [LOADED, { route: "seed/sources/file", connectionCount: 4, unavailableCount: 0 }],
      ]);
    });

    it("logs again when the same file is read in the other mode", async () => {
      process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.yaml");

      await load(false);
      await load(true);

      expect(callsOf(info, LOADED)).toHaveLength(2);
    });

    it("logs again when the same content comes back after a file that does not parse", async () => {
      const file = path.join(dir, "seed-connections.yaml");
      copyFileSync(path.join(FIXTURES, "valid-config.yaml"), file);
      process.env.SEED_CONFIG_PATH = file;

      await load();
      writeFileSync(file, "connections: [unclosed");
      expect((await sourceErrorOf(() => load())).code).toBe("unparseable");
      copyFileSync(path.join(FIXTURES, "valid-config.yaml"), file);
      await load();

      expect(callsOf(info, LOADED)).toHaveLength(2);
    });

    it("logs again when the file content changes even if counts stay equal", async () => {
      const file = path.join(dir, "seed-connections.json");
      process.env.SEED_CONFIG_PATH = file;
      writeFileSync(
        file,
        JSON.stringify({
          version: "1",
          connections: [{ id: "pg-one", name: "PG One", type: "postgres", host: "db1", roles: ["admin"] }],
        }),
      );

      await load();
      await load();
      expect(callsOf(info, LOADED)).toHaveLength(1);

      writeFileSync(
        file,
        JSON.stringify({
          version: "1",
          connections: [{ id: "pg-two", name: "PG Two", type: "postgres", host: "db2", roles: ["admin"] }],
        }),
      );

      await load();
      expect(callsOf(info, LOADED)).toHaveLength(2);
    });

    it("logs the new counts when a change adds a connection", async () => {
      const file = path.join(dir, "seed-connections.json");
      process.env.SEED_CONFIG_PATH = file;
      writeFileSync(
        file,
        JSON.stringify({
          version: "1",
          connections: [{ id: "pg-one", name: "PG One", type: "postgres", host: "db1", roles: ["admin"] }],
        }),
      );

      await load();

      writeFileSync(
        file,
        JSON.stringify({
          version: "1",
          connections: [
            { id: "pg-one", name: "PG One", type: "postgres", host: "db1", roles: ["admin"] },
            { id: "pg-two", name: "PG Two", type: "postgres", host: "db2", roles: ["admin"] },
          ],
        }),
      );

      await load();
      expect(callsOf(info, LOADED)).toEqual([
        [LOADED, { route: "seed/sources/file", connectionCount: 1, unavailableCount: 0 }],
        [LOADED, { route: "seed/sources/file", connectionCount: 2, unavailableCount: 0 }],
      ]);
    });

    it("logs again after resetFileSourceState", async () => {
      process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.yaml");

      await load();
      resetFileSourceState();
      await load();

      expect(callsOf(info, LOADED)).toHaveLength(2);
    });

    it("logs again after the file disappears and reappears unchanged", async () => {
      const file = path.join(dir, "seed-connections.yaml");
      copyFileSync(path.join(FIXTURES, "valid-config.yaml"), file);
      process.env.SEED_CONFIG_PATH = file;

      await load();
      expect(callsOf(info, LOADED)).toHaveLength(1);

      unlinkSync(file);
      await load();

      copyFileSync(path.join(FIXTURES, "valid-config.yaml"), file);
      await load();
      expect(callsOf(info, LOADED)).toHaveLength(2);
    });
  });
});
