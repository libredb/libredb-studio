/**
 * The MQTT provider's object kind and a topic's source document (`docs/mqtt.md`, "The calls" and "Sources").
 *
 * ONE KIND, `topic`, ENUMERATED BY THE KEY BROWSER. Declaring it is what lets a topic's row open its payload in
 * a Source tab instead of a generated read, and it is also what keeps the kind out of the Objects tree, out of
 * inventory and search, and out of the agent's grounding walk, all of which are directions we want.
 *
 * The package offers no tree: the Keys panel is the only surface that enumerates topics, and a broker publishes no
 * count of them. Studio holds every source request to the object model the manifest states before it calls the
 * package, so a kind the model does not state never reaches `mqttSourceDocument`.
 */
import type { ObjectSourceDocument } from "@libredb/provider-sdk/calls";
import type { ComposedObjectKind } from "@libredb/provider-sdk/manifest";
import type { MqttTopicRow } from "./session";

/** The one kind, with the members of the manifest's object kind that say how it is served. */
export type MqttObjectKind = Pick<
  ComposedObjectKind,
  "id" | "role" | "label" | "labelPlural" | "enumeratedBy" | "hasSource" | "sourceLanguage"
>;

/**
 * The one kind this provider declares; the manifest's `objects.objectKinds` states it.
 *
 * `hasSource` with a `sourceLanguage` of `json`: a payload is bytes, and most of what a broker carries is JSON,
 * so the editor renders it as JSON and leaves anything else as the text it is. `acceptsSourceEdits` is absent,
 * which is what keeps the Source tab read-only.
 */
export const MQTT_OBJECT_KINDS: readonly MqttObjectKind[] = Object.freeze([
  {
    id: "topic",
    role: "config",
    label: "Topic",
    labelPlural: "Topics",
    enumeratedBy: "key-browser",
    hasSource: true,
    sourceLanguage: "json",
  },
] as const);

/**
 * The engine's statement for a last message on `topic` of `bytes` bytes that holds no text to show: an empty payload,
 * a payload the read did not keep (its packet carried no byte array), or one of only blank characters.
 */
function blankPayloadSentence(topic: string, bytes: number, kept: boolean): string {
  let held = "only blank characters";
  if (bytes === 0) held = "an empty payload";
  else if (!kept) held = "a payload this read did not keep";
  return `The last message on "${topic}" carried ${held} (${bytes} bytes).`;
}

/**
 * A topic's payload as the Source tab shows it, or the broker's own reason there is none.
 *
 * `form` is always `partial` and `origin` is `stored`: this is the last message the broker sent on that topic,
 * which is not the topic's history and not a guarantee that another is not already on its way.
 *
 * A payload of 0 bytes (a broker delivers a live publish with an empty payload as a message), one the read did not
 * keep, or one that decodes to only blank characters has no text to show, and a source part is never empty (docs/providers/CONTRACT.md, clause
 * C-115): the payload part is then the engine's statement of what the read saw, naming the topic and the byte count,
 * and the Metadata part is unchanged.
 */
export function mqttSourceDocument(
  path: readonly string[],
  kind: string,
  row: MqttTopicRow | undefined,
): ObjectSourceDocument {
  const topic = path[path.length - 1] ?? "";
  if (row === undefined)
    return {
      path,
      kind,
      parts: [
        {
          id: "payload",
          label: "Payload",
          unavailable:
            `The broker sent nothing on "${topic}" during this read. A topic the broker did not send is not a ` +
            "topic that is absent: MQTT delivers a retained message at subscribe time and a live one when it is " +
            "published, and neither is a listing.",
        },
      ],
    };
  const body = row.payload;
  const text =
    body === undefined || row.payloadBytes === 0 ? "" : new TextDecoder("utf-8", { fatal: false }).decode(body);
  /**
   * RENDERED AS REAL JSON, because the caption says it is.
   *
   * The Source tab captions a `rendered` part "A structured definition, rendered here as JSON" for every
   * language it does not name, which is a deliberate repository decision deferred to backlog D223. An earlier
   * version of this part was three plain-text lines under that caption, so the screen named a format the body
   * plainly was not. Rather than bend the shared caption for one provider, the part is what the caption says.
   */
  const facts = JSON.stringify(
    {
      retained: row.retained,
      payloadBytes: row.payloadBytes,
      lifetimeSeconds: row.lifetimeSeconds ?? null,
      lifetimeNote:
        row.lifetimeSeconds === undefined
          ? "The message carried no Message Expiry Interval, so the broker named no lifetime."
          : "The server's own answer. Two of the five brokers measured do not reduce this while a message waits, so nothing is computed from it.",
    },
    null,
    2,
  );
  return {
    path,
    kind,
    parts: [
      text.trim() === ""
        ? {
            id: "payload",
            label: "Payload",
            unavailable: blankPayloadSentence(topic, row.payloadBytes, body !== undefined),
            statement: true,
          }
        : { id: "payload", label: "Payload", text, language: "json", form: "partial", origin: "stored" },
      {
        id: "metadata",
        label: "Metadata",
        text: facts,
        language: "json",
        form: "complete",
        origin: "rendered",
      },
    ],
  };
}
