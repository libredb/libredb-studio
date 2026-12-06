/**
 * The texts the s3api language's two readers are checked over, the agent's request reader and the confirmation reader:
 * the seeds, which the SDK's corpus generator reads as written, pumps and mutates, and the tokens it pumps and joins
 * (`requestReaderCorpus`, `confirmationReaderCorpus`).
 *
 * The seeds are tests/fixtures/reader-seeds.json, written by the lane's generator, never typed: every agent statement
 * of the legacy agent-boundary and agent-scope captures, and every string literal of the package's console-commands,
 * console-lexer, console-paths, console-statement-language, console-generators, agent-statement and agent-boundary
 * tests, each of 1 to 4,096 code units; then the texts below, one or more for each rule either reader refuses by,
 * written here with every character past ASCII as an escape. tests/fixtures/legacy-fingerprints.json and
 * legacy-confirmation.json hold the legacy readers' verdicts over the corpora these options build.
 *
 * The confirmation reader's corpus pumps each seed to the language's 65,536 bytes and to half of that, so it takes the
 * boundary statements and the rule texts as seeds and leaves out the console tests' texts; those reach the
 * confirmation reader through the request corpus, which its parity test reads too (`confirmation.test.ts`).
 */
import type { ConfirmationReaderCorpusOptions, RequestReaderCorpusOptions } from "@libredb/provider-sdk/testing";
import seeds from "../fixtures/reader-seeds.json" with { type: "json" };

/** One text or more for each rule, admitted forms beside them. */
const RULE_SEEDS: readonly string[] = [
  // admitted: the six reads, with and without aws, flags in either spelling and order
  "aws s3api list-buckets",
  "s3api list-buckets",
  "aws s3api head-bucket --bucket sales",
  "aws s3api head-bucket --bucket=sales",
  "aws s3api get-bucket-location --bucket sales",
  "aws s3api get-bucket-versioning --bucket sales",
  "aws s3 ls s3://sales --recursive --summarize",
  "aws s3 ls s3://sales/ --summarize --recursive",
  "aws s3api head-object --bucket sales --key 2026/orders.csv",
  "s3api head-object --key=2026/orders.csv --bucket=sales",
  "aws s3api head-object --bucket sales --key 'a key with spaces.csv'",
  "aws s3api head-object --bucket sales --key k\u00fcche/\u00e9t\u00e9.csv",
  // empty: no operation
  "aws s3",
  "aws s3api",
  // request: the console parser's refusals, and nul: a NUL in a name
  "aws s3 ls s3://Bad_Bucket/",
  "aws s3api head-object --bucket sales",
  "aws s3api head-object --bucket sales --key",
  "aws s3 ls 's3://sales/never closed",
  "aws s3 ls s3://sales/ | head",
  "aws s3 ls s3://sales/ > out.txt",
  "AWS_PROFILE=x aws s3 ls",
  "aws s3 ls s3://sales/ ^",
  "aws s3api head-object --bucket sales --key a\u0000b",
  "aws s3api head-object --bucket sales --bucket other --key k",
  "aws s3api head-object --bucket sales --key file://local.txt",
  "aws s3api head-object --bucket sales --key /../../etc",
  // metadata-only: outside the table; filter: a filter or a start position; listing: a key listing
  "aws s3api list-objects-v2 --bucket sales",
  "aws s3api list-object-versions --bucket sales",
  "aws s3api get-object-tagging --bucket sales --key k",
  "aws s3api get-object --bucket sales --key k out.csv",
  "aws s3 cp s3://sales/a .",
  "aws s3 rm s3://sales/a",
  "aws s3 presign s3://sales/a",
  "preview s3://sales/a.csv",
  "aws ec2 describe-instances",
  "help",
  "aws s3 ls",
  "aws s3 ls s3://sales/",
  "aws s3 ls s3://sales/2026/ --recursive --summarize",
  "aws s3api list-objects-v2 --bucket sales --prefix 2026/",
  "aws s3api list-buckets --bucket-name-prefix s",
  "aws s3api list-objects-v2 --bucket sales --starting-token abc",
  // arguments: a flag or option an agent read does not take
  "aws s3api list-buckets --max-items 5",
  "aws s3api head-bucket --bucket sales --region eu-west-1",
  "aws s3api head-bucket --bucket sales --endpoint-url http://127.0.0.1:9001",
  "aws s3api head-object --bucket sales --key k --version-id v",
  "aws s3 ls s3://sales --recursive --summarize --human-readable",
  "aws s3api head-bucket --bucket sales --no-such-flag",
  "aws s3api head-bucket --buck sales",
  "aws s3api head-bucket -- --bucket sales",
  "aws --output json s3api list-buckets",
  "aws --profile x s3api list-buckets",
  // past ASCII and invisible characters, which a key may hold
  "aws s3api head-object --bucket sales --key 'a\u202eb'",
  "aws s3api head-object --bucket sales --key 'a\u2028b'",
  "aws s3api head-object --bucket sales --key 'x\u200by'",
  "aws s3api head-object --bucket sales --key 'line\nbreak'",
  "aws s3api head-object --bucket sales --key 'carriage\rreturn'",
];

/** The pieces of an AWS CLI command a request is built from. */
const TOKENS: readonly string[] = [
  "aws",
  "s3",
  "s3api",
  "ls",
  "cp",
  "rm",
  "preview",
  "list-buckets",
  "head-bucket",
  "get-bucket-location",
  "get-bucket-versioning",
  "head-object",
  "list-objects-v2",
  "get-object",
  "--bucket",
  "--key",
  "--recursive",
  "--summarize",
  "--prefix",
  "--delimiter",
  "--starting-token",
  "--max-items",
  "--region",
  "--endpoint-url",
  "--output",
  "--",
  "=",
  "sales",
  "s3://sales/",
  "s3://sales/2026/a.csv",
  "2026/orders.csv",
  "'quoted key'",
  '"double quoted"',
  "\\",
  "'",
  '"',
  "|",
  ">",
  ";",
  "&",
  "$x",
  "`",
  "^",
  "#",
  " ",
  "\t",
  "\r",
  "\n",
  "\u00e9",
  "\u0000",
  "\u202e",
];

export const READER_CORPUS: Omit<RequestReaderCorpusOptions, "maxCharacters"> & { readonly maxCharacters: 4096 } = {
  seeds: [...seeds.boundary, ...seeds.consoleTests, ...RULE_SEEDS],
  tokens: TOKENS,
  maxCharacters: 4096,
  seed: 1,
};

/** The confirmation reader's corpus options, bound by the language's 65,536 bytes. */
export const CONFIRMATION_CORPUS: ConfirmationReaderCorpusOptions & { readonly maxTextBytes: 65_536 } = {
  seeds: [...seeds.boundary, ...RULE_SEEDS],
  tokens: TOKENS,
  maxTextBytes: 65_536,
  seed: 1,
};
