/**
 * The shared matching of a credential's forms held to realistic text: every captured answer and record under Studio's
 * tests/fixtures and the driver error corpus, read at run time. A `legacy-` file is a parity record of a legacy
 * implementation, the statements, tokens, verdicts and declarations Studio itself wrote, some of them mutated on
 * purpose, and no server's text, so it is not read. An engine's captured server answers are its provider package's own
 * test fixtures, which a published package does not carry and Studio's tests do not read; the property over them
 * belongs to the provider plugins repository, where each package holds its own copy of this rule and its own captures.
 *
 * A generated credential of any common shape withholds none of them. For a word the texts themselves use, reading a
 * text through its JSON string escapes withholds nothing the text as written, or as the logger writes it without the
 * control characters it drops (`withoutDroppedControls`), does not already hold. The logger's text is what a log line
 * shows, so a word a dropped control character splits is withheld rightly, and a planted text holds that case whatever
 * the corpus holds. Every text the base64 offset forms withhold holds the word base64-encoded behind a prefix, its
 * first character tolerated in the top bits the prefix's characters carry; Studio's fixtures hold no binary payload's
 * capture, so a planted text holds that case for every sampled word, beside any corpus text the forms add.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { holdsSecretForm, secretForms, serverText } from "@/lib/db/utils/server-text";
import { withoutDroppedControls } from "@/lib/logged-text";
import { CORPUS_MESSAGES } from "../../fixtures/driver-errors/corpus";

const ROOT = join(import.meta.dir, "../../..");
const FIXTURES = join(ROOT, "tests", "fixtures");
const MAX_FILE_BYTES = 2 * 1024 * 1024;
/**
 * The words sampled from the corpus, spread evenly over its sorted words, so the readings and the offset check each
 * meet words the texts really use.
 */
const WORD_COUNT = 200;

/**
 * The texts that read nothing were the corpus empty or its reading broken: 10,815 distinct texts were measured on
 * 2026-12-12, once the provider packages' fixtures left the corpus, so the bound, about half of that, is far from it
 * and from zero.
 */
const MIN_CORPUS_TEXTS = 5_000;

/** Every JSON string value and every line of a captured body, trimmed, 8 to 65,536 characters, each once. */
function corpus(): string[] {
  const texts = new Set<string>();
  const add = (value: string) => {
    const text = value.trim();
    if (text.length >= 8 && text.length <= 64 * 1024) texts.add(text);
  };
  const walk = (value: unknown): void => {
    if (typeof value === "string") add(value);
    else if (Array.isArray(value)) for (const item of value) walk(item);
    else if (value !== null && typeof value === "object") for (const item of Object.values(value)) walk(item);
  };
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir).sort()) {
      const path = join(dir, entry);
      const info = statSync(path);
      if (info.isDirectory()) visit(path);
      else if (info.size <= MAX_FILE_BYTES && /\.(json|txt|log|ndjson)$/.test(entry) && !entry.startsWith("legacy-")) {
        const raw = readFileSync(path, "utf8");
        if (entry.endsWith(".json")) {
          try {
            walk(JSON.parse(raw));
          } catch {
            // A file named .json that holds no single JSON value is read by its lines only, as every other body is.
          }
        }
        for (const line of raw.split("\n")) add(line);
      }
    }
  };
  for (const message of CORPUS_MESSAGES) add(message);
  visit(FIXTURES);
  return [...texts];
}

const texts = corpus();

const pick = (alphabet: string, length: number) =>
  Array.from(crypto.getRandomValues(new Uint32Array(length)), (value) => alphabet[value % alphabet.length]).join("");
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const ALNUM = `${LOWER}${LOWER.toUpperCase()}0123456789`;

/** Words of 6 to 12 lowercase letters the texts use, spread evenly over their sorted list. */
function corpusWords(): string[] {
  const words = new Set<string>();
  for (const text of texts) for (const match of text.matchAll(/\b[a-z]{6,12}\b/g)) words.add(match[0]);
  const sorted = [...words].sort();
  const step = sorted.length / WORD_COUNT;
  return Array.from({ length: WORD_COUNT }, (_, index) => sorted[Math.floor(index * step)]);
}

const unpadded = (value: string) => Buffer.from(value, "utf8").toString("base64").replace(/=+$/, "");

/**
 * Whether a run of the base64 alphabet decodes, at some alignment, to the word's bytes after its first, preceded by a
 * byte that agrees with its first byte in the low 4 bits. The run is decoded to its end: a final group of two or three
 * characters holds one or two whole bytes, the way unpadded base64 and a run cut before its `=` padding end.
 */
function holdsWordAtOffset(run: string, word: string): boolean {
  const bytes = Buffer.from(word, "utf8");
  const tail = bytes.subarray(1);
  for (let align = 0; align < 4; align++) {
    const decoded = Buffer.from(run.slice(align), "base64");
    for (let at = decoded.indexOf(tail, 1); at !== -1; at = decoded.indexOf(tail, at + 1)) {
      if ((decoded[at - 1] & 0x0f) === (bytes[0] & 0x0f)) return true;
    }
  }
  return false;
}

/**
 * Texts holding `word` base64-encoded behind a one-byte and behind a two-byte prefix, as a binary payload's capture
 * does: the case the offset forms exist for, planted for every sampled word. The label before the run is shorter than
 * any sampled word, so it never holds the word as written: a label of six letters or more is itself a word the sample
 * can draw once the fixtures change.
 */
function plantedOffsetTexts(word: string): string[] {
  return ([1, 2] as const).map(
    (offset) => `blob ${Buffer.concat([Buffer.alloc(offset, 0xa5), Buffer.from(word, "utf8")]).toString("base64")}`,
  );
}

