/**
 * The XML reader of MTConnect answers: MTConnect's binding of the SDK's bounded XML reader
 * (`@libredb/provider-sdk/xml`), which does the scanning, under the bounds of `MTC_XML_BOUNDS`, with the table of
 * who refused and the walker over observations, which are MTConnect's own.
 *
 * S3's reader (`src/lib/db/providers/objectstore/s3/xml.ts`) cannot be reused, MEASURED: given the
 * thirteen answers captured from the Institute's demo agent, it refuses seven at the
 * `<?xml-stylesheet?>` instruction, and the six it accepts come back unusable because it parses
 * attributes for syntax and then drops them, and strips any "prefix:" from a name. MTConnect keeps
 * everything in attributes - the demo's `probe` carries 1,658 attributes over 749 elements - and
 * `xsi:schemaLocation` appears on every document, so a reader that drops attributes and prefixes
 * reads nothing. Changing S3's reader would touch the S3 provider (#1085 3.5), so this is a reader
 * with no dependency added (issue #1722 section 6 item 6).
 *
 * What it accepts, each because an agent was measured sending it:
 * - Attributes, with their names as written, `xsi:schemaLocation` and `xmlns:m` included.
 * - Element names as written: a prefix is kept, never resolved. cppagent answers the demo's
 *   documents unprefixed while declaring `xmlns:m`, and an adapter's extension element arrives
 *   unprefixed with its declaration still in place, so the reader never classifies by namespace.
 * - CDATA sections, which an adapter's value can carry.
 * - One `<?xml?>` declaration and any further processing instruction in the prolog. The
 *   `<?xml-stylesheet?>` instruction is OPTIONAL per document, MEASURED: the same agent emits it on
 *   `probe`, `current` and `sample` and not on `assets`.
 * - Invalid UTF-8, as U+FFFD, because a fake agent's `61 c3 28 ff fe 62` reached the reader that way
 *   under both runtimes and the document still parsed.
 *
 * What it refuses, by name, before or during parsing (MT-S5):
 * - A DOCTYPE or an ENTITY declaration, refused by a scan of the text BEFORE any parsing, so a
 *   billion-laughs DTD is never expanded and an external entity is never fetched.
 * - Any entity but the five predefined and numeric character references. Nothing is resolved
 *   outside the document.
 * - A comment. No measured agent sends one; refusing is the narrow reading, and a named refusal is
 *   how we would hear about an agent that does.
 * - A processing instruction after the root element has opened.
 * - Two roots, text after the root, and any other malformed input.
 * - Anything past the bounds of `MTC_XML_BOUNDS`, each bound named in the refusal.
 *
 * Browser-safe: no Node built-in, no server module, no `Buffer`.
 */
import {
  readXml,
  walkXml,
  type XmlElement,
  type XmlReadResult,
  type XmlRefusal,
  xmlTextPieces,
} from "@libredb/provider-sdk/xml";
import { MTC_XML_BOUNDS, type MtcXmlBounds } from "./xml-bounds";

/** One element, with its attributes and its own character data: the SDK's `XmlElement`. */
export type MtcElement = XmlElement;

/** An element's own text cut where its children sit: one piece before each child and one after the last. */
export const textPieces = xmlTextPieces;

export type MtcXmlRefusal = XmlRefusal;

/**
 * WHO REFUSED, for every reason above, and why a reader has to be told.
 *
 * Half of these refusals are STUDIO'S RULE applied to a document that is perfectly well-formed
 * XML, and often perfectly valid MTConnect: a DOCTYPE is refused before parsing so no DTD is ever
 * expanded or fetched, an XML comment is refused because no measured agent sends one and a named
 * refusal is how we would hear about an agent that does, and each bound of `MTC_XML_BOUNDS` is a
 * number this repository chose. The other half are the DOCUMENT'S OWN DEFECT: text after the root,
 * two roots, a character XML 1.0 does not allow, anything else malformed.
 *
 * They used to reach the reader as one sentence - "The answer could not be read as an MTConnect
 * document (doctype)" - which tells a plant operator that their agent sent something broken. It
 * did not. An operator who reads that goes to their vendor with our rule in their hand, and the
 * vendor finds nothing wrong, because there is nothing wrong. A refusal that is ours says so.
 */
export const MTC_XML_REFUSAL_OWNER = Object.freeze({
  // Studio's rules. Each one refuses input that is well-formed XML.
  doctype: "studio",
  "entity-declaration": "studio",
  entity: "studio",
  comment: "studio",
  "processing-instruction": "studio",
  "too-deep": "studio",
  "too-many-elements": "studio",
  "too-many-attributes": "studio",
  "name-too-long": "studio",
  "text-too-long": "studio",
  "attribute-too-long": "studio",
  // The document's own defects: none of these is readable XML at all.
  markup: "document",
  malformed: "document",
  "two-roots": "document",
  "trailing-content": "document",
  character: "document",
} as const satisfies Readonly<Record<XmlRefusal, "studio" | "document">>);

