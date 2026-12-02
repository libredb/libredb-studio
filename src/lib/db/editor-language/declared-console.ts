/**
 * The console language a declaration states as data, as the editor reads it: `declaredConsoleLanguage`, the pure
 * builder in src/lib/db/declared-console-table.ts, which the confirmation gate's `console-route` reader reads too, so
 * no gate module imports a module under this directory (tests/unit/db/confirmation-gate-imports.test.ts).
 */
export { declaredConsoleLanguage } from "@/lib/db/declared-console-table";
