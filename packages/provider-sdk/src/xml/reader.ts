/**
 * The bounded XML reader: a scanner of XML's rules, narrowed where noted, with every bound passed in by the caller.
 *
 * What it keeps:
 * - Attributes by name as written, prefixed ones and `xmlns` declarations included, values with entities resolved.
 * - Element names as written: a prefix is kept and never resolved, and no namespace is bound.
 * - CDATA sections, as text of the element they sit in.
 * - An XML declaration and any processing instruction in the prolog, skipped unread.
 * - Invalid UTF-8, as U+FFFD: the input is decoded as UTF-8 whatever an XML declaration says, and a byte order mark is
 *   dropped.
 *
 * What it refuses, by name, each a word of `XmlRefusal`:
 * - A DOCTYPE (`doctype`) or an ENTITY declaration (`entity-declaration`), found by a case-insensitive scan of the whole
 *   decoded text BEFORE any parsing, so no DTD is ever expanded and no external entity is ever fetched. The scan reads
 *   the text as a whole, so the spelling inside a CDATA section or an attribute value is refused too.
 * - Any entity but the five predefined and decimal or hexadecimal character references (`entity`).
 * - Any comment, anywhere (`comment`).
 * - A processing instruction once the root has opened, or after it closed (`processing-instruction`).
 * - Any other `<!` construct (`markup`).
 * - A character XML 1.0 does not allow, in text, a CDATA section, an attribute value or a reference (`character`).
 * - Two roots (`two-roots`) and non-white-space text after the root (`trailing-content`).
 * - Anything else that is not well-formed (`malformed`), and a name outside the reader's ASCII names,
 *   `[A-Za-z_:][-A-Za-z0-9_:.]*`, though XML allows more.
 * - Anything past a bound of `XmlBounds`, each bound named in its refusal.
 *
 * `doctype`, `entity-declaration`, `entity`, `comment`, `processing-instruction` and the six bounds refuse documents
 * that can be well-formed XML: they are the reader's rules. White space inside a tag is JavaScript's `\s`, wider than
 * XML's four characters, and attribute values are not normalised.
 *
 * A refusal is an answer, never a throw. An error the caller's own code throws, from a bounds getter or a visitor,
 * leaves as itself, and a bounds record the reader cannot use is a `TypeError` (`checkedBounds`).
 *
 * It imports nothing outside this directory, and decodes with `TextDecoder`, so it loads in a browser as on a server.
 */
import { checkedBounds, type XmlBounds } from "./bounds";

/** One element, with its attributes and its own character data. */
export interface XmlElement {
  /** The name as written: a "prefix:" is KEPT, never resolved. */
  readonly name: string;
  /** Attribute names as written, prefixed ones included; values with entities resolved. */
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** Character data of this element alone, CDATA included, entities resolved, whitespace kept. */
  readonly text: string;
  /**
   * Where each child sits in `text`, in document order: for the child at an index, how much of `text` came before it.
   * `xmlTextPieces` cuts `text` at these, so the element can be read, as a consumer reads it, in the order it was
   * written.
   */
  readonly childOffsets: readonly number[];
}

/** An element's own text cut where its children sit: one piece before each child and one after the last. */
export function xmlTextPieces(element: XmlElement): string[] {
  const cuts = [0, ...element.childOffsets, element.text.length];
  return cuts.slice(1).map((end, index) => element.text.slice(cuts[index], end));
}

export type XmlRefusal =
  | "doctype"
  | "entity-declaration"
  | "entity"
  | "comment"
  | "processing-instruction"
  | "markup"
  | "malformed"
  | "two-roots"
  | "trailing-content"
  | "character"
  | "too-deep"
  | "too-many-elements"
  | "too-many-attributes"
  | "name-too-long"
  | "text-too-long"
  | "attribute-too-long";

export type XmlReadResult =
  | { readonly ok: true; readonly root: XmlElement }
  | { readonly ok: false; readonly reason: XmlRefusal };

export type XmlWalkResult = { readonly ok: true } | { readonly ok: false; readonly reason: XmlRefusal };

