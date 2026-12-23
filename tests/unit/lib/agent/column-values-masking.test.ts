/**
 * Which columns a question leaves out of the values it asks for, from the person's masking rules, and the sentence that
 * says why it asks for none.
 */
import { describe, expect, test } from "bun:test";
import { COLUMN_VALUES_EXCEPT_MAX, COLUMN_VALUES_NAME_MAX_CHARACTERS } from "@/lib/agent/column-values-request";
import { columnValuesOf, isPlainColumnName } from "@/lib/agent/column-values-masking";
import { DEFAULT_MASKING_CONFIG, type MaskingConfig, type MaskingPattern } from "@/lib/data-masking";

const rule = (name: string, columnPatterns: string[], over: Partial<MaskingPattern> = {}): MaskingPattern => ({
  id: `custom-${name}`,
  name,
  columnPatterns,
  maskType: "full",
  enabled: true,
  isBuiltin: false,
  ...over,
});

/** The built-in rules with `rules` after them, as the settings store them. */
const withRules = (...rules: MaskingPattern[]): MaskingConfig => ({
  ...DEFAULT_MASKING_CONFIG,
  patterns: [...DEFAULT_MASKING_CONFIG.patterns, ...rules],
});

const pattern = (name: string) => ({
  refusal: `No values are sent, because your masking rule ${name} is a pattern, and only plain column names can be left out.`,
});

describe("isPlainColumnName", () => {
  test.each(["city", "Home_City2", "home city", "home-city", "şehir", "都市"])("%s is a plain name", (text) => {
    expect(isPlainColumnName(text)).toBe(true);
  });

  // `$` ends a text in an expression, so the grid reads `us$` as the column `us`, which a comparison would not leave out.
  test.each(["", ".*name", "city.", "(city)", "city|town", "city?", "[cs]ity", "\\w+", "^city", "us$", "a{2}", "a+"])(
    "%j is none",
    (text) => {
      expect(isPlainColumnName(text)).toBe(false);
    },
  );
});

describe("columnValuesOf", () => {
  test("the built-in rules need no name, because the server applies them in any case", () => {
    expect(columnValuesOf(DEFAULT_MASKING_CONFIG)).toEqual({ request: { except: [] } });
  });

  test("the names of the person's rules are left out, once each", () => {
    expect(columnValuesOf(withRules(rule("Places", ["city", "home town"]), rule("More", ["city", "nick"])))).toEqual({
      request: { except: ["city", "home town", "nick"] },
    });
  });

  test("the texts a person added to a built-in rule are the person's own", () => {
    const [email, ...others] = DEFAULT_MASKING_CONFIG.patterns;
    const changed = (text: string) => ({
      ...DEFAULT_MASKING_CONFIG,
      patterns: [{ ...email, columnPatterns: [...email.columnPatterns, text] }, ...others],
    });
    expect(columnValuesOf(changed("mailbox"))).toEqual({ request: { except: ["mailbox"] } });
    expect(columnValuesOf(changed(".*mail.*"))).toEqual(pattern("Email"));
  });

  test("a rule that is a pattern asks for no values, and the first such rule is named", () => {
    const rules = [rule("Places", ["city"]), rule("Names", ["nick", ".*name"]), rule("Codes", ["code.*"])];
    expect(columnValuesOf(withRules(...rules))).toEqual(pattern("Names"));
  });

  test("a rule that is turned off counts for nothing", () => {
    const off = [rule("Names", [".*name"], { enabled: false }), rule("Places", ["city"], { enabled: false })];
    expect(columnValuesOf(withRules(...off))).toEqual({ request: { except: [] } });
  });

  test("the rules hold also while masking is switched off", () => {
    const off = (...rules: MaskingPattern[]) => ({ ...withRules(...rules), enabled: false });
    expect(columnValuesOf(off(rule("Places", ["city"])))).toEqual({ request: { except: ["city"] } });
    expect(columnValuesOf(off(rule("Names", [".*name"])))).toEqual(pattern("Names"));
  });

  test("rules that were not read ask for no values", () => {
    expect(columnValuesOf("unread")).toEqual({
      refusal: "No values are sent, because your masking rules could not be read from the server yet.",
    });
  });

  test("as many names as a question may leave out are sent, and one more asks for no values", () => {
    const names = Array.from({ length: COLUMN_VALUES_EXCEPT_MAX }, (_, index) => `column_${index}`);
    expect(columnValuesOf(withRules(rule("Many", names)))).toEqual({ request: { except: names } });
    expect(columnValuesOf(withRules(rule("Many", names), rule("One", ["more"])))).toEqual({
      refusal: `No values are sent, because your masking rules hold more than ${COLUMN_VALUES_EXCEPT_MAX} column names.`,
    });
  });

  test("a name as long as one may be is sent, and a longer one asks for no values", () => {
    const longest = "a".repeat(COLUMN_VALUES_NAME_MAX_CHARACTERS);
    expect(columnValuesOf(withRules(rule("Long", [longest])))).toEqual({ request: { except: [longest] } });
    expect(columnValuesOf(withRules(rule("Long", [`${longest}a`])))).toEqual({
      refusal: `No values are sent, because your masking rule Long holds a column name longer than ${COLUMN_VALUES_NAME_MAX_CHARACTERS} characters.`,
    });
  });
});
