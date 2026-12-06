import assert from "node:assert/strict";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { type BackendFactory, createHandlers } from "../../../src/backend/handlers";
import { TEST_PASSWORD } from "../../fakes/credentials";
import {
  committedPackageCatalogWith,
  PACKAGE_ENGINE,
  PACKAGE_FORM,
  plantedPackageCatalog,
} from "../../fakes/package-catalog";

const unused = async (): Promise<never> => {
  throw new Error("connection/parse touches no factory function");
};
const FACTORY = {
  getOrCreateProvider: unused,
  removeProvider: unused,
  clearProviderCache: unused,
  enabledProviderTypes: () => ["postgres", "mssql", "mysql", "mongodb"],
  testConnection: unused,
} as unknown as BackendFactory;
const RUNTIME = {
  versions: { ...process.versions, node: "24.21.0" },
  platform: "linux",
  arch: "x64",
  nodeFloor: ">=24.0.0",
};
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const answerOf = (text: string) => json(createHandlers(FACTORY, RUNTIME).parsePastedConnection({ text }));

describe("connection/parse", () => {
  // PostgreSQL's paste is read by its provider package's reader: the committed manifest's claims choose the engine, and
  // the reader, a stand-in here since no package code is imported (packages/provider-postgres holds its own cases), is
  // handed the claimed text in this process.
  it("hands a committed package engine's claimed paste to its reader, and answers the reading with its type's label", () => {
    const text = `  POSTGRESQL://app:${TEST_PASSWORD}@db.example:6543/shop?sslmode=require `;
    const handed: string[] = [];
    const pasteReader = (claimed: string) => {
      handed.push(claimed);
      return {
        outcome: "read",
        fields: { host: "db.example", port: "6543", user: "app", database: "shop", sslMode: "require" },
        notices: [],
        cautions: [],
      };
    };
    installServerCatalog(committedPackageCatalogWith({ postgres: { pasteReader } }, "provider-postgres"));
    try {
      assert.deepEqual(answerOf(text), {
        parsed: {
          type: "postgres",
          host: "db.example",
          port: "6543",
          user: "app",
          database: "shop",
          sslMode: "require",
        },
        label: "PostgreSQL",
      });
      assert.deepEqual(handed, [`postgresql://app:${TEST_PASSWORD}@db.example:6543/shop?sslmode=require`]);
    } finally {
      forgetServerCatalog();
    }
  });

  // No bundled reader refuses a paste since Snowflake's, the last, moved into its provider package, so the refusal's
  // label has no bundled subject (backlog PP392).

  it("answers no reading and no label for a text it cannot read", () => {
    assert.deepEqual(answerOf("hello"), { parsed: null, label: null });
  });

  it("reads a package engine's declared URL form, and answers the label of its served entry", () => {
    // The planted engine declares no TLS mode, so its one scheme leaves TLS alone; its form reads the user and the path.
    installServerCatalog(
      plantedPackageCatalog((engine) => {
        engine.connection.connectionString = {
          accepted: true,
          dialogOffersUri: false,
          scheme: PACKAGE_ENGINE,
          urlTls: null,
          paste: {
            reader: null,
            catchAll: false,
            formats: [`${PACKAGE_ENGINE}://`],
            urlForm: {
              schemes: [{ scheme: PACKAGE_ENGINE, defaultPort: PACKAGE_FORM.port, tls: null }],
              user: true,
              database: true,
              queryParameter: null,
            },
          },
          seedCheck: null,
        };
      }),
    );
    const pasted = TEST_PASSWORD;
    try {
      assert.deepEqual(answerOf(`${PACKAGE_ENGINE}://app:${pasted}@db.example:7001/shop`), {
        parsed: {
          type: PACKAGE_ENGINE,
          host: "db.example",
          port: "7001",
          user: "app",
          password: pasted,
          database: "shop",
        },
        label: PACKAGE_FORM.displayName,
      });
      assert.equal(answerOf(`${PACKAGE_ENGINE}://db.example/shop`).parsed.port, String(PACKAGE_FORM.port));
    } finally {
      forgetServerCatalog();
    }
  });
});
