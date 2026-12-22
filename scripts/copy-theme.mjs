/**
 * Stage the package's one stylesheet, `dist/styles.css`, after tsup has built the JavaScript.
 *
 * The published JavaScript imports no stylesheet: tsup.config.ts loads every `.css` import as an empty module,
 * because Node cannot load a `.css` import and a host that imported the package under Node would fail on it. So
 * the CSS a host needs reaches it through the one documented import, `@libredb/studio/styles.css`, which this
 * script writes as four parts:
 *
 * - first the line `@layer theme, base, xyflow, components, utilities;`, the cascade layer order React Flow 13 asks
 *   for: its stylesheet sits in the `xyflow` layer, which must rank after Tailwind's `base`, so the preflight does not
 *   undo the diagram's base styles, and before `utilities`, so a utility class on the diagram still wins. Layers rank
 *   by the order they are first named, so this line decides only when it is the first to name them: a host stylesheet
 *   that imports Tailwind before this file has named the others already, and `xyflow` then ranks after `utilities`,
 *   which is where React Flow 12's unlayered styles ranked. A host that wants the documented order writes the same
 *   line before its own `@import "tailwindcss";`;
 * - then the line `@import "@xyflow/react/dist/style.css";`, the ER diagram's base styles, which the diagram's
 *   own `import` brought before; the host's bundler resolves it from the package's location, and an `@import`
 *   redistributes none of xyflow's text;
 * - then the lines `@source "./*.mjs";` and `@source not "./providers";`, which tell the host's Tailwind CSS where
 *   the class names of the workspace's markup are: Tailwind's automatic source detection skips `node_modules`, so
 *   without them a host that imports this stylesheet into its Tailwind entry generates none of those utilities. A
 *   source written in an imported stylesheet resolves from that stylesheet's own folder, so `./*.mjs` names the ES
 *   module chunks at the root of `dist/`. When the package sits under the folder Tailwind's automatic source
 *   detection scans, as in a plain npm, bun or pnpm install, naming a path in it lifts the `node_modules` ignore for
 *   the whole folder whatever the glob says (measured on Tailwind CSS 4.0 to 4.3); with the package outside that
 *   folder, or detection off, the glob is exact. So the second line keeps out the provider packages under
 *   `dist/providers/` (most of the package's size, and class-like words that would each become a utility) in every
 *   layout; the CommonJS duplicates and source maps a whole-folder scan still reads carry Studio's own class names.
 *   They come after the `@import`, because an `@import` must precede every other statement but `@layer`;
 * - then `src/styles/theme.css`, the token stylesheet, unchanged.
 *
 * It exits 1 naming the file when `@xyflow/react/dist/style.css` does not resolve from this repository's install,
 * so the package never ships an `@import` of a stylesheet that is not there.
 *
 * It runs after `tsup`, which is `clean: true` and would otherwise delete it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "src", "styles", "theme.css");
const target = join(root, "dist", "styles.css");
const XYFLOW_STYLESHEET = "@xyflow/react/dist/style.css";
// The same line opens src/app/globals.css; tests/unit/packaging-theme-stylesheet.test.ts holds the two equal.
const LAYER_ORDER = "@layer theme, base, xyflow, components, utilities;";
// Where the host's Tailwind CSS reads the workspace's class names: the ES module chunks beside this stylesheet, not
// the provider packages under them.
const CLASS_SOURCES = '@source "./*.mjs";\n@source not "./providers";';

if (!existsSync(source)) {
  console.error(`copy-theme: ${source} is missing, so the package would ship without its theme tokens.`);
  process.exit(1);
}

try {
  createRequire(join(root, "package.json")).resolve(XYFLOW_STYLESHEET);
} catch (error) {
  console.error(
    `copy-theme: ${XYFLOW_STYLESHEET} does not resolve from ${root} (${error.code}), so dist/styles.css would import a stylesheet that is not there. Run bun install.`,
  );
  process.exit(1);
}

mkdirSync(dirname(target), { recursive: true });
writeFileSync(
  target,
  `${LAYER_ORDER}\n@import "${XYFLOW_STYLESHEET}";\n${CLASS_SOURCES}\n${readFileSync(source, "utf8")}`,
);
console.log(`copy-theme: ${LAYER_ORDER}, @import "${XYFLOW_STYLESHEET}", the @source lines and ${source} -> ${target}`);