/**
 * What a walk asks of its caller.
 *
 * `open` is offered each element that opens outside a kept one, with its attributes and its depth (the root is at
 * depth 1), and answers `"keep"` or `"pass"`. A kept element is assembled whole, its children and its text included,
 * and handed to `kept` frozen at its end tag; nothing inside it is offered to `open`. A passed element's text is
 * neither held nor counted against `maxTextLength`, and its children are offered in turn.
 */
export interface XmlVisitor {
  open(name: string, attributes: Readonly<Record<string, string>>, depth: number): "keep" | "pass";
  kept(element: XmlElement): void;
}

/** Thrown inside the scanner and turned into a refusal at the one entry point. */
class Refused {
  constructor(readonly reason: XmlRefusal) {}
}

/** The five predefined entities. Nothing else is resolved. */
const PREDEFINED: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
});

const NAME_START = /[A-Za-z_:]/;
const NAME_CHAR = /[-A-Za-z0-9_:.]/;

/**
 * A DOCTYPE or ENTITY declaration is refused before parsing, so nothing in it is ever expanded.
 * The scan is over the decoded text and case-insensitive on the keyword, as XML spells both in
 * upper case but a hostile document need not.
 */
function refuseDeclarations(text: string): void {
  const markup = /<!\s*(DOCTYPE|ENTITY|\[CDATA\[|--)/gi;
  for (let hit = markup.exec(text); hit !== null; hit = markup.exec(text)) {
    const kind = hit[1].toUpperCase();
    if (kind === "DOCTYPE") throw new Refused("doctype");
    if (kind === "ENTITY") throw new Refused("entity-declaration");
  }
  // Any other `<!` construct is refused by the scanner, which names it rather than guessing here.
}

/** Decoded text, with invalid bytes as U+FFFD, so the document still parses. */
function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/** XML 1.0 `Char`: a control character other than tab, newline and carriage return is refused. */
function assertChar(code: number): void {
  const allowed =
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff);
  if (!allowed) throw new Refused("character");
}

interface Open {
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly children: XmlElement[];
  readonly childOffsets: number[];
  text: string;
}

/** What a caller of `scan` is told as the scanner walks. */
interface Sink {
  open(name: string, attributes: Readonly<Record<string, string>>, depth: number): void;
  close(name: string, depth: number): void;
  text(chunk: string, depth: number): void;
}

class Scanner {
  private at = 0;
  private elements = 0;
  private depth = 0;
  private rootSeen = false;
  private rootClosed = false;
  private readonly stack: string[] = [];

  constructor(
    private readonly src: string,
    private readonly bounds: XmlBounds,
    private readonly sink: Sink,
  ) {}

  run(): void {
    while (this.at < this.src.length) {
      if (this.src[this.at] === "<") {
        this.markup();
      } else {
        this.characters();
      }
    }
    if (!this.rootSeen || !this.rootClosed || this.depth !== 0) throw new Refused("malformed");
  }

  private markup(): void {
    const next = this.src[this.at + 1];
    if (next === "?") return this.instruction();
    if (next === "!") {
      // `refuseDeclarations` has already refused DOCTYPE and ENTITY; CDATA and comments remain.
      if (this.src.startsWith("<![CDATA[", this.at)) return this.cdata();
      if (this.src.startsWith("<!--", this.at)) throw new Refused("comment");
      throw new Refused("markup");
    }
    if (next === "/") return this.endTag();
    return this.startTag();
  }

  private instruction(): void {
    if (this.rootSeen) throw new Refused("processing-instruction");
    const end = this.src.indexOf("?>", this.at + 2);
    if (end === -1) throw new Refused("malformed");
    this.at = end + 2;
  }

  private cdata(): void {
    if (!this.rootSeen || this.rootClosed) throw new Refused("malformed");
    const end = this.src.indexOf("]]>", this.at + 9);
    if (end === -1) throw new Refused("malformed");
    const body = this.src.slice(this.at + 9, end);
    for (const ch of body) assertChar(ch.codePointAt(0) as number);
    this.sink.text(body, this.depth);
    this.at = end + 3;
  }

  private name(): string {
    const start = this.at;
    if (start >= this.src.length || !NAME_START.test(this.src[start])) throw new Refused("malformed");
    let i = start + 1;
    while (i < this.src.length && NAME_CHAR.test(this.src[i])) i++;
    const name = this.src.slice(start, i);
    if (name.length > this.bounds.maxNameLength) throw new Refused("name-too-long");
    this.at = i;
    return name;
  }

  private skipSpace(): void {
    while (this.at < this.src.length && /[\s]/.test(this.src[this.at])) this.at++;
  }

  private startTag(): void {
    if (this.rootClosed) throw new Refused("two-roots");
    this.at++; // "<"
    const name = this.name();
    const attributes: Record<string, string> = {};
    let count = 0;
    for (;;) {
      this.skipSpace();
      const ch = this.src[this.at];
      if (ch === undefined) throw new Refused("malformed");
      if (ch === ">" || (ch === "/" && this.src[this.at + 1] === ">")) break;
      const key = this.name();
      this.skipSpace();
      if (this.src[this.at] !== "=") throw new Refused("malformed");
      this.at++;
      this.skipSpace();
      const quote = this.src[this.at];
      if (quote !== '"' && quote !== "'") throw new Refused("malformed");
      const end = this.src.indexOf(quote, this.at + 1);
      if (end === -1) throw new Refused("malformed");
      const raw = this.src.slice(this.at + 1, end);
      if (raw.includes("<")) throw new Refused("malformed");
      if (raw.length > this.bounds.maxAttributeLength) throw new Refused("attribute-too-long");
      const value = this.resolve(raw);
      for (const c of value) assertChar(c.codePointAt(0) as number);
      // A name repeated on one element is not well-formed XML.
      if (Object.prototype.hasOwnProperty.call(attributes, key)) throw new Refused("malformed");
      attributes[key] = value;
      if (++count > this.bounds.maxAttributes) throw new Refused("too-many-attributes");
      this.at = end + 1;
    }
    const selfClosing = this.src[this.at] === "/";
    this.at += selfClosing ? 2 : 1;

    if (++this.elements > this.bounds.maxElements) throw new Refused("too-many-elements");
    if (++this.depth > this.bounds.maxDepth) throw new Refused("too-deep");
    this.rootSeen = true;
    this.stack.push(name);
    this.sink.open(name, attributes, this.depth);
    if (selfClosing) this.finish(name);
  }

  private endTag(): void {
    this.at += 2; // "</"
    const name = this.name();
    this.skipSpace();
    if (this.src[this.at] !== ">") throw new Refused("malformed");
    this.at++;
    if (this.stack[this.stack.length - 1] !== name) throw new Refused("malformed");
    this.finish(name);
  }

  private finish(name: string): void {
    this.stack.pop();
    this.sink.close(name, this.depth);
    this.depth--;
    if (this.depth === 0) this.rootClosed = true;
  }

  private characters(): void {
    const next = this.src.indexOf("<", this.at);
    const end = next === -1 ? this.src.length : next;
    const raw = this.src.slice(this.at, end);
    this.at = end;
    if (raw.includes("]]>")) throw new Refused("malformed");
    if (!this.rootSeen || this.rootClosed) {
      // Only whitespace may sit outside the root.
      if (raw.trim() !== "") throw new Refused(this.rootClosed ? "trailing-content" : "malformed");
      return;
    }
    const value = this.resolve(raw);
    for (const c of value) assertChar(c.codePointAt(0) as number);
    this.sink.text(value, this.depth);
  }

  /** The five predefined entities and numeric references; anything else is refused. */
  private resolve(raw: string): string {
    if (!raw.includes("&")) return raw;
    let out = "";
    let i = 0;
    while (i < raw.length) {
      const amp = raw.indexOf("&", i);
      if (amp === -1) {
        out += raw.slice(i);
        break;
      }
      out += raw.slice(i, amp);
      const semi = raw.indexOf(";", amp);
      if (semi === -1) throw new Refused("entity");
      const body = raw.slice(amp + 1, semi);
      if (body.startsWith("#")) {
        const hex = body[1] === "x" || body[1] === "X";
        const digits = hex ? body.slice(2) : body.slice(1);
        if (!(hex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/).test(digits)) throw new Refused("entity");
        const code = Number.parseInt(digits, hex ? 16 : 10);
        if (!Number.isFinite(code) || code > 0x10ffff) throw new Refused("entity");
        assertChar(code);
        out += String.fromCodePoint(code);
      } else {
        const resolved = Object.prototype.hasOwnProperty.call(PREDEFINED, body) ? PREDEFINED[body] : undefined;
        if (resolved === undefined) throw new Refused("entity");
        out += resolved;
      }
      i = semi + 1;
    }
    return out;
  }
}

/**
 * Walk a document, handing the visitor each element it keeps (`XmlVisitor`).
 *
 * The bounds are read once and checked before any byte is read. The document is scanned to its end whatever the
 * visitor answers, so a result that is `ok` always means the whole document was well-formed under the reader's rules.
 *
 * @throws {TypeError} For bounds `checkedBounds` refuses, or an answer of `open` that is neither `"keep"` nor `"pass"`.
 * Any error the visitor throws leaves as itself.
 */
export function walkXml(bytes: Uint8Array, bounds: XmlBounds, visitor: XmlVisitor): XmlWalkResult {
  const checked = checkedBounds(bounds);
  try {
    const text = decode(bytes);
    refuseDeclarations(text);
    /** The kept element being assembled, then its open descendants; empty outside a kept element. */
    const open: Open[] = [];
    const sink: Sink = {
      open(name, attributes, depth) {
        if (open.length === 0) {
          const answer = visitor.open(name, attributes, depth);
          if (answer === "pass") return;
          if (answer !== "keep") throw new TypeError('An XML visitor\'s open answered neither "keep" nor "pass".');
        }
        open.push({ name, attributes: { ...attributes }, children: [], childOffsets: [], text: "" });
      },
      close() {
        const holder = open.pop();
        // A passed element closing: a kept element sits inside the elements open around it, never around them.
        if (holder === undefined) return;
        const element = Object.freeze({
          name: holder.name,
          attributes: Object.freeze(holder.attributes),
          children: Object.freeze(holder.children),
          text: holder.text,
          childOffsets: Object.freeze(holder.childOffsets),
        } satisfies XmlElement);
        const parent = open[open.length - 1];
        if (parent) {
          parent.children.push(element);
          parent.childOffsets.push(parent.text.length);
        } else visitor.kept(element);
      },
      text(chunk) {
        const holder = open[open.length - 1];
        // Text outside a kept element is neither held nor counted.
        if (holder === undefined) return;
        holder.text += chunk;
        if (holder.text.length > checked.maxTextLength) throw new Refused("text-too-long");
      },
    };
    new Scanner(text, checked, sink).run();
    return { ok: true };
  } catch (error) {
    // A Refused is the only throw the scan raises; any other one, the visitor's or a defect, leaves as itself.
    if (!(error instanceof Refused)) throw error;
    return { ok: false, reason: error.reason };
  }
}

/**
 * Read a whole document as a tree: a walk that keeps the root.
 *
 * @throws {TypeError} For bounds `checkedBounds` refuses; an error thrown while the caller's bounds are read leaves as
 * itself.
 */
export function readXml(bytes: Uint8Array, bounds: XmlBounds): XmlReadResult {
  let root: XmlElement | undefined;
  const walked = walkXml(bytes, bounds, {
    open: () => "keep",
    kept(element) {
      root = element;
    },
  });
  if (!walked.ok) return walked;
  // The scan refuses a document without a closed root, so an accepted one always handed its root over.
  if (root === undefined) throw new Error("The XML reader accepted a document without handing over its root.");
  return { ok: true, root };
}
