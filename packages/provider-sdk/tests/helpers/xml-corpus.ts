/**
 * The small documents the xml entry's tests read: small bounds, so every bound is reached by a document of a few bytes,
 * and one case or more for every refusal the reader answers.
 * Every invisible or control character is written as a `\u` escape.
 */
import type { XmlBounds, XmlRefusal } from "@libredb/provider-sdk/xml";

/** Small bounds, so every bound is reached by a document of a few bytes. */
export const B: XmlBounds = Object.freeze({
  maxDepth: 3,
  maxElements: 4,
  maxAttributes: 2,
  maxNameLength: 8,
  maxTextLength: 12,
  maxAttributeLength: 8,
});

interface Case {
  readonly label: string;
  readonly document: string;
}

/** One case or more for every refusal the reader answers; a refusal the type gains without a case fails the typecheck. */
const REFUSAL_CORPUS = {
  doctype: [
    { label: "a DOCTYPE", document: "<!DOCTYPE a><a/>" },
    {
      label: "a DTD with nested entities before a root that uses one",
      document: '<!DOCTYPE a [<!ENTITY x "xx"><!ENTITY y "&x;&x;">]><a>&y;</a>',
    },
    { label: "an external DTD", document: '<!DOCTYPE d SYSTEM "http://example.invalid/d.dtd"><a/>' },
    { label: "the keyword in lower case", document: "<!doctype a><a/>" },
    { label: "a space before the keyword", document: "<! DOCTYPE a><a/>" },
    { label: "the spelling inside a CDATA section", document: "<a><![CDATA[<!DOCTYPE x>]]></a>" },
  ],
  "entity-declaration": [{ label: "an ENTITY declaration with no DOCTYPE", document: '<!ENTITY x "y"><a/>' }],
  entity: [
    { label: "an undeclared entity", document: "<a>&bogus;</a>" },
    { label: "a bare ampersand", document: "<a>a & b</a>" },
    { label: "a reference past the last code point", document: "<a>&#x110000;</a>" },
    { label: "a reference with no digits", document: "<a>&#;</a>" },
    { label: "an undeclared entity in an attribute value", document: '<a b="&nope;"/>' },
  ],
  comment: [
    { label: "a comment inside the root", document: "<a><!-- c --></a>" },
    { label: "a comment before the root", document: "<!-- c --><a/>" },
  ],
  "processing-instruction": [
    { label: "an instruction inside the root", document: "<a><?p q?></a>" },
    { label: "an instruction after the root", document: "<a/><?p q?>" },
  ],
  markup: [
    { label: "an ATTLIST declaration", document: "<a><!ATTLIST a b CDATA #IMPLIED></a>" },
    { label: "an ELEMENT declaration", document: "<a><!ELEMENT a ANY></a>" },
  ],
  malformed: [
    { label: "a name that starts with a digit", document: "<1a/>" },
    { label: "a repeated attribute name", document: '<a b="1" b="2"/>' },
    { label: "a raw ]]> in text", document: "<a>x]]>y</a>" },
    { label: "a document cut before its end tags", document: "<a><b>" },
    { label: "a mismatched end tag", document: "<a></b>" },
    { label: "the empty input", document: "" },
    { label: "an unquoted attribute value", document: "<a b=1/>" },
    { label: "a < in an attribute value", document: '<a b="<"/>' },
    { label: "text before the root", document: "x<a/>" },
    { label: "a CDATA section before the root", document: "<![CDATA[x]]><a/>" },
    { label: "an unterminated instruction", document: "<?xml <a/>" },
    { label: "an unterminated CDATA section", document: "<a><![CDATA[x</a>" },
  ],
  "two-roots": [{ label: "two roots", document: "<a/><b/>" }],
  "trailing-content": [{ label: "text after the root", document: "<a/>x" }],
  character: [
    { label: "a control character in text", document: "<a>\u0001</a>" },
    { label: "a control character in an attribute value", document: '<a b="\u0001"/>' },
    { label: "a control character in a CDATA section", document: "<a><![CDATA[\u0001]]></a>" },
    { label: "a reference to a control character", document: "<a>&#1;</a>" },
    { label: "a reference to a surrogate", document: "<a>&#xD800;</a>" },
    { label: "a noncharacter in text", document: "<a>\uFFFE</a>" },
  ],
  "too-deep": [{ label: "depth four", document: "<a><b><c><d/></c></b></a>" }],
  "too-many-elements": [{ label: "five elements", document: "<a><b/><c/><d/><e/></a>" }],
  "too-many-attributes": [{ label: "three attributes", document: '<a b="1" c="2" d="3"/>' }],
  "name-too-long": [
    { label: "a nine-character element name", document: "<abcdefghi/>" },
    { label: "a nine-character attribute name", document: '<a abcdefghi="1"/>' },
    { label: "a nine-character end tag name", document: "<a></abcdefghi>" },
  ],
  "text-too-long": [
    { label: "thirteen characters", document: "<a>1234567890123</a>" },
    { label: "thirteen characters across a child", document: "<a>123456<b/>7890123</a>" },
    { label: "thirteen characters across a CDATA section", document: "<a>123456<![CDATA[7890123]]></a>" },
    { label: "thirteen resolved entities", document: `<a>${"&amp;".repeat(13)}</a>` },
    { label: "seven astral characters, fourteen code units", document: `<a>${"\u{1F600}".repeat(7)}</a>` },
  ],
  "attribute-too-long": [
    { label: "a nine-character value", document: '<a b="123456789"/>' },
    { label: "two entities, ten characters as written", document: '<a b="&amp;&amp;"/>' },
  ],
} as const satisfies Record<XmlRefusal, readonly Case[]>;

/** The corpus as rows: the refusal, the case's label and its document. */
export const REFUSAL_ROWS: readonly (readonly [XmlRefusal, string, string])[] = (
  Object.entries(REFUSAL_CORPUS) as [XmlRefusal, readonly Case[]][]
).flatMap(([reason, cases]) => cases.map(({ label, document }) => [reason, label, document] as const));
