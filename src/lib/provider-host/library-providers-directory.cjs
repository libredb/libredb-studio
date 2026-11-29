// The published library's bundled providers directory: `providers/` beside this file. The library's build places this
// file at the root of its dist, beside the `providers/` directory the place step copies there
// (scripts/library-providers.ts), and the library's chunks load it as an external file, so `__dirname` is the dist's
// own directory under both formats a host loads; an ES module chunk could not name its directory, since the library's
// build target empties `import.meta`.
//
// In a checkout it names `src/lib/provider-host/providers`, which does not exist and which no checkout code reads: the
// tests of the library's admission (src/lib/provider-host/library-admission.ts) hand it a directory of their own.
//
// A CommonJS file, so require() is its only import form.
/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

const { join } = require("node:path");

module.exports = { libraryProvidersDirectory: join(__dirname, "providers") };
