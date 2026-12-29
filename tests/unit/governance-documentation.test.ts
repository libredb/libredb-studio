/**
 * Drift guards for `docs/GOVERNANCE.md`, the public half of governance contract v1
 * (docs/GOVERNANCE.md#conformance-files).
 *
 * The manifest is what a control plane's tests read; the document is what its engineers read. A name the manifest
 * publishes and the document never mentions is a part of the contract nobody explained, so every object, setting
 * key, code, heartbeat shape and conformance file the manifest lists must appear in the document. The document is
 * also written for any governance source, so it never names one particular product.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CONTROL_KINDS, NOT_GOVERNABLE_REASONS } from "@/lib/governance/engine-catalog";

const ROOT = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");

const DOC = read("docs/GOVERNANCE.md");

interface Manifest {
  schema: string;
  conformanceFiles: string[];
  objects: { name: string }[];
  settings: { key: string }[];
  statements: { id: string }[];
  codes: { skip: string[]; envelope: string[]; api: { code: string }[] };
  listenerStates: string[];
  heartbeat: Record<string, unknown>;
  readiness: { examples: { status: string }[] };
  definitionAllowlist: { path: string }[];
  plaintext: { keys: string[] };
  engines: Record<string, unknown>[];
}
const MANIFEST = JSON.parse(read("tests/fixtures/governance/contract-v1.json")) as Manifest;

const named = (name: string): boolean => DOC.includes(`\`${name}\``);

describe("docs/GOVERNANCE.md", () => {
  test("docs/GOVERNANCE.md names every manifest object, setting key, skip code, heartbeat shape and conformance file and never names libredb-platform", () => {
    const missing = [
      ...MANIFEST.objects.map((object) => `${MANIFEST.schema}.${object.name}`).filter((name) => !DOC.includes(name)),
      ...MANIFEST.settings.map((setting) => setting.key).filter((key) => !named(key)),
      ...MANIFEST.codes.skip.filter((code) => !named(code)),
      ...Object.keys(MANIFEST.heartbeat).filter((shape) => !named(shape)),
      ...MANIFEST.conformanceFiles.filter((file) => !named(file)),
    ];
    expect(missing).toEqual([]);
    // Non-vacuity: eleven objects, eight keys, nine codes, three shapes and three files.
    expect(
      MANIFEST.objects.length +
        MANIFEST.settings.length +
        MANIFEST.codes.skip.length +
        Object.keys(MANIFEST.heartbeat).length +
        MANIFEST.conformanceFiles.length,
    ).toBe(34);
    // The control plane's database role is `libredb_platform`, a fixed name of the contract; the product is not named.
    expect(DOC).not.toMatch(/libredb[- ]platform/i);
  });

  test("it names every envelope code, API code, listener state, readiness status and definition key", () => {
    const missing = [
      ...MANIFEST.codes.envelope.filter((code) => !named(code)),
      ...MANIFEST.codes.api.map((entry) => entry.code).filter((code) => !named(code)),
      ...MANIFEST.listenerStates.filter((state) => !named(state)),
      ...MANIFEST.readiness.examples.map((example) => example.status).filter((status) => !named(status)),
      ...MANIFEST.definitionAllowlist.map((entry) => entry.path).filter((key) => !named(key)),
      ...MANIFEST.plaintext.keys.filter((key) => !named(key)),
    ];
    expect(missing).toEqual([]);
  });

  test("it describes the engine catalog: every member of an entry and of a key, every control kind and every reason an engine is not governable", () => {
    expect(DOC).toContain("- [Engine catalog](#engine-catalog)");
    expect(DOC).toContain("\n## Engine catalog\n");
    // A key without rules, whichever engine is listed first: the test below reads the member `rules`.
    const definitionKey =
      MANIFEST.engines
        .flatMap((engine) => engine.definition as Record<string, unknown>[])
        .find((key) => !("rules" in key)) ?? {};
    const members = [
      "engines",
      ...Object.keys(MANIFEST.engines[0]),
      ...Object.keys(definitionKey),
      "key",
      "kind",
      "label",
      "choices",
      "default",
      "shownWhen",
    ];
    const missing = [
      ...members.filter((member) => !named(member)),
      ...CONTROL_KINDS.filter((kind) => !named(kind)),
      ...NOT_GOVERNABLE_REASONS.filter((reason) => !named(reason)),
    ];
    expect(missing).toEqual([]);
    // Non-vacuity: eight entry members, three of a definition key.
    expect(Object.keys(MANIFEST.engines[0])).toHaveLength(8);
    expect(Object.keys(definitionKey)).toEqual(["path", "domain", "control"]);
  });

  test("it describes every member and value of a key's rules the manifest publishes, and says a seed check is never published", () => {
    const names = new Set<string>();
    const collect = (value: unknown, key?: string): void => {
      if (Array.isArray(value)) for (const item of value) collect(item);
      else if (typeof value === "object" && value !== null) {
        for (const [member, inner] of Object.entries(value)) {
          names.add(member);
          collect(inner, member);
        }
      } else if (key === "required" || key === "form") names.add(String(value));
    };
    for (const engine of MANIFEST.engines) {
      for (const key of [...(engine.definition as object[]), ...(engine.credentials as object[])]) {
        if ("rules" in key) {
          names.add("rules");
          collect(key.rules);
        }
      }
    }
    // Non-vacuity: every member and value a rule takes appears in the bundled engines' rules.
    expect([...names].sort()).toEqual(
      [
        "rules",
        "required",
        "nonEmpty",
        "nonBlank",
        "format",
        "pattern",
        "flags",
        "length",
        "min",
        "max",
        "host",
        "form",
        "bare",
        "endpoint",
        "reading",
        "schemes",
        "scheme",
        "defaultPort",
        "forms",
      ].sort(),
    );
    expect([...names].filter((name) => !named(name))).toEqual([]);
    expect(DOC).toContain("seed check");
  });

  test("it speaks of a governance source and a control plane", () => {
    expect(DOC).toContain("governance source");
    expect(DOC).toContain("control plane");
  });
});
