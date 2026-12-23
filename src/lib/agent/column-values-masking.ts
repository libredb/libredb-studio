/**
 * What the browser asks for of the values of columns, from the person's own masking rules.
 *
 * A masking rule is a regular expression over a whole column name, and the server compares names and runs no
 * expression a person wrote. So only a rule that is a plain name can be left out there, and with any other rule no
 * values are asked for.
 */
import {
  type AgentColumnValuesRequest,
  COLUMN_VALUES_EXCEPT_MAX,
  COLUMN_VALUES_NAME_MAX_CHARACTERS,
} from "@/lib/agent/column-values-request";
import { DEFAULT_MASKING_CONFIG, type MaskingConfig, type MaskingPattern } from "@/lib/data-masking";
import {
  COLUMN_VALUES_RULES_UNREAD_SENTENCE,
  columnValuesNameTooLongSentence,
  columnValuesPatternSentence,
  columnValuesTooManyNamesSentence,
} from "@/lib/own-connections/sentences";

/** The masking rules in force for the person, `off` where none is, `unread` while the server's copy was not read. */
export type MaskingRules = MaskingConfig | "off" | "unread";

/** What a question asks for, or the sentence that says why it asks for no values. */
export type ColumnValuesAnswer = { readonly request: AgentColumnValuesRequest } | { readonly refusal: string };

/**
 * Whether a rule's text matches the column of that name and no other: letters, digits, `_`, space and `-`. `$` is none
 * of them, because it ends a text in an expression.
 */
export const isPlainColumnName = (text: string): boolean => /^[\p{L}\p{M}\p{N}_ -]+$/u.test(text);

/** The texts of a rule that the server does not apply by itself: all of a person's rule, and what a built-in one gained. */
function ownTexts({ id, columnPatterns }: MaskingPattern): string[] {
  const builtin = DEFAULT_MASKING_CONFIG.patterns.find((rule) => rule.id === id);
  return columnPatterns.filter((text) => builtin?.columnPatterns.includes(text) !== true);
}

export function columnValuesOf(rules: MaskingRules): ColumnValuesAnswer {
  if (rules === "off") return { request: { except: [] } };
  if (rules === "unread") return { refusal: COLUMN_VALUES_RULES_UNREAD_SENTENCE };
  const own = rules.patterns.filter(({ enabled }) => enabled).map((rule) => ({ rule, texts: ownTexts(rule) }));
  const pattern = own.find(({ texts }) => !texts.every(isPlainColumnName));
  if (pattern !== undefined) return { refusal: columnValuesPatternSentence(pattern.rule.name) };
  const long = own.find(({ texts }) => texts.some((text) => text.length > COLUMN_VALUES_NAME_MAX_CHARACTERS));
  if (long !== undefined) {
    return { refusal: columnValuesNameTooLongSentence(long.rule.name, COLUMN_VALUES_NAME_MAX_CHARACTERS) };
  }
  const except = [...new Set(own.flatMap(({ texts }) => texts))];
  return except.length > COLUMN_VALUES_EXCEPT_MAX
    ? { refusal: columnValuesTooManyNamesSentence(COLUMN_VALUES_EXCEPT_MAX) }
    : { request: { except } };
}
