/**
 * The agent composer (src/lib/db/declared-agent-compose.ts): the one module that composes an engine's agent segment a
 * declaration may leave out, its statement language, its overlay and the overlay's dialect, each at its none where the
 * declaration leaves it out. Each default is read from the SDK's table of absent readings (`absentReading`), never
 * written here, so the test reads the defaults from the same table.
 */
import { describe, expect, test } from "bun:test";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";
import { composeAgent } from "@/lib/db/declared-agent-compose";

type AuthoredAgent = EngineDeclaration["agent"];

describe("composeAgent", () => {
  test("an engine that states no agent, one that states no overlay and one whose overlay states no dialect compose no language, no overlay and no dialect", () => {
    const planning = { relations: false, rules: ["Read one table per statement."] };

    expect(composeAgent(undefined)).toEqual({
      statementLanguage: absentReading("engines[].agent.statementLanguage"),
      overlay: absentReading("engines[].agent.overlay"),
    });
    expect(composeAgent({ statementLanguage: "acmeread" } as AuthoredAgent)).toEqual({
      statementLanguage: "acmeread",
      overlay: absentReading("engines[].agent.overlay"),
    });
    expect(composeAgent({ statementLanguage: "acmeread", overlay: { planning } } as AuthoredAgent)).toEqual({
      statementLanguage: "acmeread",
      overlay: { dialect: absentReading("engines[].agent.overlay.dialect"), planning },
    });
    expect(absentReading("engines[].agent.statementLanguage")).toBeNull();
    expect(absentReading("engines[].agent.overlay")).toBeNull();
    expect(absentReading("engines[].agent.overlay.dialect")).toBeNull();
  });

  test("a stated dialect and planning are carried as the declaration states them", () => {
    const dialect = {
      catalogRead: null,
      catalogCapture: null,
    } as unknown as NonNullable<NonNullable<AuthoredAgent>["overlay"]>["dialect"];
    const composed = composeAgent({ statementLanguage: "sql", overlay: { dialect } } as AuthoredAgent);

    expect(composed.statementLanguage).toBe("sql");
    expect(composed.overlay?.dialect).toBe(dialect);
    expect(composed.overlay === null ? null : Object.hasOwn(composed.overlay, "planning")).toBe(false);
  });
});
