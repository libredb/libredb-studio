/**
 * Facts SQLite's record states, read through the readers core composes from its declaration and register row: the
 * local file it opens and the connection string that names it, the single-writer handle and the one-session reason it
 * names neither of, and the sentence it refuses an SSH tunnel with. Each was an expectation of a shared factory or
 * file-admission test that used SQLite as its legacy engine.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { servedEngineRecord } from "@/lib/db/server-catalog";

describe("SQLite's factory facts", () => {
  test("SQLite's record grants a local file and accepts a connection string that names it", () => {
    expect(legacyEngineGrants("sqlite").opensLocalFile).toBe(true);
    expect(servedEngineRecord("sqlite").connection.connectionStringAccepted).toBe(true);
  });

  test("SQLite's record keeps no single-writer file and names no one-session reason", () => {
    const grants = legacyEngineGrants("sqlite");
    expect(grants.singleWriterFile).toBe(false);
    expect(grants.servesOneSession).toBeNull();
  });

  test("SQLite's record refuses an SSH tunnel with its sentence", () => {
    expect(legacyEngineGrants("sqlite").sshTunnel).toBe(
      "SQLite opens a file on the Studio server, so there is no address for an SSH tunnel to forward to. Turn the tunnel off: edit the connection and save it again.",
    );
  });
});
