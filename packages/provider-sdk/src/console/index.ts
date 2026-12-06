/**
 * The console entry: the grammar of an HTTP-shaped console text and the JSON values its body is read into.
 *
 * The tagged JSON values keep each number as the text it was typed as (`taggedNumber`, `isTaggedInt`,
 * `isTaggedFloat`, `checkIntRange`, `toJsonText`). The tags are instances of two classes private to ./tagged-json,
 * checked by class, so a tag is read as one only by the module instance that built it: Studio's console parser and
 * the vector family's readers (`@libredb/provider-sdk/vector`) both read this entry.
 *
 * The grammar is a console's dialect and route table as data (./dialect), the text's size in UTF-8 bytes (./bounds),
 * the line tokeniser an editor draws with (./lexer), the one reader of a text against a route table (./parser), the
 * sentence for a route a console refuses (./route-pattern) and the readers of a tagged body (./tagged-readers). The
 * shell word reader (./shell-words) reads one command line as words by the POSIX shell's quoting: its refusals of
 * text a shell would expand or reject, the line tokeniser an editor draws a command line with, and the quoting of a
 * word that reads back as itself; Studio's command line consoles and a package's read the same module. A
 * refusal is a plain `Error`, `RequestRefusal`, or its subclass `ConsoleRefusal` naming the grammar's rule, its
 * sentence and its place, which a provider raises at its own error edge as the kind it chooses.
 *
 * Each export is pure and names no engine, and the entry imports nothing outside its own directory, so it loads in a
 * browser as on a server.
 */
export { exceedsUtf8Bytes, utf8ByteLength } from "./bounds";
export {
  type ConsoleDialectSpec,
  type ParamKind,
  type QueryKeySpec,
  RequestRefusal,
  type RouteClass,
  type RouteSpec,
  type ValidationPhase,
} from "./dialect";
export {
  type ConsoleLineState,
  consoleLineStatesEqual,
  type ConsoleToken,
  type ConsoleTokenKind,
  INITIAL_CONSOLE_STATE,
  tokenizeLine,
} from "./lexer";
export {
  ConsoleRefusal,
  type ConsoleRefusalCode,
  type ConsoleRequest,
  type ConsoleText,
  consoleTokens,
  parseConsole,
  readConsoleBody,
} from "./parser";
export { type RefusedRouteClass, refusedRouteSentenceFor, routePatternMatches } from "./route-pattern";
export {
  INITIAL_SHELL_LINE_STATE,
  quoteShellWord,
  readShellCommand,
  type ShellLineState,
  type ShellQuote,
  type ShellReading,
  type ShellRefusal,
  type ShellRefusalCode,
  type ShellSection,
  type ShellToken,
  type ShellTokenKind,
  type ShellWord,
  shellLineStatesEqual,
  tokenizeShellLine,
} from "./shell-words";
export { hasValue, isTaggedObject, kindOf, shownText, taggedReaders } from "./tagged-readers";
export {
  checkIntRange,
  type IntRange,
  isTaggedFloat,
  isTaggedInt,
  type TaggedFloat,
  type TaggedInt,
  type TaggedJson,
  type TaggedObject,
  taggedNumber,
  toJsonText,
} from "./tagged-json";
