/**
 * RabbitMQ's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are read from Studio's tree at the parent of the move
 * (a2b360bb6): the labels from `legacy-capabilities.json` (the legacy `RabbitMQProvider.getLabels()`), the
 * `RabbitMQIcon` component's four shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG`
 * row's colour, `text-hue-lime-alt` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the
 * icon and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `RabbitMQIcon` at a2b360bb6: two queued messages and an arrow leaving them. */
const LEGACY_ICON = {
  shapes: [
    { rect: { x: 2.5, y: 8, width: 4, height: 8, rx: 1 } },
    { rect: { x: 9, y: 8, width: 4, height: 8, rx: 1 } },
    { path: { d: "M15.5 12h6" } },
    { path: { d: "m19 9.5 2.5 2.5-2.5 2.5" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as {
      id: string;
      presentation?: unknown;
      statementLanguageData: { agent: { text: { writtenIn: string } } };
    }[];
    expect(engine?.id).toBe("rabbitmq");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states; it is
    // no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(engine?.statementLanguageData.agent.text.writtenIn).toBe(statementLanguage);
    // The legacy row's class, `text-hue-lime-alt`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-lime-alt" });
  });
});

describe("RABBITMQ_LABELS", () => {
  const labels = (manifestJson.engines[0] as { presentation: { labels: Record<string, string> } }).presentation.labels;

  test("names a stream and a message, and reads 'Read Last Chunk' on a click", () => {
    expect(labels).toMatchObject({
      entityName: "Stream",
      entityNamePlural: "Streams",
      rowName: "Message",
      rowNamePlural: "Messages",
      selectAction: "Read Last Chunk",
      generateAction: "Generate Read Request",
      searchPlaceholder: "Search streams, queues and exchanges...",
    });
    // No sentence for an empty Queries or Sessions panel: neither is offered, so nothing would draw one.
    expect(labels.slowQueriesEmptyState).toBeUndefined();
    expect(labels.sessionsEmptyState).toBeUndefined();
  });

  test("never says RMQ", () => {
    expect(JSON.stringify(labels)).not.toContain("RMQ");
  });
});
