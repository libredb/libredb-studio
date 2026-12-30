/**
 * The VS Code extension's results webview bundles Studio's grid from src/, and its build refuses an SDK entry outside
 * `WEBVIEW_SDK_ENTRIES` (vscode-extension/scripts/bundle-checks.mjs). That build runs on a push to main, so this holds
 * the same rule over the source's value imports on every pull request.
 */
import { expect, test } from "bun:test";
import { WEBVIEW_SDK_ENTRIES } from "../../../vscode-extension/scripts/bundle-checks.mjs";
import { isSdkSpecifier } from "../../helpers/sdk-browser-entries";
import { bareValueImportsOf, valueImportClosure } from "../../helpers/value-import-closure";

test("the results webview reaches no SDK entry its bundle may not carry", () => {
  const { modules } = valueImportClosure("vscode-extension/src/webview/main.tsx");
  // The grid is in the walk, so an import it gains is judged.
  expect(modules).toContain("src/lib/non-finite.ts");
  const refused = modules
    .filter((module) => /\.tsx?$/.test(module))
    .flatMap((module) =>
      bareValueImportsOf(module)
        .filter((specifier) => isSdkSpecifier(specifier) && !WEBVIEW_SDK_ENTRIES.includes(specifier))
        .map((specifier) => `${module} imports ${specifier}`),
    );
  expect(refused).toEqual([]);
});
