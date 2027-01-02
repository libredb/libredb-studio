/** Answers of GET /api/admin/engines for the component tests of Admin, Engines. */
import type { EngineCopy, EngineOfRow, EngineRow, EnginesAnswer } from "@/lib/provider-install/engines-answer-types";

export const AT = "2027-01-02T10:00:00.000Z";

export function engineOfRow(id: string, extra: Partial<EngineOfRow> = {}): EngineOfRow {
  return { id, name: `${id.charAt(0).toUpperCase()}${id.slice(1)}`, products: [], inUse: true, ...extra };
}

/** The row of a package with the engine `id`, or with `engines`. */
export function engineRow(id: string, extra: Partial<EngineRow> = {}): EngineRow {
  return {
    package: `@x/${id}`,
    engines: [engineOfRow(id)],
    origin: "studio",
    state: "admitted",
    saved: null,
    proposed: false,
    samples: false,
    ...extra,
  };
}

/** A row that is not in use. */
export const unusedRow = (id: string, extra: Partial<EngineRow> = {}) =>
  engineRow(id, { engines: [engineOfRow(id, { inUse: false })], state: "not-in-use", ...extra });

export const copy = (name: string, extra: Partial<EngineCopy> = {}): EngineCopy => ({
  name,
  version: null,
  waits: false,
  problem: null,
  seenAt: AT,
  ...extra,
});

/** A server where nobody chose, every engine in use, with `rows`. */
export function enginesAnswer(rows: readonly EngineRow[], extra: Partial<EnginesAnswer> = {}): EnginesAnswer {
  return {
    access: { writable: true },
    running: { source: "none", version: null },
    newest: 0,
    saved: null,
    rows,
    absent: [],
    unknownNames: [],
    refusedNames: [],
    connections: { stored: [], unreadable: [], seeded: [], unreadableSources: [] },
    copies: [copy("studio-0")],
    history: [],
    generatedSecrets: null,
    ...extra,
  };
}

export const savedVersion = (version: number, author = "ann@example.com") => ({
  newest: version,
  saved: { version, author, createdAt: AT },
});

/** `count` stored connections of `engine`, of `owner`. */
export const storedConnections = (engine: string, count: number, owner = "ann@example.com") =>
  Array.from({ length: count }, (_, index) => ({
    owner,
    id: `${engine}-${index}`,
    name: `${engine} ${index + 1}`,
    engine,
  }));
