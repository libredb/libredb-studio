/**
 * The walk of the xml entry, `walkXml`: the visitor is offered each element outside a kept one and answers "keep" or
 * "pass"; a kept element arrives whole at its end tag, and a passed element's text is neither held nor counted.
 * The document is scanned to its end whatever the visitor answers, so a result that is `ok` always means the whole
 * document was read.
 * The tests compare no path, mode, link or line ending, so they reach the same step on Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { readXml, walkXml, type XmlBounds, type XmlElement, type XmlVisitor } from "@libredb/provider-sdk/xml";
import { B, REFUSAL_ROWS } from "../helpers/xml-corpus";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A visitor that keeps the elements `keep` names, recording what it is offered and what it is handed. */
function recorder(keep: ReadonlySet<string>) {
  const offered: [string, number][] = [];
  const kept: XmlElement[] = [];
  const visitor: XmlVisitor = {
    open(name, _attributes, depth) {
      offered.push([name, depth]);
      return keep.has(name) ? "keep" : "pass";
    },
    kept(element) {
      kept.push(element);
    },
  };
  return { offered, kept, visitor };
}

const WIDE: XmlBounds = { ...B, maxDepth: 8, maxElements: 32 };

describe("the walk", () => {
  test("the visitor is offered each element outside a kept one, the root at depth 1", () => {
    const { offered, visitor } = recorder(new Set());
    expect(walkXml(utf8('<r><s a="1"><t/></s><u/></r>'), WIDE, visitor)).toEqual({ ok: true });
    expect(offered).toEqual([
      ["r", 1],
      ["s", 2],
      ["t", 3],
      ["u", 2],
    ]);
  });

  test("a kept element arrives whole at its end, and nothing inside it is offered", () => {
    const { offered, kept, visitor } = recorder(new Set(["k"]));
    expect(walkXml(utf8('<r><k a="1">x<k>in</k>y</k><z/></r>'), WIDE, visitor)).toEqual({ ok: true });
    expect(offered).toEqual([
      ["r", 1],
      ["k", 2],
      ["z", 2],
    ]);
    expect(kept.length).toBe(1);
    const element = kept[0] as XmlElement;
    expect({
      name: element.name,
      attributes: element.attributes,
      text: element.text,
      childOffsets: element.childOffsets,
      children: element.children.map((child) => [child.name, child.text]),
      frozen: Object.isFrozen(element) && Object.isFrozen(element.children),
    }).toEqual({
      name: "k",
      attributes: { a: "1" },
      text: "xy",
      childOffsets: [1],
      children: [["k", "in"]],
      frozen: true,
    });
  });

  test("a passed element's text is neither held nor counted, and a kept element's is", () => {
    const passed = recorder(new Set(["k"]));
    expect(walkXml(utf8("<r>1234567890123<k>x</k></r>"), B, passed.visitor)).toEqual({ ok: true });
    expect(passed.kept.map((element) => element.text)).toEqual(["x"]);

    const kept = recorder(new Set(["k"]));
    expect(walkXml(utf8("<r><k>1234567890123</k></r>"), B, kept.visitor)).toEqual({
      ok: false,
      reason: "text-too-long",
    });
  });

  test("the document is scanned to its end whatever the visitor answers", () => {
    expect(walkXml(utf8("<r><k/></x>"), WIDE, recorder(new Set()).visitor)).toEqual({ ok: false, reason: "malformed" });
    expect(walkXml(utf8("<r><k/></r>x"), WIDE, recorder(new Set(["r"])).visitor)).toEqual({
      ok: false,
      reason: "trailing-content",
    });
    expect(walkXml(utf8("<r><k/></r>"), WIDE, recorder(new Set()).visitor)).toEqual({ ok: true });
  });

  test("the tree reader and a walk that keeps the root refuse every corpus case alike", () => {
    const answers = REFUSAL_ROWS.map(([reason, label, document]) => {
      const keepRoot: XmlVisitor = { open: (_name, _attributes, depth) => (depth === 1 ? "keep" : "pass"), kept() {} };
      const walked = walkXml(utf8(document), B, keepRoot);
      const read = readXml(utf8(document), B);
      return [label, walked.ok ? "accepted" : walked.reason, read.ok ? "accepted" : read.reason, reason];
    });
    expect(answers).toEqual(REFUSAL_ROWS.map(([reason, label]) => [label, reason, reason, reason]));
  });

  test("an answer that is neither keep nor pass is refused as a TypeError", () => {
    const visitor = { open: () => "skip", kept() {} } as unknown as XmlVisitor;
    expect(() => walkXml(utf8("<r/>"), B, visitor)).toThrow(TypeError);
  });

  test("an error the visitor throws leaves as itself, not as a refusal of the document", () => {
    const ours = new Error("the visitor failed");
    const opening: XmlVisitor = {
      open() {
        throw ours;
      },
      kept() {},
    };
    const keeping: XmlVisitor = {
      open: () => "keep",
      kept() {
        throw ours;
      },
    };
    const thrown = [opening, keeping].map((visitor) => {
      try {
        walkXml(utf8("<r/>"), B, visitor);
        return undefined;
      } catch (error) {
        return error;
      }
    });
    expect(thrown).toEqual([ours, ours]);
    expect(thrown.every((error) => error === ours)).toBe(true);
  });
});
