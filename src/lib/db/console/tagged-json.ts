/**
 * The JSON values a console body is read into (vector-family spec 3.4): the SDK's console entry
 * (`@libredb/provider-sdk/console`), re-exported here so core's console parser, its readers and the legacy providers
 * keep one import path and build and read the same tags a provider package built on the same SDK version does. A tag
 * is checked by class, so every reader reads the SDK's module, never a copy.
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
} from "@libredb/provider-sdk/console";
