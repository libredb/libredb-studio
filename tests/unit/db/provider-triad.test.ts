/**
 * Every shipped type-id keeps its provider triad (CLAUDE.md, the provider triad under "Rules & patterns"): its code,
 * its doc and its integration test, in exactly one layout, the legacy one or a workspace package
 * `packages/provider-<type-id>/`, plus its agent leg when its granted statement language is non-null.
 *
 * `tests/helpers/provider-layout.ts` says where each leg is and why each refusal exists; this test runs it over the
 * whole type-id list, the shipped type-ids and every engine a provider package of the repository declares, so a
 * provider that lands without its doc or integration test, or a move that leaves a legacy leg behind, fails here by
 * name.
 */
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import type { DatabaseType } from "@/lib/types";
import { providerPackageDirectories } from "../../../scripts/workspace-packages.mjs";
import { REPOSITORY_ROOT } from "../../helpers/planted-package";
import { providerTriad, providerTriadViolations } from "../../helpers/provider-layout";

/**
 * The engine ids every provider package of the repository declares in its manifest, in directory order. Each is read
 * as a `DatabaseType`: the published union keeps a moved engine's id until the one release.
 */
function packageEngineIds(): DatabaseType[] {
  return providerPackageDirectories(REPOSITORY_ROOT).flatMap((directory: string) => {
    const manifest = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, ...directory.split("/"), "libredb-provider.json"), "utf8"),
    ) as { readonly engines: readonly { readonly id: string }[] };
    return manifest.engines.map((engine) => engine.id as DatabaseType);
  });
}

const TYPE_IDS: readonly DatabaseType[] = [...SHIPPED_DATABASE_TYPES, ...packageEngineIds()];

test("every shipped type-id has its code, doc and integration test in exactly one layout, and its agent leg when it speaks a statement language", () => {
  expect(providerTriadViolations(REPOSITORY_ROOT, TYPE_IDS)).toEqual([]);
});

test("the triad resolves every shipped type-id", () => {
  const triads = TYPE_IDS.map((type) => providerTriad(REPOSITORY_ROOT, type));

  expect(SHIPPED_DATABASE_TYPES.length).toBeGreaterThan(0);
  expect(triads.map((triad) => triad.type)).toEqual([...TYPE_IDS]);
  for (const triad of triads) expect(["legacy", "package"]).toContain(triad.layout);
});

test("Kafka lives in the package layout, and a type-id with a legacy agent leg is still refused there", () => {
  expect(SHIPPED_DATABASE_TYPES).not.toContain("kafka");
  expect(packageEngineIds()).toContain("kafka");
  expect(providerTriad(REPOSITORY_ROOT, "kafka")).toMatchObject({ type: "kafka", layout: "package", agent: null });

  // Every type-id that keeps an agent leg in core is in the legacy layout, and every package keeps none.
  for (const triad of TYPE_IDS.map((type) => providerTriad(REPOSITORY_ROOT, type))) {
    if (triad.agent !== null)
      expect({ type: triad.type, layout: triad.layout }).toEqual({ type: triad.type, layout: "legacy" });
    if (triad.layout === "package")
      expect({ type: triad.type, agent: triad.agent }).toEqual({ type: triad.type, agent: null });
  }
});

test("a type-id whose statement language is declared as data has no agent leg files, and one whose language is a module of Studio's keeps its leg", () => {
  const declared = (type: string) =>
    JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "engine-declarations", `${type}.json`), "utf8"),
    ).statementLanguageData;

  // A census pin: MQTT's is the one bundled declaration that states its language as data, since Kafka moved into its
  // package, whose manifest states it.
  expect(SHIPPED_DATABASE_TYPES.filter((type) => declared(type) !== null)).toEqual(["mqtt"]);
  // Redis's rediscli is still a module of Studio's: its overlay and its language's client overlays stay.
  expect(declared("redis")).toBeNull();
  const redis = providerTriad(REPOSITORY_ROOT, "redis").agent;
  expect(redis).not.toBeNull();
  for (const leg of [redis?.overlay, redis?.client]) expect(existsSync(leg ?? "")).toBe(true);
});

test("mqtt states its statement language as data, and keeps no agent leg", () => {
  const declaration = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "engine-declarations", "mqtt.json"), "utf8"),
  );

  expect(declaration.statementLanguageData?.name).toBe("mqttread");
  expect(providerTriad(REPOSITORY_ROOT, "mqtt")).toMatchObject({ type: "mqtt", layout: "legacy", agent: null });
  // The leg the module language kept is gone: its overlay and its language's client overlays.
  const languageDirectory = path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "mqttread");
  for (const leg of ["mqtt.ts", "client.ts"]) {
    expect(existsSync(path.join(languageDirectory, "engines", leg))).toBe(false);
  }
});
