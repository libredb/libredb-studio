/**
 * The statements Studio writes for the `influxdb3` engine from the SQL statement facts the manifest states
 * (`sqlStatements`), composed here by the forms the SDK's manifest types document for those facts, so a test can hold
 * the stated facts to the text the legacy provider's capabilities wrote and the captures ran:
 * - a name, under `double-always`, is double-quoted with a `"` inside doubled (`StatementIdentifierQuoting`);
 * - the tree click's preview is the window's note as a comment line, then `SELECT * FROM <table> WHERE <column> >=
 *   <since> ORDER BY <column> DESC`, with no row bound and, under the terminator `none`, no `;`; Generate Query adds
 *   each example as a comment line below it, `{table}` filled with the quoted table and `{column}` with the quoted
 *   column it is handed (`PreviewTimeWindow`).
 * Studio's own generators are held to the same forms by its tests of a package SQL engine's stated facts
 * (tests/unit/lib/query-generators-from-entry.test.ts), so the package names no module of Studio's.
 */
import type { ProviderManifest, SqlStatements } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

/** The SQL statement facts the manifest states for `influxdb3`; a manifest stating none, or no window, fails here. */
function influxdb3StatementFacts(): SqlStatements & {
  readonly previewTimeWindow: NonNullable<SqlStatements["previewTimeWindow"]>;
} {
  const engine = (manifestJson as unknown as ProviderManifest).engines.find((declared) => declared.id === "influxdb3");
  const facts = engine?.sqlStatements;
  if (facts === undefined) throw new Error("The manifest states no SQL statement facts for influxdb3.");
  const { previewTimeWindow } = facts;
  if (previewTimeWindow === null) throw new Error("The manifest states no preview window for influxdb3.");
  if (facts.identifierQuoting !== "double-always" || facts.terminator !== "none") {
    throw new Error("The forms here compose the double-always quoting and the terminator none only.");
  }
  return { ...facts, previewTimeWindow };
}

/** `name` quoted as the stated quoting, `double-always`, quotes every name. */
export function quotedName(name: string): string {
  influxdb3StatementFacts();
  return `"${name.replaceAll('"', '""')}"`;
}

/** The tree click's preview of `table`, from the stated window. */
export function windowedPreview(table: string): string {
  const { column, since, note } = influxdb3StatementFacts().previewTimeWindow;
  return `-- ${note}\nSELECT * FROM ${quotedName(table)} WHERE ${quotedName(column)} >= ${since} ORDER BY ${quotedName(column)} DESC`;
}

/** Generate Query's text for `table`, its examples filled with `table` and the value column `column`. */
export function windowedGenerateQuery(table: string, column: string): string {
  const { examples } = influxdb3StatementFacts().previewTimeWindow;
  if (examples === undefined) throw new Error("influxdb3's preview window states no examples");
  const filled = examples.map(
    (example) => `-- ${example.replaceAll("{table}", quotedName(table)).replaceAll("{column}", quotedName(column))}`,
  );
  return [windowedPreview(table), ...filled].join("\n");
}
