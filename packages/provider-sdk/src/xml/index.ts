/**
 * `@libredb/provider-sdk/xml`: the bounded XML reader a provider reads a service's XML answers with.
 *
 * - `readXml(bytes, bounds)`: the whole document as a tree of `XmlElement`, or the `XmlRefusal` that names why not.
 * - `walkXml(bytes, bounds, visitor)`: the same scan, handing the visitor only the elements it keeps, so a long
 *   document is read one element at a time without its whole tree; the text of an element it passes is neither held
 *   nor counted.
 * - `xmlTextPieces(element)`: an element's own text cut where its children sit, in document order.
 *
 * The six bounds of `XmlBounds` are the caller's on every call: the SDK holds no default, reads each once and refuses
 * one that is not a non-negative safe integer with a `TypeError` naming it, before any byte is read. What the reader
 * keeps, what it refuses that XML allows, and each bound's unit are written in reader.ts and bounds.ts.
 *
 * It imports nothing outside this directory, so it loads in a browser as on a server.
 */
export type { XmlBounds } from "./bounds";
export {
  readXml,
  walkXml,
  type XmlElement,
  type XmlReadResult,
  type XmlRefusal,
  type XmlVisitor,
  type XmlWalkResult,
  xmlTextPieces,
} from "./reader";
