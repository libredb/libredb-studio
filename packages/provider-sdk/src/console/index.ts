/**
 * The console entry: the JSON values a console body is read into, each number kept as the text it was typed as
 * (`taggedNumber`, `isTaggedInt`, `isTaggedFloat`, `checkIntRange`, `toJsonText`). The tags are instances of two
 * classes private to ./tagged-json, checked by class, so a tag is read as one only by the module instance that built
 * it: Studio's console parser and the vector family's readers (`@libredb/provider-sdk/vector`) both read this entry.
 * Each export is pure and names no engine, and the entry imports nothing outside its own directory, so it loads in a
 * browser as on a server.
 */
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