/**
 * Each pair of a word and a text its forms withhold through a reading while neither the text as written nor the text
 * as the logger writes it holds one of them, the text printed as a JSON string so its control characters show.
 */
function addedByReadings(words: readonly string[], candidates: readonly string[]): [string, string][] {
  const added: [string, string][] = [];
  for (const word of words) {
    const forms = secretForms([word]);
    for (const text of candidates) {
      const logged = withoutDroppedControls(text);
      if (holdsSecretForm(text, forms) && !forms.some((form) => text.includes(form) || logged.includes(form))) {
        added.push([word, JSON.stringify(text)]);
      }
    }
  }
  return added;
}

describe("the shared matching on realistic server text", () => {
  test("the corpus is the captured server text it is meant to be", () => {
    expect(texts.length).toBeGreaterThan(MIN_CORPUS_TEXTS);
  });

  test("withholds no text for a generated credential of any common shape", () => {
    const credentials = Array.from({ length: 20 }, () => [
      crypto.randomUUID(),
      pick(ALNUM, 12),
      `${pick(ALNUM, 5)}"\\<>&/${pick(ALNUM, 5)}`,
      pick(`${ALNUM}-_`, 24),
      pick(LOWER, 8),
    ]).flat();
    const forms = secretForms(credentials);
    const held = texts.filter((text) => holdsSecretForm(text, forms));
    expect(held.slice(0, 5)).toEqual([]);
  }, 60_000);

  const words = corpusWords();

  test("the readings withhold no text for a word the texts use unless the text as written, or as the logger writes it, already holds one of its forms", () => {
    const readable = texts.filter((text) =>
      /\\(?:u[0-9a-fA-F]{4}|["\\/bfnrt])|[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text),
    );
    expect(readable.length).toBeGreaterThan(1_000);
    expect(addedByReadings(words, readable).slice(0, 5)).toEqual([]);
  }, 60_000);

  test("a word split by a control character the logger drops is withheld, and the property reads it as the logger writes it", () => {
    const failures: [string, string, string][] = [];
    for (const word of words) {
      const text = `name "${word.slice(0, 3)}\u0007${word.slice(3)}"`;
      const forms = secretForms([word]);
      const shown = JSON.stringify(text);
      if (forms.some((form) => text.includes(form))) failures.push([word, shown, "holds a form as written"]);
      if (serverText(text, forms) === text) failures.push([word, shown, "not withheld"]);
      for (const [, added] of addedByReadings([word], [text])) failures.push([word, added, "reported"]);
    }
    expect(failures.slice(0, 5)).toEqual([]);
  });

  test("the property still reports a JSON escape reading that adds a form the text as written and the logger's text lack", () => {
    const missed: [string, string[]][] = [];
    for (const word of words) {
      const hex = word.charCodeAt(3).toString(16).padStart(4, "0");
      const planted = [
        `name "${word.slice(0, 3)}\\u${hex}${word.slice(4)}"`,
        `name "${word.slice(0, 3)}\\u00\u0007${hex.slice(2)}${word.slice(4)}"`,
      ];
      const reported = addedByReadings([word], planted).map(([, text]) => text);
      if (reported.length !== planted.length) missed.push([word, reported]);
    }
    expect(missed.slice(0, 5)).toEqual([]);
  });

  test("the offset check reads a word whose last bytes sit in the run's final partial group", () => {
    // Unpadded base64 of 14 bytes ends in a two-character group that holds the word's last byte, as a captured MQTT
    // payload ending in a client id does.
    const run = unpadded("libredb-record");
    expect(run.length % 4).not.toBe(0);
    expect(holdsWordAtOffset(run, "record")).toBe(true);
  });

  test("a text the offset forms add holds the word base64-encoded behind a prefix", () => {
    const joined = texts.join("\n");
    const starts: number[] = [];
    let position = 0;
    for (const text of texts) {
      starts.push(position);
      position += text.length + 1;
    }
    const textAt = (index: number) => {
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (starts[middle] <= index) low = middle;
        else high = middle - 1;
      }
      return low;
    };
    const unexplained: [string, string][] = [];
    const plantedMissed: [string, string][] = [];
    for (const word of words) {
      const before = [word, unpadded(word), encodeURIComponent(word)];
      const offsetForms = secretForms([word]).filter((form) => !before.includes(form));
      for (const text of plantedOffsetTexts(word)) {
        const runs = text.match(/[A-Za-z0-9+/]+/g) ?? [];
        const explained = offsetForms.some((form) =>
          runs.some((run) => run.includes(form) && holdsWordAtOffset(run, word)),
        );
        const withheld = serverText(text, secretForms([word])) !== text;
        if (before.some((value) => text.includes(value)) || !explained || !withheld) plantedMissed.push([word, text]);
      }
      const seen = new Set<number>();
      for (const form of offsetForms) {
        for (let at = joined.indexOf(form); at !== -1; at = joined.indexOf(form, at + 1)) {
          const index = textAt(at);
          if (seen.has(index)) continue;
          seen.add(index);
          const text = texts[index];
          if (before.some((value) => text.includes(value))) continue;
          expect(serverText(text, secretForms([word]))).not.toBe(text);
          const runs = text.match(/[A-Za-z0-9+/]+/g) ?? [];
          if (!runs.some((run) => run.includes(form) && holdsWordAtOffset(run, word))) unexplained.push([word, text]);
        }
      }
    }
    expect(unexplained.slice(0, 5)).toEqual([]);
    expect(plantedMissed.slice(0, 5)).toEqual([]);
  }, 60_000);
});
