import { exactJson } from "@/lib/results/json-texts";
import type { ValueRenderer } from "./types";

// What the detail prints indented (#3871). Each line of an indented print starts with its depth in spaces, so a short
// text that nests deep, or nests a little and holds many elements, prints as tens of megabytes and freezes the tab, and
// V8's `JSON.stringify` runs out of stack on a deep one. The depth is the most a value from a provider can have, the
// SDK's `MAX_VALUE_DEPTH`, which the VS Code results webview may not import; a test holds the two together.
const MAX_DETAIL_DEPTH = 256;
const MAX_DETAIL_LENGTH = 1_000_000;

/**
 * Whether the indented print of the JSON in `text` stays within both limits, read from the text alone: one pass, no
 * recursion, and it stops at the first limit passed. `length` is the length of what `JSON.stringify(…, null, 2)` writes.
 */
function printsWithinLimits(text: string): boolean {
  let depth = 0;
  let length = 0;
  let inString = false;
  let escaped = false;
  // Whether nothing has followed the last opening bracket yet: an empty container prints on one line.
  let opened = false;
  for (const ch of text) {
    if (inString) {
      length += ch.length;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") {
      const closes = ch === "}" || ch === "]";
      if (closes) depth -= 1;
      // The line break and the indent before a container's first element, and before its closing bracket.
      if (opened !== closes) length += 1 + 2 * depth;
      opened = ch === "{" || ch === "[";
      if (opened) depth += 1;
      length += 1;
      if (ch === ",") length += 1 + 2 * depth;
      if (ch === ":") length += 1;
      inString = ch === '"';
    }
    if (depth > MAX_DETAIL_DEPTH || length > MAX_DETAIL_LENGTH) return false;
  }
  return true;
}

// Drops JSON's insignificant whitespace (space, tab, newline, CR) outside
// string literals, so a stored JSON text can be compared against the compact
// JSON.stringify of its parse to prove the round-trip lossless.
function stripJsonWhitespace(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") {
      out += ch;
    }
  }
  return out;
}

export const jsonRenderer: ValueRenderer = {
  kind: "json",
  renderCompact(value) {
    // A JSON string keeps its raw single-line display in the grid; only the
    // detail sheet gives json-kind values the pretty treatment.
    if (typeof value === "string") {
      return { display: value, className: "text-fg-secondary" };
    }
    return { display: exactJson(value) ?? JSON.stringify(value), className: "text-hue-blue/80 italic font-light" };
  },
  renderDetail(value) {
    // classifyValue routes a string here when its trimmed text parses to a
    // container, so the parse reads that same trimmed text: trim also drops
    // characters JSON.parse rejects, such as U+00A0, and parsing the stored
    // text would throw for them. The block is a readable document, so it
    // drops the compact cell's italic object hint.
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (!printsWithinLimits(trimmed)) {
        return { text: value, className: "text-fg-secondary", preserveWhitespace: true };
      }
      const parsed: unknown = JSON.parse(trimmed);
      // Re-stringifying is only safe when the parse round-trip is lossless:
      // JSON numbers beyond 2^53 (or non-canonical forms like 1.50) would
      // otherwise display and copy with silently altered digits. Lossy inputs
      // keep the stored text as-is, whitespace preserved.
      if (stripJsonWhitespace(trimmed) === JSON.stringify(parsed)) {
        return { text: JSON.stringify(parsed, null, 2), className: "text-fg-secondary", preserveWhitespace: true };
      }
      return { text: value, className: "text-fg-secondary", preserveWhitespace: true };
    }
    const compact = exactJson(value) ?? JSON.stringify(value);
    const text = printsWithinLimits(compact) ? (exactJson(value, 2) ?? JSON.stringify(value, null, 2)) : compact;
    return { text, className: "text-fg-secondary", preserveWhitespace: true };
  },
};
