// What a person who upgrades from the published 0.4.1 already holds: for each engine 0.4.1's channel enabled, the
// libredb.connections entry and the SecretStorage items its own Add Connection stored, and the connection it sent at
// open, frozen in test/fixtures/stored-entries-0.4.1.json from the vscode-extension-0.4.1 tag's source (its `source`
// member names the tag, the commit and the generating command). This version reads them as is: no migration rewrites
// a stored entry or a secret, so each one must load, pass the open check against its engine's current form, and join
// with its secrets into the connection 0.4.1 sent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { channelEnabledEngines } from "../../../src/backend/channel";
import { engineForm } from "../../../src/backend/engine-catalog";
import {
  classesOf,
  openRefusal,
  type ProfileEntry,
  readProfiles,
  toWireConnection,
} from "../../../src/host/connections/profile";
import { secretKey } from "../../../src/host/connections/secret-keys";
import type { EngineForm, WireConnection } from "../../../src/protocol";
import { publishedPackageCatalog } from "../../fakes/package-catalog";

interface StoredEntry {
  /** The engine's type id. */
  readonly type: string;
  /** The libredb.connections entry 0.4.1 wrote. */
  readonly entry: Record<string, unknown> & { id: string; secretFields?: string[] };
  /** The SecretStorage items 0.4.1 stored, by key. */
  readonly secrets: Readonly<Record<string, string>>;
  /** The connection 0.4.1 sent at open: its join of the entry and the secrets. */
  readonly sent: WireConnection;
}

const FIXTURE = join(__dirname, "..", "..", "fixtures", "stored-entries-0.4.1.json");
const { source, entries } = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  source: { tag: string; commit: string; command: string };
  entries: StoredEntry[];
};
const { engines } = publishedPackageCatalog();

/** The entry as this version loads it; throws with the reason where it loads as invalid. */
function loaded(stored: StoredEntry): ProfileEntry {
  const [item] = readProfiles([stored.entry]);
  if (item.kind !== "valid") throw new Error(`${stored.type}: ${item.reason}`);
  return item.entry;
}

/** The secrets an entry's paths read back from SecretStorage, as the connection store reads them: one key per path. */
function readBack(stored: StoredEntry): Record<string, string> {
  const { id, secretFields = [] } = stored.entry;
  return Object.fromEntries(
    secretFields.map((path) => {
      const key = secretKey(id, path);
      assert.ok(Object.hasOwn(stored.secrets, key), `${stored.type}: no stored secret under ${key}`);
      return [path, stored.secrets[key]];
    }),
  );
}

describe("the entries 0.4.1 stored", () => {
  it("come from the vscode-extension-0.4.1 tag, one per engine its channel enabled", () => {
    assert.equal(source.tag, "vscode-extension-0.4.1");
    assert.match(source.commit, /^[0-9a-f]{40}$/);
    assert.ok(source.command.includes(source.commit));
    // 0.4.1 enabled the 42 external engines less Oracle, DuckDB and Db2.
    assert.equal(entries.length, 39);
    assert.equal(new Set(entries.map(({ type }) => type)).size, entries.length);
  });

  it("name only engines this version's channel enables", () => {
    const enabled = new Set(channelEnabledEngines(engines));
    assert.deepEqual(
      entries.map(({ type }) => type).filter((type) => !enabled.has(type)),
      [],
    );
  });

  it("load as valid entries, unchanged", () => {
    const items = readProfiles(entries.map(({ entry }) => entry));
    entries.forEach(({ type, entry }, index) => {
      assert.deepEqual(items[index], { kind: "valid", entry }, type);
    });
  });

  it("keep every secret under connection/<id>/<path>, one for each path the entry lists", () => {
    for (const stored of entries) {
      const { id, secretFields = [] } = stored.entry;
      assert.deepEqual(
        Object.keys(stored.secrets).sort(),
        secretFields.map((path) => `connection/${id}/${path}`).sort(),
        stored.type,
      );
    }
  });

  for (const stored of entries) {
    describe(stored.type, () => {
      const form = (): EngineForm => {
        const record = engines.get(stored.type);
        if (record === undefined) throw new Error(`${stored.type} is not served`);
        return engineForm(record);
      };

      it("passes the open check against its engine's current form", () => {
        assert.equal(openRefusal(loaded(stored), form()), undefined);
      });

      it("joins with its stored secrets into the connection 0.4.1 sent", () => {
        assert.deepEqual(toWireConnection(loaded(stored), readBack(stored), classesOf(form())), stored.sent);
      });
    });
  }
});
