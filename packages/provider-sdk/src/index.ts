/**
 * `@libredb/provider-sdk`: the provider contract of LibreDB Studio (docs/providers/CONTRACT.md). This entry is the whole
 * contract surface: the manifest (`@libredb/provider-sdk/manifest`), the value codec (`@libredb/provider-sdk/values`),
 * the error record's contract (`@libredb/provider-sdk/errors`), the calls (`@libredb/provider-sdk/calls`), the SQL
 * grammar facts, Studio's shared SQL writing functions, the vocabulary of its shared migration DDL functions, the
 * declared column types collector, Studio's SQL span and word readers and the grammar compiler, Studio's statement
 * splitter and its leading and operative keyword readers (`@libredb/provider-sdk/sql`), the row helpers
 * (`@libredb/provider-sdk/rows`), the JSON values a console body is read into, the console grammar and the shell word
 * reader (`@libredb/provider-sdk/console`), the vector family's pure layer (`@libredb/provider-sdk/vector`), the order
 * of object paths (`@libredb/provider-sdk/objects`), the HTTP request a provider dials with
 * (`@libredb/provider-sdk/net`), what an SQL dialect composes agent statements with (`@libredb/provider-sdk/agent`),
 * the bounded XML reader (`@libredb/provider-sdk/xml`), the tokenizer an engine states as data for its editor language
 * with its interpreter (`@libredb/provider-sdk/tokenizer`) and the completions an engine states as data for its editor
 * language with their interpreter (`@libredb/provider-sdk/completion`) and the plan tree a package's plan reader
 * answers with the text plan reader's pieces and the formatters of a plan's amounts (`@libredb/provider-sdk/plan`),
 * each also published under its own name.
 * `ValueTag` reaches this entry through the manifest and the values entries, as the one binding the manifest types
 * declare.
 * Studio's core imports a subpath, never this entry, since this entry also carries the manifest validator.
 * Two subpaths are not carried here: `@libredb/provider-sdk/testing`, the test transport, and
 * `@libredb/provider-sdk/grpc`, the gRPC channel, which loads grpc-js, an optional peer dependency, so a package that
 * imports this entry needs no gRPC driver installed.
 */
export * from "./calls";
export * from "./errors";
export * from "./manifest";
export * from "./values";
export * from "./sql";
export * from "./rows";
export * from "./console";
export * from "./vector";
export * from "./objects";
export * from "./net";
export * from "./agent";
export * from "./xml";
export * from "./tokenizer";
export * from "./completion";
export * from "./plan";
