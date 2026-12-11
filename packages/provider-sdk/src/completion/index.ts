/**
 * `@libredb/provider-sdk/completion`: what the editor's completion offers in an engine's editor language, stated as
 * data (the manifest's `editor.language.completionData`), and the one interpreter that reads it. No package code runs:
 * the cursor's position is read by SDK code the browser already runs, the language's own tokenizer
 * (`@libredb/provider-sdk/tokenizer`) for a statement language and the shell word reader
 * (`@libredb/provider-sdk/console`) for a command line.
 *
 * - `completionRefusals(data, tokenizerData)`: every rule a table breaks, each with a JSON Pointer into it; the
 *   manifest validator refuses a manifest by the same rules, so the two cannot disagree.
 * - `compileCompletions(data, tokenizerData)`: the table compiled, or a `CompletionDataError` naming every refusal.
 * - `composeCompletionData(data)`: the table with each member it may leave out read at its absent reading, the one form
 *   every reader reads; the refusals and the compiler compose the table they are handed themselves.
 * - `completionItemsAt(compiled, text, offset, objects)`: the items offered at `offset` of `text` with the editor's
 *   schema objects, and the offset the replaced text starts at.
 * - `spelledName(list, segments)`: the text a name list's offered name inserts for an object of the path `segments`,
 *   written by the one writer the items are written by, or undefined where the list has no spelling of it; a list
 *   writing the object's own name spells no path and throws. The agent's grounding writes an object's address by it
 *   where the engine's object model names the list (`addressNameList`).
 *
 * Only the text before the cursor is read, and nothing where it is longer than `COMPLETION_MAX_TEXT` code units; a
 * table is at most `COMPLETION_MAX_BYTES` bytes of canonical JSON. Items scale with the schema objects the editor holds.
 *
 * A statement language (`positions`). The text before the cursor is split into lines at CRLF, CR and LF, as Monaco
 * splits it, and read line by line through the language's compiled tokenizer from its initial state; the last line is
 * traced match by match (`traceEditorLine`), and the state at the cursor is the state after its last match, with no
 * line end applied, since the line goes on past the cursor. For each position in order, the text being typed is found:
 * - where the cursor is in a nested state, the position must list it in `typed.open`, and the match on the last line
 *   that pushed it, with everything after it, is the text; a nested state entered on an earlier line would put a line
 *   break in the text, so then nothing is offered at all;
 * - otherwise, walking back from the cursor, a match whose token is one of `typed.tokens` or whose text is one of
 *   `typed.texts` is part of the text: with `run` false at most the last match, with `run` true every such match back
 *   to the first that is not one; with `run` true the matches before an open nested state's push join it the same
 *   way. The text may be empty.
 * The position matches where the state the text starts in, the state before its first match or the state at the
 * cursor for an empty text, is a main state its `states` list, with no nested state above it. The first position that
 * matches answers with its offers, in order; where none matches nothing is offered. So a comment or a string offers
 * nothing because the grammar is then in a state no position lists, never by a rule of this entry's own.
 *
 * A call's string arguments (`arguments`, beside `positions`), for a language whose strings, comments and calls are
 * written as JavaScript writes them, read first. The text before the cursor is read once, left to right: strings
 * between `"`, `'` or a backtick with backslash escapes, `//` and slash-star comments, and brackets. Where the cursor is
 * in a string, the innermost open call is the name written before its parenthesis, and its argument the number of commas
 * at its own level; the first argument that lists the call and the place offers its words and its names' plain text,
 * each escaped for the quote the string opened with, replacing the string's text so far, and nothing where that holds a
 * line break. In any other string, and in a comment, nothing is offered; elsewhere the positions are read.
 *
 * The offers. `words`: each word of the list, its label and insert text the word, with the list's kind and detail.
 * `names`: each object of the schema whose kind is one of the list's `objectKinds`, in the schema's order, each written
 * name once: its segments (its path, or its name where it has none; all of them joined by `join`, the first or the
 * last; or, under segments `name`, the object's own name and never its path), between `prefix` and `suffix`. A
 * delimited quote writes each segment between `open` and `close`, each character an escape names as the escape's
 * text; a segment holding the close character with no escape of it, which would end the quoting there, or another C0 control character or DEL, or a lone surrogate, has no spelling and its
 * object is not offered. The shell-word quote writes prefix, segments and suffix
 * as one word by `quoteShellWord`, and a name holding a carriage return, a NUL or a lone surrogate is not offered.
 * `label`: `inserted` labels the item with its insert text, `plain` with the text unquoted. Under a delimited quote an
 * item's filter text is its insert text where the typed text opens with the quote's `open`, else its plain text; under
 * shell-word it has none. `columns`: the columns of the objects its name list reads, each column name once, in the
 * schema's order, those of a type in `omitTypes` left out, each written and labelled as a one-segment name, with the
 * detail `typeDetails` states for its type, else `detail`.
 *
 * A command line (`commandLine`). The text being typed is the run of the text before the cursor holding no space, tab
 * or line break, and nothing is offered where it holds a quote or a backslash. The text before it is read by
 * `readShellCommand`, and a refusal offers nothing; one leading unquoted prompt word of `lead.prompts`, then the
 * unquoted `lead.word`, are stripped. An option word begins with `-`, is longer than `-` alone, and spells its name, up
 * to and including its first `=`, unquoted; a plain word is any other word but the value of a value-taking global flag
 * written without `=`. The plain words in order name the command whose `path` they begin with. Then, the first that
 * applies:
 * 1. a typed text opening with the `prefix` of a name list some command takes as its positional: that list's names
 *    where the named command takes it, the word before is no value-taking flag, and no `suffix` follows the prefix in
 *    the typed text; else nothing;
 * 2. after a value-taking flag written without `=` (a global flag first, else the command's): its `values`, of kind
 *    value, else its `names`' names, else nothing;
 * 3. no plain word yet: nothing where the typed text opens with `-`, else the `starts` list's words, replacing from the
 *    lead word where one stands before the cursor;
 * 4. plain words that begin a command's path and name none: nothing where the typed text opens with `-`, else the next
 *    path words of every command they begin, each once, of kind keyword;
 * 5. a command named and a typed text opening with `-`: its flags, then the `offered` global flags, each not yet given
 *    (an option word's name before its `=`), of kind property;
 * 6. a command named that takes a positional: that list's names; otherwise nothing.
 * Where the replaced text would hold a line break, nothing is offered.
 *
 * It imports nothing but its own files, the tokenizer entry, the shell word reader, the canonical JSON text, the UTF-8
 * byte count, the manifest's generated types and the leaf table of absent readings, so it loads in a browser as on a
 * server, and a package's own tests run the completion the browser runs (the testing entry's
 * `checkDeclaredCompletions` holds a table to the legacy function it replaces).
 */
export type { CompiledCompletions } from "./compile";
export { compileCompletions } from "./compile";
export { type ComposedEditorCompletion, composeCompletionData } from "./compose";
export { type CompletionAnswer, COMPLETION_MAX_TEXT, completionItemsAt } from "./items";
export { type CompletionItem, type CompletionSchemaObject, spelledName } from "./names";
export {
  COMPLETION_MAX_BYTES,
  CompletionDataError,
  type CompletionRefusal,
  type CompletionRefusalRule,
  completionRefusals,
} from "./refusals";
