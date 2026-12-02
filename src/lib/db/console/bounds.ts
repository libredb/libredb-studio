/**
 * The console text's size in UTF-8 bytes, the unit every console bound is stated in: the SDK's console entry
 * (`@libredb/provider-sdk/console`), re-exported here so core's console modules and the legacy providers keep one
 * import path and count as a provider package built on the same SDK version does.
 */
export { exceedsUtf8Bytes, utf8ByteLength } from "@libredb/provider-sdk/console";
