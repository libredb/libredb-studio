/**
 * What a question says about the columns whose values may not go to the model, `columnValues` of
 * `POST /api/agent/runs`. The panel writes it and the route bounds it, so both read these names here.
 */

/** The most column names one question may leave out. */
export const COLUMN_VALUES_EXCEPT_MAX = 500;

/** The most characters one of those names may have. */
export const COLUMN_VALUES_NAME_MAX_CHARACTERS = 128;

/**
 * The columns the deployment's masking rules name beside the built-in ones, compared in any letter case. That it is there says the rules were
 * read, so a question without it is answered without values.
 */
export interface AgentColumnValuesRequest {
  readonly except: readonly string[];
}
