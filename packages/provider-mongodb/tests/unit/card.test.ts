/**
 * mongo's recommendation card as the manifest states it (`statementLanguageData.agent.card`), the collection index card
 * the plan reading's workflow offers, and the package's check of it (`mongoIndexCardCheck`), held by the SDK kit's
 * `checkAgentCard`, which reads the card's values and calls the check as Studio's host does. The card is the legacy
 * mongo agent leg's document-index card (src/lib/agent/languages/mongo/definitions.ts at 99045ca7a) with its keys and
 * options written as their JSON text, since a card's fields are text; it records a new change word, collection-index,
 * so a stored document-index card, whose keys are an object no text field reads, is never read as this card.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { checkAgentCard } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";

const manifest = manifestJson as unknown as ProviderManifest;
const card = manifest.engines[0]?.statementLanguageData?.agent?.card;

const check = (candidate: unknown) => checkAgentCard(record, { engine: "mongodb", candidate });

/** The declared refusal of `code`, with the sentence the card states for it. */
function refusalOf(code: string, field: string) {
  const declared = card?.checkRefusals.answered.find((refusal) => refusal.code === code);
  if (declared === undefined) throw new Error(`the card declares no refusal ${code}`);
  return { refusal: declared, field };
}

describe("the collection index card", () => {
  test("the index card is checked field by field", () => {
    expect(card).toMatchObject({ change: "collection-index", reading: "plan", check: "mongoIndexCardCheck" });
    const keys = JSON.stringify({ status: 1, created_at: -1 });
    expect(check({ collection: "orders", keys })).toEqual({ kind: "checked", check: { accepted: true } });
    expect(check({ collection: "orders", keys: '{"body": "text"}', options: '{"name": "body_text"}' })).toEqual({
      kind: "checked",
      check: { accepted: true },
    });
    // A keys text that is no keys document, and an options text that names key, are each refused at their field.
    for (const [candidate, refusals] of [
      [{ collection: "orders", keys: "status" }, [refusalOf("not-index-keys", "keys")]],
      [{ collection: "orders", keys: "{}" }, [refusalOf("not-index-keys", "keys")]],
      [{ collection: "orders", keys: '{"status": true}' }, [refusalOf("not-index-keys", "keys")]],
      [{ collection: "orders", keys: '["status"]' }, [refusalOf("not-index-keys", "keys")]],
      [{ collection: "orders", keys, options: '{"key": {"other": 1}}' }, [refusalOf("not-index-options", "options")]],
      [
        { collection: "orders", keys: "1", options: "unique" },
        [refusalOf("not-index-keys", "keys"), refusalOf("not-index-options", "options")],
      ],
    ] as const) {
      expect(check(candidate), JSON.stringify(candidate)).toEqual({
        kind: "checked",
        check: { accepted: false, refusals },
      });
    }
  });
});
