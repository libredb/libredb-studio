/**
 * The tree reader of the xml entry, `readXml`: what it keeps of a document, every refusal by name with a small
 * document for each, and the bounds, which are the caller's on every call, checked before any byte is read.
 * Every document is a few bytes long and read under small bounds, so a reader that lost a bound answers "accepted" at
 * once and allocates nothing.
 * The tests compare no path, mode, link or line ending, so they reach the same step on Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { readXml, type XmlBounds, type XmlElement, type XmlRefusal, xmlTextPieces } from "@libredb/provider-sdk/xml";
import { B, REFUSAL_ROWS } from "../helpers/xml-corpus";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The reader's verdict on a document: "accepted", or the refusal's word. */
function verdict(document: string, bounds: XmlBounds = B): "accepted" | XmlRefusal {
  const result = readXml(utf8(document), bounds);
  return result.ok ? "accepted" : result.reason;
}

/** The root of a document the reader accepts; a refusal fails the test with its word. */
function rootOf(document: string | Uint8Array, bounds: XmlBounds = B): XmlElement {
  const result = readXml(typeof document === "string" ? utf8(document) : document, bounds);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.root;
}

describe("what the reader keeps", () => {
  test("attributes by name as written, a prefix kept on element and attribute names, and xmlns returned like any other", () => {
    const root = rootOf('<m:a xmlns:m="u" m:b="1" c="2"/>', { ...B, maxAttributes: 3 });
    expect({ name: root.name, attributes: root.attributes }).toEqual({
      name: "m:a",
      attributes: { "xmlns:m": "u", "m:b": "1", c: "2" },
    });
  });

  test("CDATA text is kept and split sections are joined", () => {
    const root = rootOf("<a><![CDATA[a ]]]]><![CDATA[> b & <c>]]></a>", { ...B, maxTextLength: 64 });
    expect(root.text).toBe("a ]]> b & <c>");
  });

  test("the five predefined entities and decimal and hexadecimal references resolve, in text and in attribute values", () => {
    const wide = { ...B, maxTextLength: 64, maxAttributeLength: 64 };
    const entities = "&amp;&lt;&gt;&quot;&apos;&#65;&#x42;";
    const root = rootOf(`<a b="${entities}">${entities}</a>`, wide);
    expect({ text: root.text, b: root.attributes.b }).toEqual({ text: "&<>\"'AB", b: "&<>\"'AB" });
  });

  test("a prolog with an XML declaration and one more processing instruction is accepted", () => {
    expect(verdict('<?xml version="1.0"?><?xml-stylesheet href="s"?><a/>')).toBe("accepted");
  });

  test("invalid UTF-8 arrives as U+FFFD, and a byte order mark before the root is accepted", () => {
    const invalid = new Uint8Array([...utf8("<a>"), 0x61, 0xc3, 0x28, 0xff, 0xfe, 0x62, ...utf8("</a>")]);
    const text = rootOf(invalid).text;
    expect({ first: text[0], last: text[text.length - 1], replaced: text.includes("�") }).toEqual({
      first: "a",
      last: "b",
      replaced: true,
    });
    expect(rootOf(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("<a/>")])).name).toBe("a");
  });

  test("an element records where each child sits in its own text, and xmlTextPieces cuts it there", () => {
    const root = rootOf("<a>x<b>in</b>y<![CDATA[z]]><c/>&amp;</a>");
    expect({ text: root.text, childOffsets: root.childOffsets, pieces: xmlTextPieces(root) }).toEqual({
      text: "xyz&",
      childOffsets: [1, 3],
      pieces: ["x", "yz", "&"],
    });
    expect(root.children.map((child) => [child.name, child.text])).toEqual([
      ["b", "in"],
      ["c", ""],
    ]);
  });

  test("the elements, their attribute records, child lists and offset lists are frozen", () => {
    const root = rootOf('<a b="1"><c/></a>');
    const child = root.children[0] as XmlElement;
    expect(
      [root, child].flatMap((element) => [
        Object.isFrozen(element),
        Object.isFrozen(element.attributes),
        Object.isFrozen(element.children),
        Object.isFrozen(element.childOffsets),
      ]),
    ).toEqual(Array(8).fill(true));
  });
});

describe("what the reader refuses, by name", () => {
  test.each(REFUSAL_ROWS)("%s: %s", (reason, _label, document) => {
    expect(verdict(document)).toBe(reason);
  });
});

