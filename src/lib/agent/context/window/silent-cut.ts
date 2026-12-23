/**
 * Whether a reply was made from a part of the request, on a server that drops what does not fit without an error (#3884).
 *
 * Such a server reports the size of what it read. The size of what was sent is an estimate, because the model's
 * tokenizer is not known, and for requests that were read whole that estimate was between 0.83 and 1.35 of the real
 * count. So a whole request is reported with at least 74% of it, and 40% leaves room for a tokenizer that was not
 * measured. A cut is far below: 60 of about 6,400 tokens on an Ollama that served 4,096.
 */
const LEAST_PERCENT_READ = 40;

/** `reportedTokens` is judged only where the server reported one. Zero is how a server leaves the size out. */
export function isSilentCut(sentTokens: number, reportedTokens: number | undefined): reportedTokens is number {
  if (reportedTokens === undefined || reportedTokens === 0) return false;
  return reportedTokens * 100 < sentTokens * LEAST_PERCENT_READ;
}