/**
 * The reasons Studio refuses by its own rule, as a TYPE.
 *
 * Derived from the table above rather than written again, so the sentence table in `client.ts` can
 * be `Record<StudioRefusal, string>` and the compiler can hold the two together. MEASURED before
 * this existed: flipping an entry of the table one at a time, 10 of the 16 flips changed nothing a
 * test could see - the suite pinned six by hand - and a flipped entry reports a rule of ours as
 * the agent's defect, which is the defect the table was added to fix.
 */
export type StudioRefusal = {
  [K in XmlRefusal]: (typeof MTC_XML_REFUSAL_OWNER)[K] extends "studio" ? K : never;
}[XmlRefusal];

export type MtcXmlResult = XmlReadResult;

/** Build the whole document as a tree: `probe`, `current`, `assets` and the error documents. */
export function readMtconnectXml(bytes: Uint8Array, bounds: MtcXmlBounds = MTC_XML_BOUNDS): MtcXmlResult {
  return readXml(bytes, bounds);
}

/** One observation, with the identity its wrappers carry (MEASURED: the observation has none). */
export interface MtcObservation {
  /** The element name as written: `Position`, `Load`, `Fault`, `VariableDataSet`. */
  readonly element: string;
  readonly attributes: Readonly<Record<string, string>>;
  /** Character data of the observation element alone. */
  readonly text: string;
  /** `<DeviceStream name=...>`; undefined only in a document that carries none. */
  readonly deviceName?: string;
  readonly deviceUuid?: string;
  /** `<ComponentStream component=... name=... componentId=...>`. */
  readonly componentType?: string;
  readonly componentName?: string;
  readonly componentId?: string;
  /** Children, for the shapes that carry them: `Entry` of a DATA_SET, `Cell` of a TABLE. */
  readonly children: readonly MtcElement[];
}

export type MtcStreamResult =
  | { readonly ok: true; readonly root: string; readonly count: number }
  | { readonly ok: false; readonly reason: MtcXmlRefusal };

const WRAPPERS = new Set(["MTConnectStreams", "Header", "Streams", "DeviceStream", "ComponentStream"]);

/**
 * Walk a Streams document and hand back one observation at a time, without building the whole tree.
 *
 * This is the shape `sample` needs: the whole-buffer answer measured 19,072,397 bytes, which as a
 * tree left 363 MiB of peak RSS under Node against 149 MiB counted by a streaming parser, so the
 * row cap has to be met while reading rather than afterwards (MT-S4).
 *
 * The identity of the device and the component is NOT on the observation, MEASURED: the observation
 * carries `dataItemId`, `name`, `sequence`, `timestamp` and, with `Validation = true`, `quality`,
 * while `component`, `name` and `componentId` sit on the enclosing `<ComponentStream>` and the
 * device's on `<DeviceStream>`. So the walker keeps those wrappers on a stack and hands each
 * observation the four inherited fields; a caller building rows never has to look upwards.
 *
 * `onObservation` returning `false` stops the walk, which is how a row cap ends a read early.
 *
 * The root is reported as soon as the scanner opens it, and only a `MTConnectStreams` document is
 * walked: any other root emits nothing. That is what lets a caller tell an `MTConnectError` answer
 * or a proxy's page from a stream in this one pass, instead of building the whole answer as a tree
 * first just to read its root (#1787). The scanner still runs to the end of a document it does not
 * walk, so a result that is `ok` always means the whole document was well-formed.
 */
export function streamMtconnectObservations(
  bytes: Uint8Array,
  onObservation: (observation: MtcObservation) => boolean | void,
  bounds: MtcXmlBounds = MTC_XML_BOUNDS,
): MtcStreamResult {
  let root: string | undefined;
  let device: { name?: string; uuid?: string } = {};
  let component: { type?: string; name?: string; id?: string } = {};
  let count = 0;
  let stopped = false;
  const walked = walkXml(bytes, bounds, {
    open(name, attributes, depth) {
      if (depth === 1) {
        root = name;
        // Not a stream of observations: nothing in it is handed out as one.
        if (name !== "MTConnectStreams") stopped = true;
      }
      if (stopped) return "pass";
      if (WRAPPERS.has(name)) {
        if (name === "DeviceStream") device = { name: attributes.name, uuid: attributes.uuid };
        if (name === "ComponentStream") {
          component = { type: attributes.component, name: attributes.name, id: attributes.componentId };
        }
        return "pass";
      }
      if (name === "Samples" || name === "Events" || name === "Condition") return "pass";
      return "keep";
    },
    kept(element) {
      count++;
      const keep = onObservation({
        element: element.name,
        attributes: element.attributes,
        text: element.text,
        deviceName: device.name,
        deviceUuid: device.uuid,
        componentType: component.type,
        componentName: component.name,
        componentId: component.id,
        children: element.children,
      });
      if (keep === false) stopped = true;
    },
  });
  if (!walked.ok) return walked;
  // The walk refuses a document without a closed root, so an accepted one always opened its root.
  if (root === undefined) throw new Error("The XML walk accepted a document without opening its root.");
  return { ok: true, root, count };
}