describe("the bounds are the caller's", () => {
  test("each bound accepts at the bound and refuses one past it", () => {
    const pairs: readonly (readonly [string, string, string])[] = [
      ["too-deep", "<a><b><c/></b></a>", "<a><b><c><d/></c></b></a>"],
      ["too-many-elements", "<a><b/><c/><d/></a>", "<a><b/><c/><d/><e/></a>"],
      ["too-many-attributes", '<a b="1" c="2"/>', '<a b="1" c="2" d="3"/>'],
      ["name-too-long", "<abcdefgh/>", "<abcdefghi/>"],
      ["text-too-long", "<a>123456789012</a>", "<a>1234567890123</a>"],
      ["attribute-too-long", '<a b="12345678"/>', '<a b="123456789"/>'],
    ];
    expect(pairs.map(([reason, at, past]) => [reason, verdict(at), verdict(past)])).toEqual(
      pairs.map(([reason]) => [reason, "accepted", reason]),
    );
  });

  test("text is counted per element in UTF-16 code units after entities resolve, and an attribute value before", () => {
    expect({
      child: verdict("<a>12345<b>1234567890123</b></a>"),
      split: verdict("<a>123456<b>123456</b>789012</a>"),
      entities: verdict(`<a>${"&amp;".repeat(12)}</a>`),
      astral: verdict(`<a>${"\u{1F600}".repeat(6)}</a>`),
      attribute: verdict('<a b="&amp;&amp;"/>', { ...B, maxAttributeLength: 10 }),
    }).toEqual({
      child: "text-too-long",
      split: "accepted",
      entities: "accepted",
      astral: "accepted",
      attribute: "accepted",
    });
  });

  test("an element past both the element count and the depth is refused for the element count", () => {
    expect(verdict("<a><b><c><d><e/></d></c></b></a>", { ...B, maxElements: 4, maxDepth: 4 })).toBe(
      "too-many-elements",
    );
  });

  test("the bounds have no default", () => {
    // @ts-expect-error the bounds are required on every call
    expect(() => readXml(utf8("<a/>"))).toThrow(TypeError);
  });

  test("a bounds record with a member that is not a non-negative safe integer is refused by name before anything is read", () => {
    const marker = crypto.randomUUID();
    const refusals: unknown[] = [];
    const record = (bounds: unknown): string => {
      try {
        readXml(utf8("<a/>"), bounds as XmlBounds);
        return "accepted";
      } catch (error) {
        refusals.push(error);
        return error instanceof TypeError ? error.message : `not a TypeError: ${String(error)}`;
      }
    };
    const missing: Record<string, number> = { ...B };
    delete missing.maxDepth;
    const members: readonly (readonly [string, unknown])[] = [
      ["maxDepth", Number.NaN],
      ["maxElements", Number.POSITIVE_INFINITY],
      ["maxAttributes", 2.5],
      ["maxNameLength", -1],
      ["maxTextLength", marker],
      ["maxAttributeLength", 2 ** 53],
    ];
    const answers = members.map(([member, value]) => record({ ...B, [member]: value }));
    for (const [index, [member]] of members.entries()) {
      expect({ member, names: answers[index]?.includes(member) }).toEqual({ member, names: true });
    }
    expect(answers.some((answer) => answer.includes(marker) || answer.includes("NaN") || answer.includes("2.5"))).toBe(
      false,
    );
    expect(record(missing)).toContain("maxDepth");
    expect([record(undefined), record(null), record(64)].every((answer) => answer.startsWith("The XML bounds"))).toBe(
      true,
    );
    expect(refusals.every((error) => error instanceof TypeError)).toBe(true);
    expect(record({ ...B, maxDepth: 0 })).toBe("accepted");
  });

  test("each bound is read once, in the order of the interface", () => {
    const reads: string[] = [];
    const counting = new Proxy(
      { ...B },
      {
        get(target, key, receiver) {
          if (typeof key === "string") reads.push(key);
          return Reflect.get(target, key, receiver);
        },
      },
    );
    expect(readXml(utf8('<a b="1"><c>x</c><d/></a>'), counting).ok).toBe(true);
    expect(reads).toEqual([
      "maxDepth",
      "maxElements",
      "maxAttributes",
      "maxNameLength",
      "maxTextLength",
      "maxAttributeLength",
    ]);
  });

  test("an error thrown while reading the caller's bounds leaves as itself", () => {
    const ours = new Error("the bounds failed");
    const bounds = Object.defineProperty({ ...B }, "maxElements", {
      get() {
        throw ours;
      },
    });
    let thrown: unknown;
    try {
      readXml(utf8("<a/>"), bounds);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(ours);
  });
});
