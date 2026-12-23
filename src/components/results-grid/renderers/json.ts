import { MAX_VALUE_DEPTH } from "@libredb/provider-sdk/values";
import { exactJson } from "@/lib/results/json-texts";
import type { ValueRenderer } from "./types";

const MAX_DETAIL_FORMATTED_LENGTH = 1_000_000;

/**
 * Checks in a single non-recursive pass whether a trimmed JSON container text
 * stays within `maxDepth` and `maxFormattedLength` when pretty-printed with
 * two-space indentation, stopping as soon as either limit is exceeded.
 */
function canFormatJsonText(
  text: string,
  maxDepth = MAX_VALUE_DEPTH,
  maxFormattedLength = MAX_DETAIL_FORMATTED_LENGTH,
): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let justOpened = false;
  let est = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      est += 1;
      if (est > maxFormattedLength) return false;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      continue;
    }

    if (ch === "{" || ch === "[") {
      if (justOpened) {
        est += 1 + 2 * depth;
      }
      depth += 1;
      if (depth > maxDepth) return false;
      justOpened = true;
      est += 1;
    } else if (ch === "}" || ch === "]") {
      if (justOpened) {
        justOpened = false;
        depth -= 1;
        est += 1;
      } else {
        depth -= 1;
        est += 1 + 2 * depth + 1;
      }
    } else if (ch === ",") {
      justOpened = false;
      est += 2 + 2 * depth;
    } else if (ch === ":") {
      justOpened = false;
      est += 2;
    } else if (ch === '"') {
      if (justOpened) {
        est += 1 + 2 * depth;
        justOpened = false;
      }
      inString = true;
      est += 1;
    } else {
      if (justOpened) {
        est += 1 + 2 * depth;
        justOpened = false;
      }
      est += 1;
    }

    if (est > maxFormattedLength) return false;
  }

  return true;
}

/**
 * Checks without recursion whether pretty-printing a parsed value with
 * two-space indentation stays within `maxDepth` and `maxFormattedLength`.
 */
function canFormatJsonValue(
  value: unknown,
  maxDepth = MAX_VALUE_DEPTH,
  maxFormattedLength = MAX_DETAIL_FORMATTED_LENGTH,
): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  let est = 0;

  while (stack.length > 0) {
    const [current, depth] = stack.pop()!;
    if (current === null) {
      est += 4;
    } else if (typeof current === "boolean") {
      est += current ? 4 : 5;
    } else if (typeof current === "number") {
      est += Number.isFinite(current) ? String(current).length : 4;
    } else if (typeof current === "string") {
      est += current.length + 2;
    } else if (typeof current === "bigint") {
      est += current.toString().length;
    } else if (Array.isArray(current)) {
      if (current.length === 0) {
        est += 2;
      } else {
        if (depth + 1 > maxDepth) return false;
        est += 2 + current.length * (1 + 2 * (depth + 1)) + (current.length - 1) + 1 + 2 * depth;
        if (est > maxFormattedLength) return false;
        for (let i = current.length - 1; i >= 0; i--) {
          stack.push([current[i], depth + 1]);
        }
      }
    } else if (typeof current === "object") {
      const entries = Object.entries(current);
      const childEntries: [string, unknown][] = [];
      for (const [k, v] of entries) {
        if (v !== undefined) childEntries.push([k, v]);
      }
      if (childEntries.length === 0) {
        est += 2;
      } else {
        if (depth + 1 > maxDepth) return false;
        est += 2 + childEntries.length * (1 + 2 * (depth + 1) + 4) + (childEntries.length - 1) + 1 + 2 * depth;
        if (est > maxFormattedLength) return false;
        for (let i = childEntries.length - 1; i >= 0; i--) {
          const [k, v] = childEntries[i]!;
          est += k.length;
          if (est > maxFormattedLength) return false;
          stack.push([v, depth + 1]);
        }
      }
    }

    if (est > maxFormattedLength) return false;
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
      if (!canFormatJsonText(trimmed)) {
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
    if (!canFormatJsonValue(value)) {
      return {
        text: exactJson(value) ?? JSON.stringify(value),
        className: "text-fg-secondary",
        preserveWhitespace: true,
      };
    }
    const text = exactJson(value, 2) ?? JSON.stringify(value, null, 2);
    return { text, className: "text-fg-secondary", preserveWhitespace: true };
  },
};
