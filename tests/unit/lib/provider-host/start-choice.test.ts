/**
 * Who decides the engines in use, over every combination of what a start reads: the variable, governance, the storage,
 * the newest version in the store and the installer. Each combination runs the two steps of the start, the read of the
 * store (src/lib/provider-install/newest-set.ts) and admission (src/lib/provider-host/boot.ts), and is held against a
 * second writing of the rule, so that no combination puts every engine in use without being named here.
 *
 * The packages are refused by their lock, so no start compiles the manifest schema; what is in use is decided before.
 */
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { forgetServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { admitProvidersAtBoot } from "@/lib/provider-host/boot";
import { engineChoice, forgetEngineChoice, inUse } from "@/lib/provider-host/engine-choice";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { newestSetAtBoot } from "@/lib/provider-install/newest-set";
import { choiceDocument, providerSetDigest } from "@/lib/provider-install/set";
import * as factory from "@/lib/storage/factory";
import type { ProviderSetVersion } from "@/lib/storage/types";
import {
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  writeArtifact,
  writeLock,
} from "../../../helpers/provider-artifacts";
import { steppedClock } from "../../../helpers/stepped-clock";

const ENGINES = ["acmechosen", "acmelisted", "acmeleft"] as const;
const [CHOSEN, LISTED, LEFT] = ENGINES;
const nameOf = (engine: string) => `@acme/provider-${engine}`;

const scratch = scratchDirectory("libredb-start-choice-");
const KEYS = [
  "LIBREDB_ENABLED_PROVIDERS",
  "GOVERNANCE_SOURCE",
  "STORAGE_PROVIDER",
  "LIBREDB_BUNDLED_PROVIDERS_DIR",
  "LIBREDB_PROVIDERS_DIR",
];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

const entries = ENGINES.map((engine) => {
  const pkg = { name: nameOf(engine), version: "1.0.0", engines: [engine] };
  const directory = writeArtifact(scratch, pkg);
  const locked = lockEntryOf(scratch, pkg);
  fs.appendFileSync(path.join(directory, "package.json"), " ");
  return locked;
});
writeLock(
  scratch,
  entries.toSorted((a, b) => (a.name < b.name ? -1 : 1)),
);

const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const FIRST = { schema: "libredb.provider-set/1", catalog: { version: "1.1.0", integrity: INTEGRITY }, packages: [] };
const version = (document: string, digest: string): ProviderSetVersion => ({
  version: 2,
  digest,
  author: "admin",
  action: "choose",
  subject: "x",
  createdAt: "t",
  document,
});
const choice = choiceDocument({
  catalog: null,
  packages: [],
  choice: [CHOSEN, LEFT].map((engine) => ({ package: nameOf(engine), inUse: engine === CHOSEN })),
});

/** What the store answers for each newest version; `unreadable` never answers. */
const NEWEST: Readonly<Record<string, () => Promise<ProviderSetVersion | null>>> = {
  none: async () => null,
  first: async () => version(JSON.stringify(FIRST), providerSetDigest(FIRST)),
  choice: async () => version(choice.document, choice.digest),
  refused: async () => version(choice.document, "0".repeat(64)),
  unreadable: () => new Promise(() => {}),
};

const VARIABLE = { set: LISTED, blank: "  ", unset: undefined } as const;
const combinations = Object.keys(VARIABLE).flatMap((variable) =>
  ["on", "off"].flatMap((governance) =>
    ["local", "sqlite", "libredb", "postgres"].flatMap((storage) =>
      Object.keys(NEWEST).flatMap((newest) =>
        [true, false].map((installer) => ({ variable, governance, storage, newest, installer })),
      ),
    ),
  ),
);

/** The rule written a second time, as a table: the source of each newest version where nothing decides before it. */
const OF_NEWEST: Readonly<Record<string, string>> = {
  none: "none",
  first: "none",
  choice: "stored",
  refused: "choice-unreadable",
  unreadable: "store-unreadable",
};

function expected({ variable, governance, storage, newest, installer }: (typeof combinations)[number]) {
  const before =
    variable === "set"
      ? "variable"
      : governance === "on"
        ? "governance"
        : storage === "local"
          ? "browser-storage"
          : null;
  const source = before ?? OF_NEWEST[newest];
  const narrowed: Readonly<Record<string, readonly string[]>> = { variable: [LISTED], stored: [CHOSEN] };
  return { source, inUse: narrowed[source as string] ?? [...ENGINES], asked: installer || before === null };
}

const clock = { current: steppedClock() };
const spies = [
  spyOn(logger, "warn").mockImplementation(() => {}),
  spyOn(logger, "error").mockImplementation(() => {}),
  spyOn(logger, "info").mockImplementation(() => {}),
];

beforeEach(() => {
  clock.current = steppedClock();
});

afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  forgetServerCatalog();
  forgetEngineChoice();
  forgetProvidersDirectory();
  removeScratch(scratch);
});

describe("the source of the engines in use", () => {
  test("is the rule's for every combination, and every engine is in use only where the rule says so", async () => {
    expect(combinations).toHaveLength(3 * 2 * 4 * 5 * 2);
    for (const facts of combinations) {
      forgetServerCatalog();
      forgetEngineChoice();
      forgetProvidersDirectory();
      for (const key of KEYS) delete process.env[key];
      const listed = VARIABLE[facts.variable as keyof typeof VARIABLE];
      if (listed !== undefined) process.env.LIBREDB_ENABLED_PROVIDERS = listed;
      if (facts.governance === "on") process.env.GOVERNANCE_SOURCE = "postgres";
      process.env.STORAGE_PROVIDER = facts.storage;
      process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = scratch;
      let asked = 0;
      const store = spyOn(factory, "getStorageProvider").mockImplementation(async () => {
        asked += 1;
        return { readDesiredProviderSet: NEWEST[facts.newest] } as never;
      });
      const timers = clock.current.asTimers();
      try {
        // oxlint-disable-next-line no-await-in-loop -- one start after the other, each over its own environment.
        const newest = await clock.current.until(newestSetAtBoot(facts.installer));
        // oxlint-disable-next-line no-await-in-loop -- as above.
        expect(await admitProvidersAtBoot([], newest)).toBe(true);
      } finally {
        timers.restore();
        store.mockRestore();
      }
      const decided = engineChoice();
      const found = {
        source: decided?.source,
        inUse: decided === null ? [] : ENGINES.filter((engine) => inUse(decided, engine)),
        asked: asked > 0,
      };
      expect({ facts, ...found }).toEqual({ facts, ...expected(facts) } as never);
    }
  });
});
