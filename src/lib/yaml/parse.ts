/**
 * The one YAML parse of core: a text to a `yaml` Document, through the parser entry Studio has reviewed.
 *
 * The `yaml` package ships two builds of the same parser. Its exports map serves the Node build under the "node"
 * condition and its own browser build under "default", with no subpath that reaches the browser build, so a plain
 * import from "yaml" on the server always loads the Node build. The browser build reads no environment switch and
 * imports nothing, and nothing it does reaches stdout or stderr. This module parses through
 * ./yaml-entry.generated.mjs, that browser build bundled into one file by scripts/generate-yaml-entry.mjs, which
 * refuses a bundle that reads `process` or imports anything; the file's banner states the package, its version and its
 * licence. A relative import of a file in src/ resolves the same way under bun, Next.js, tsup and the extension's
 * esbuild, so no build config names it.
 *
 * Nothing here writes to a stream: `logLevel: "error"` keeps every warning in `doc.warnings` and prints none.
 * A `!!binary` scalar answers a Buffer, as the Node build answers it (the browser build answers a Uint8Array): the
 * binary tag below is the Node build's resolve, so a caller's answers and sentences are those it always had.
 *
 * tests/unit/yaml-parse-census.test.ts keeps every other core file from parsing YAML, and
 * tests/unit/yaml-entry-generated.test.ts holds the generated entry to a fresh generation.
 */
import { Buffer } from "node:buffer";
import type { ScalarTag, Tags } from "yaml";
import { parseDocument, YAMLError } from "./yaml-entry.generated.mjs";

export { YAMLError };

const BINARY: ScalarTag = {
  identify: (value) => value instanceof Uint8Array,
  default: false,
  tag: "tag:yaml.org,2002:binary",
  resolve: (src) => Buffer.from(src, "base64"),
};

const withBinary = (tags: Tags): Tags => [
  BINARY,
  ...tags.filter((tag) => typeof tag === "string" || tag.tag !== BINARY.tag),
];

/** `text` as one Document; its errors and warnings are in `doc.errors` and `doc.warnings`, and none is printed. */
export function parseYamlDocument(text: string) {
  return parseDocument(text, { logLevel: "error", customTags: withBinary });
}
