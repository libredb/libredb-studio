/**
 * The numbers and fixed names the oxia command language reads (SB1-11), in one pure module.
 *
 * The command table and its parser read them, and the provider's modules read the same ones from here; the module
 * imports nothing. The provider's own numbers (its receive caps, limiter options, deadlines, the admin port and the TLS
 * server name) stay in the package's src/constants.ts, and no module restates one.
 */
/** The data server's public port, the CLI's default. */
export const OXIA_DEFAULT_PORT = 6648;
/** Keys under this prefix are Oxia's own internal records; no surface of Studio reads them. */
export const OXIA_INTERNAL_PREFIX = "__oxia/";
/** `list --limit` when the command names none. */
export const OXIA_LIST_DEFAULT_LIMIT = 500;
/** `range-scan --limit` when the command names none. */
export const OXIA_SCAN_DEFAULT_LIMIT = 100;
/** The largest `--limit` a console command may ask: Studio's default query limit, 500. */
export const OXIA_MAX_LIMIT = 500;
/** Bytes of one console command's text. */
export const OXIA_MAX_TEXT_BYTES = 65_536;
/** Characters of a typed word a sentence echoes; never more. */
export const OXIA_ECHO_WORD_CHARS = 40;
