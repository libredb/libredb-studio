"use client";

import React, { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SchemaReadFailure } from "@/components/SchemaReadFailure";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CopyButton } from "@/components/copy-button";
import { cn } from "@/lib/utils";
import {
  Upload,
  FileSpreadsheet,
  FileBraces,
  FileText,
  Check,
  TriangleAlert,
  Table2,
  ArrowRight,
  LoaderCircle,
  X,
} from "lucide-react";
import { rowWritableObjects, type DetailedObject } from "@/lib/db/detailed-object";
import { objectPathLabel, pathKey } from "@/lib/db/object-path";
import type { ProviderCapabilities } from "@/lib/db/types";
import { declaredKinds } from "@/lib/db/object-kinds";
import {
  type GeneratorEngine,
  nameReadsBack,
  PORTABLE_BARE_NAME,
  quoteIdentifier,
  quoteMappedName,
  readsQuotedNames,
  quoteObjectPath,
} from "@/lib/query-generators";
import { servedEngine } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { type SqlWritingEngine, sqlWritingOf } from "@/lib/db/sql-writing";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import { cellOf, type CsvDelimiter } from "@/lib/export/csv";

interface DataImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * Runs the import. `false` together with a message handed to `onFailure` says the database or
   * the editor refused it, and the dialog then stays open with the file, the target and the mapping
   * as they were, showing that message (#1396). Anything else closes it: success, a host that
   * reports no outcome, and a `false` with no message, which is a run handed to the safety dialog
   * (it runs the statement on Proceed) or cancelled, as before.
   */
  onImport: (sql: string, onFailure: (message: string) => void) => Promise<boolean | void> | void;
  tables: readonly DetailedObject[];
  /** Why the read behind `tables` failed, or null: said under the table list it leaves empty. */
  schemaError?: string | null;
  databaseType?: string;
  /**
   * The provider's own declaration, used for one question: which of `tables` an import may
   * be pointed at. The gate is `acceptsRowWrites` on the entry's KIND and nothing else,
   * because the engine-wide `supportsInlineRowEdit` is a different fact about the results
   * grid, and three shipped engines declare it false while declaring a kind that
   * genuinely takes row writes (standing ruling 4 against #789). Optional, because the
   * metadata read is asynchronous and until it answers nothing has said a target is not
   * writable.
   */
  capabilities?: ProviderCapabilities;
}

export interface ParsedData {
  headers: string[];
  rows: string[][];
  totalRows: number;
}

type ImportStep = "upload" | "preview" | "configure" | "ready";

export function parseCSV(text: string, firstRowIsHeader = true, delimiter: CsvDelimiter = ","): ParsedData {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length === 0) return { headers: [], rows: [], totalRows: 0 };

  // Parse CSV with basic quote handling
  const parseLine = (line: string): string[] => {
    const result: string[] = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && !inQuotes) {
        inQuotes = true;
      } else if (ch === '"' && inQuotes) {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else if (ch === delimiter && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    result.push(current.trim());
    return result;
  };

  const firstRow = parseLine(lines[0]);
  const headers = firstRowIsHeader ? firstRow : firstRow.map((_, index) => `column_${index + 1}`);
  const rows = lines.slice(firstRowIsHeader ? 1 : 0).map((line) => parseLine(line));
  return { headers, rows, totalRows: rows.length };
}

export function parseJSON(text: string): ParsedData {
  const data = JSON.parse(text);
  const arr = Array.isArray(data) ? data : [data];
  if (arr.length === 0) return { headers: [], rows: [], totalRows: 0 };

  const headers = [...new Set(arr.flatMap((obj) => Object.keys(obj)))];
  const rows = arr.map((obj) =>
    headers.map((h) => {
      const val = cellOf(obj, h);
      if (val === null || val === undefined) return "";
      if (typeof val === "object") return JSON.stringify(val);
      return String(val);
    }),
  );

  return { headers, rows, totalRows: rows.length };
}

/**
 * The shapes a value must have to be written into a statement unquoted. They are
 * shared with `inferSqlType` on purpose: the type is inferred from a sample, so
 * the same test has to be applied again to each value that is emitted — one
 * predicate, used in both places, cannot drift from itself.
 */
const INTEGER_VALUE = /^-?\d+$/;
const NUMERIC_VALUE = /^-?\d+(\.\d+)?$/;
const BOOLEAN_VALUE = /^(true|false|0|1)$/i;

export function inferSqlType(values: string[]): string {
  const nonEmpty = values.filter((v) => v !== "" && v !== null);
  if (nonEmpty.length === 0) return "TEXT";

  const allIntegers = nonEmpty.every((v) => INTEGER_VALUE.test(v));
  if (allIntegers) return "INTEGER";

  const allNumbers = nonEmpty.every((v) => NUMERIC_VALUE.test(v));
  if (allNumbers) return "NUMERIC";

  const allBooleans = nonEmpty.every((v) => BOOLEAN_VALUE.test(v));
  if (allBooleans) return "BOOLEAN";

  return "TEXT";
}

/**
 * Quote an imported cell as a SQL literal under the SQL writing of the engine the import will run on, the row its
 * catalog entry composes (`sqlWritingOf`). The writing has no default: a caller names the one it means.
 *
 * These statements are handed to `onImport`, which executes them, so a cell of the
 * uploaded file becomes SQL. Doubling the quote is enough only where a backslash
 * is data: on a backslash-escaping dialect a cell ending in one would escape the
 * closing quote and have the rest of the row read as statement text (#290).
 */
export function escapeSQL(value: string, writing: SqlWritingSpec): string {
  if (value === "" || value === "null" || value === "NULL") return "NULL";
  return writing.escapeLiteral(value);
}

/**
 * Why an import is refused on an engine whose catalog entry states no SQL writing: Studio cannot spell a literal for
 * it, so it writes no statement.
 */
export const IMPORT_NO_SQL_WRITING =
  "Studio writes no import statement for this engine: its provider states no SQL writing.";

/**
 * What an import is pointed at, and the two are different KINDS of thing (#789, Task 36).
 *
 * An existing object is addressed by its `path`: the label the select used to carry is shared
 * by two objects in two containers, measured on a live engine, so a bare
 * `INSERT INTO customers` wrote into whichever one the connection's session default answers
 * rather than the one the operator picked. A new table is a NAME the operator typed, which
 * addresses nothing yet and is quoted as `targetIdentifier` says.
 *
 * One discriminated value rather than the three fields this used to take (a flag, a typed
 * name and a selected label): only one of the three was ever read, and which one was decided
 * by the flag at every call site.
 */
export type ImportTarget =
  { readonly kind: "existing"; readonly path: readonly string[] } | { readonly kind: "new"; readonly name: string };

/**
 * The target as the statement spells it: fully qualified and quoted per segment for the
 * connected dialect, exactly as `TestDataGenerator` spells its INSERT.
 *
 * With no declaration yet the dotted address is the fallback rather than the label, so the
 * statement still names the object the operator chose; it can only lack the quoting.
 *
 * A new table is the name the operator typed, read as a dotted address (`sales.imported` is a
 * table in `sales`) and quoted always, as its columns are (see `newColumnIdentifier`).
 */
function targetIdentifier(
  target: ImportTarget,
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities | undefined,
): string {
  if (target.kind === "new") {
    const name = newTableName(target);
    return capabilities === undefined ? name : quoteObjectPath(name.split("."), engine, capabilities, { always: true });
  }
  return capabilities === undefined ? objectPathLabel(target.path) : quoteObjectPath(target.path, engine, capabilities);
}

/**
 * A column of a table the import creates, as both of its statements spell it (#1396).
 *
 * Quoted always, not only when the name would not round-trip bare: a header is whatever the file
 * says, and a lowercase reserved word (`when`, `order`, `user`, `group`) passes the bare test, so
 * `CREATE TABLE imp_csv (..., when TEXT)` was refused with a syntax error. The CREATE and the INSERT
 * spell the name the same way, so the quoting cannot make one miss the other on any engine.
 *
 * An existing table's columns are not quoted always: they name columns the engine already has, and quoting a name a
 * bare spelling folds (`Name` where the engine folds it to `name`) would address a different column. They are spelled
 * by `mappedColumnIdentifier` instead.
 *
 * With no declaration yet a name is written as it is, which `importNameRefusal` allows only for the portable bare shape.
 */
function newColumnIdentifier(
  name: string,
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities | undefined,
): string {
  return capabilities === undefined ? name : quoteIdentifier(name, engine, capabilities, { always: true });
}

/**
 * A column of a table that already exists, as the INSERT spells it: one identifier, by `quoteMappedName`, whatever text
 * the file's header row or the user's mapping holds. With no declaration yet it is written as it is, which
 * `importNameRefusal` allows only for the portable bare shape.
 */
function mappedColumnIdentifier(
  name: string,
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities | undefined,
): string {
  return capabilities === undefined ? name : quoteMappedName(name, engine, capabilities);
}

/** The new table's name: the one the operator typed, or `imported_data` where they typed none. */
function newTableName(target: { readonly name: string }): string {
  return target.name || "imported_data";
}

/**
 * Why the import's statement cannot be written, or null.
 *
 * Before the connection's declaration has loaded there is no quote character to spell a name with, and where the
 * browser holds no grammar for the engine (`readsQuotedNames`: served only where a register row reviewed it, while the
 * server still splits with the declared grammar) no quoted spelling is known to read back. In both, a name outside the
 * portable bare shape (a mapped column, or the new table's name or any of its dotted segments) is refused, naming the
 * source column it came from.
 *
 * Otherwise every name is spelled, and a spelling the engine's own grammar does not read back as one name
 * (`nameReadsBack`) is refused the same way: where a grammar leaves the double quote's backslash reading unstated, a
 * name with an odd backslash run before a quote or at its end has no spelling it reads back, and where it escapes with a
 * backslash inside the quote, a name holding the quote character has no spelling every server sharing it reads alike.
 *
 * The dialog shows the sentence, and `generateImportSQL` raises it.
 */
export function importNameRefusal(
  parsedData: ParsedData | null,
  target: ImportTarget | null,
  columnMapping: Record<string, string>,
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities | undefined,
): string | null {
  if (parsedData === null || target === null) return null;
  const newName = target.kind === "new" ? target.name : null;
  const tableSegments = newName === null ? [] : newTableName({ name: newName }).split(".");
  if (capabilities === undefined || !readsQuotedNames(engine)) {
    const noGrammar = "needs quoting, and Studio holds no grammar for this connection to quote it with.";
    if (!tableSegments.every((segment) => PORTABLE_BARE_NAME.test(segment))) {
      return `Studio cannot write the new table name "${newName}": it ${noGrammar}`;
    }
    const header = parsedData.headers.find((h) => !PORTABLE_BARE_NAME.test(columnMapping[h] || h));
    if (header === undefined) return null;
    return `Studio cannot write the column mapped from "${header}": "${columnMapping[header] || header}" ${noGrammar}`;
  }
  const unread = "has no spelling this connection's grammar reads back as one name.";
  if (!tableSegments.every((segment) => nameReadsBack(newColumnIdentifier(segment, engine, capabilities), engine))) {
    return `Studio cannot write the new table name "${newName}": it ${unread}`;
  }
  const spell = target.kind === "new" ? newColumnIdentifier : mappedColumnIdentifier;
  const header = parsedData.headers.find(
    (h) => !nameReadsBack(spell(columnMapping[h] || h, engine, capabilities), engine),
  );
  if (header === undefined) return null;
  return `Studio cannot write the column mapped from "${header}": "${columnMapping[header] || header}" ${unread}`;
}

/**
 * Whether an import may create the table it writes into: only where the engine declares a
 * `createTable` grammar (#786). Loaded capabilities that declare none withhold it; unknown
 * capabilities keep the choice, as they keep every target in `rowWritableObjects`, because the
 * declaration has not arrived yet rather than refused anything.
 */
export function offersNewTableImport(capabilities: ProviderCapabilities | undefined): boolean {
  return capabilities === undefined || capabilities.createTable !== undefined;
}

/**
 * What the dialog says on an engine that offers an import nothing to write into (#786).
 *
 * It names Studio's import as what has no target, not the engine as taking no data: it used to read "This connection
 * takes no imported data", which on one shipped engine contradicted an INSERT the same person had just run in the editor (D4).
 */
export const IMPORT_NO_TARGET =
  "Studio's import has no target on this connection: it offers no existing table here to write into and cannot create one.";

/**
 * Why this engine takes no import at all, or null when it takes one (#786).
 *
 * An import writes rows into an existing object of a kind that accepts row writes, or into a table
 * it creates. An engine that declares neither has nothing an import could write into, so the dialog
 * refuses up front rather than walking a reader through three steps to a statement it must not run.
 * One shipped engine is what this was written for: while its driver misread non-ASCII text, none of
 * its kinds accepted row writes and it declared no create-table.
 */
export function importRefusal(capabilities: ProviderCapabilities | undefined): string | null {
  if (capabilities === undefined || offersNewTableImport(capabilities)) return null;
  if (declaredKinds(capabilities).some((kind) => kind.acceptsRowWrites === true)) return null;
  return IMPORT_NO_TARGET;
}

/**
 * Why the dialog refuses the import up front, or null: no target (`importRefusal`), or no SQL writing to spell a cell
 * with (`IMPORT_NO_SQL_WRITING`), the two refusals `generateImportSQL` raises before any statement is written.
 */
function dialogRefusal(
  engine: SqlWritingEngine | undefined,
  capabilities: ProviderCapabilities | undefined,
): string | null {
  return importRefusal(capabilities) ?? (sqlWritingOf(engine) === null ? IMPORT_NO_SQL_WRITING : null);
}

export function generateImportSQL(
  parsedData: ParsedData | null,
  target: ImportTarget | null,
  columnMapping: Record<string, string>,
  engine?: GeneratorEngine & SqlWritingEngine,
  capabilities?: ProviderCapabilities,
): string {
  if (!parsedData) return "";
  if (target === null) return "";
  // The generator refuses on its own as well as the dialog, so no caller can build the statements
  // an engine declared it does not take.
  const refusal = importRefusal(capabilities);
  if (refusal !== null) throw new Error(refusal);
  // The cells' literals are written under the engine's SQL writing from its catalog entry; an entry that states none
  // gets no statement at all.
  const writing = sqlWritingOf(engine);
  if (writing === null) throw new Error(IMPORT_NO_SQL_WRITING);
  if (target.kind === "new" && !offersNewTableImport(capabilities)) {
    throw new Error("This connection's engine declares no create-table, so an import cannot create its target table.");
  }
  const nameRefusal = importNameRefusal(parsedData, target, columnMapping, engine, capabilities);
  if (nameRefusal !== null) throw new Error(nameRefusal);

  const tableName = targetIdentifier(target, engine, capabilities);
  const createNewTable = target.kind === "new";

  const statements: string[] = [];

  // One type per column, read from the first 100 rows and computed once. It used
  // to be re-inferred for every cell, which re-scanned that sample rows × columns
  // times for a single import.
  const columnTypes = parsedData.headers.map((_, idx) =>
    inferSqlType(parsedData.rows.slice(0, 100).map((r) => r[idx])),
  );

  // CREATE TABLE if new
  if (createNewTable) {
    const colDefs = parsedData.headers.map((h, idx) => {
      const colName = newColumnIdentifier(columnMapping[h] || h, engine, capabilities);
      return `  ${colName} ${columnTypes[idx]}`;
    });
    statements.push(`CREATE TABLE ${tableName} (\n${colDefs.join(",\n")}\n);`);
  }

  // INSERT statements, in groups of 100 rows, or one row each where the engine's INSERT takes
  // a single row (#1410).
  const mappedHeaders = parsedData.headers.map((h) =>
    createNewTable
      ? newColumnIdentifier(columnMapping[h] || h, engine, capabilities)
      : mappedColumnIdentifier(columnMapping[h] || h, engine, capabilities),
  );
  const batchSize = capabilities?.supportsMultiRowInsert === false ? 1 : 100;

  for (let i = 0; i < parsedData.rows.length; i += batchSize) {
    const batch = parsedData.rows.slice(i, i + batchSize);
    const valueRows = batch.map((row) => {
      const values = row.map((val, idx) => {
        const sqlType = columnTypes[idx];
        if (val === "" || val === "NULL" || val === "null") return "NULL";
        // The type came from the first 100 rows, so every value after them is
        // outside the evidence for it. Each one is tested again by the same
        // predicate that typed the column, and one that fails falls through to a
        // quoted literal: unquoted text is statement grammar, and a row past the
        // sample used to be able to carry `0); DELETE FROM users; --` straight
        // into an import the user then executes (PR #304 review).
        if (sqlType === "BOOLEAN" && BOOLEAN_VALUE.test(val)) {
          return val.toLowerCase() === "true" || val === "1" ? "TRUE" : "FALSE";
        }
        if (sqlType === "INTEGER" && INTEGER_VALUE.test(val)) return val;
        if (sqlType === "NUMERIC" && NUMERIC_VALUE.test(val)) return val;
        // A value the engine will refuse for its column is better than one it
        // reads as SQL: the type error names the row, and nothing executes.
        return escapeSQL(val, writing);
      });
      return `  (${values.join(", ")})`;
    });

    statements.push(`INSERT INTO ${tableName} (${mappedHeaders.join(", ")})\nVALUES\n${valueRows.join(",\n")};`);
  }

  return statements.join("\n\n");
}

export function DataImportModal({
  isOpen,
  onClose,
  onImport,
  tables,
  schemaError = null,
  databaseType,
  capabilities,
}: DataImportModalProps) {
  // The connection's served engine, whose catalog entry the import's names are quoted by: the modal opens only on an
  // active connection, which the connection manager decided against the page's catalog before it opened.
  const engineCatalog = useEngineCatalog();
  const engine = databaseType === undefined ? undefined : servedEngine(engineCatalog, databaseType);
  const [step, setStep] = useState<ImportStep>("upload");
  const [parsedData, setParsedData] = useState<ParsedData | null>(null);
  const [fileName, setFileName] = useState("");
  const [fileType, setFileType] = useState<"csv" | "json">("csv");
  const [firstRowIsHeader, setFirstRowIsHeader] = useState(true);
  // The selected object's ADDRESS as one comparable string, because a `<select>` value is a
  // string and the label two objects share cannot be one (#789).
  const [targetKey, setTargetKey] = useState("");
  const [createNewTable, setCreateNewTable] = useState(false);
  const [newTableName, setNewTableName] = useState("");
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  // Bumped on every close, so an outcome that arrives after the dialog was closed is dropped
  // rather than written into the next opening.
  const openingRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const csvTextRef = useRef("");
  const [csvDelimiter, setCsvDelimiter] = useState<CsvDelimiter>(",");

  // A view has columns and is a relation, and an INSERT into it is meaningless on most
  // engines, so only the provider's own per-kind declaration can tell the two apart (#789).
  const targets = useMemo(() => rowWritableObjects(tables, capabilities), [tables, capabilities]);
  // Read from the served engine and its declaration, memoized on both as `targets` is above.
  const refusal = useMemo(() => dialogRefusal(engine, capabilities), [engine, capabilities]);
  const newTableOffered = offersNewTableImport(capabilities);

  const resetState = useCallback(() => {
    setStep("upload");
    setParsedData(null);
    setFileName("");
    setFirstRowIsHeader(true);
    setCsvDelimiter(",");
    csvTextRef.current = "";
    setTargetKey("");
    setCreateNewTable(false);
    setNewTableName("");
    setColumnMapping({});
    setError(null);
    setIsImporting(false);
    setImportError(null);
  }, []);

  // A shell that closes the dialog on its own (`isOpen` falls) drops the file, the mapping and the run in flight as well:
  // standalone Studio does when the connection changes under it, and the next opening is for another connection.
  useEffect(() => {
    if (isOpen) return;
    openingRef.current += 1;
    resetState();
  }, [isOpen, resetState]);

  const handleClose = () => {
    openingRef.current += 1;
    resetState();
    onClose();
  };

  const handleFileSelect = useCallback((file: File) => {
    setError(null);
    setFileName(file.name);

    const ext = file.name.split(".").pop()?.toLowerCase();
    const isJSON = ext === "json";
    setFileType(isJSON ? "json" : "csv");

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = e.target?.result as string;
        const data = isJSON ? parseJSON(text) : parseCSV(text);

        if (data.headers.length === 0) {
          setError("No data found in file");
          return;
        }

        csvTextRef.current = isJSON ? "" : text;
        setParsedData(data);
        // Auto-map columns 1:1
        const mapping: Record<string, string> = {};
        data.headers.forEach((h) => {
          mapping[h] = h;
        });
        setColumnMapping(mapping);
        setStep("preview");
      } catch (err) {
        setError(`Failed to parse file: ${err instanceof Error ? err.message : "Unknown error"}`);
      }
    };
    reader.readAsText(file);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const file = e.dataTransfer.files[0];
      if (file) handleFileSelect(file);
    },
    [handleFileSelect],
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  const updateCsvPreview = (hasHeader: boolean, delimiter: CsvDelimiter) => {
    const data = parseCSV(csvTextRef.current, hasHeader, delimiter);
    setFirstRowIsHeader(hasHeader);
    setCsvDelimiter(delimiter);
    setParsedData(data);
    if (data.headers.some((header, index) => header !== parsedData?.headers[index])) {
      // Retain mappings when switching header or delimiter interpretations and back.
      setColumnMapping((mapping) => ({
        ...Object.fromEntries(data.headers.map((header) => [header, header])),
        ...mapping,
      }));
    }
  };

  const selectedTarget = useMemo(
    () => targets.find((object) => pathKey(object.path) === targetKey) ?? null,
    [targets, targetKey],
  );

  const importTarget: ImportTarget | null = createNewTable
    ? { kind: "new", name: newTableName }
    : selectedTarget && { kind: "existing", path: selectedTarget.path };

  // A name the statement cannot spell yet is shown in place of the statement, never raised out of the render.
  const nameRefusal = importNameRefusal(parsedData, importTarget, columnMapping, engine, capabilities);
  const generatedSQL = useMemo(
    () =>
      nameRefusal === null ? generateImportSQL(parsedData, importTarget, columnMapping, engine, capabilities) : "",
    [nameRefusal, parsedData, importTarget, columnMapping, engine, capabilities],
  );

  /**
   * Close only once the import landed (#1396). It used to close 200ms after starting, whatever
   * happened, so a statement the engine refused took the file and the column mapping with it and
   * the user picked and mapped everything again to retry.
   */
  const handleImport = async () => {
    setIsImporting(true);
    setImportError(null);
    const opening = openingRef.current;
    let failure: string | undefined;
    const outcome = await onImport(generatedSQL, (message) => {
      failure = message;
    });
    if (opening !== openingRef.current) return;
    if (outcome === false && failure !== undefined) {
      setIsImporting(false);
      setImportError(failure);
      return;
    }
    handleClose();
  };

  if (refusal !== null) {
    return (
      <Dialog open={isOpen} onOpenChange={handleClose}>
        <DialogContent className="bg-surface border-hairline-strong text-fg max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Upload strokeWidth={1.5} className="w-5 h-5 text-brand" />
              {"Import Data"}
            </DialogTitle>
          </DialogHeader>
          <p data-testid="import-refused" className="text-xs text-fg-tertiary">
            {refusal}
          </p>
          <div className="flex justify-end">
            <Button data-testid="import-refused-close" variant="outline" size="sm" onClick={handleClose}>
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={isOpen} onOpenChange={handleClose}>
      <DialogContent className="bg-surface border-hairline-strong text-fg max-w-2xl max-h-[85vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Upload strokeWidth={1.5} className="w-5 h-5 text-brand" />
            {"Import Data"}
            {fileName && <span className="text-xs text-fg-muted font-normal ml-2">{fileName}</span>}
          </DialogTitle>
        </DialogHeader>

        {/* Step Indicator */}
        <div className="flex items-center gap-2 px-1 py-2">
          {(["upload", "preview", "configure", "ready"] as ImportStep[]).map((s, idx) => (
            <React.Fragment key={s}>
              <div
                className={cn(
                  "flex items-center gap-1.5 text-xs font-medium",
                  step === s
                    ? "text-brand"
                    : idx < ["upload", "preview", "configure", "ready"].indexOf(step)
                      ? "text-success"
                      : "text-fg-subtle",
                )}
              >
                <div
                  className={cn(
                    "w-5 h-5 rounded-full flex items-center justify-center text-[0.625rem]",
                    step === s
                      ? "bg-brand-tint/20 border border-brand-tint/40"
                      : idx < ["upload", "preview", "configure", "ready"].indexOf(step)
                        ? "bg-success-tint/20 border border-success-tint/40"
                        : "bg-fill border border-hairline-strong",
                  )}
                >
                  {idx < ["upload", "preview", "configure", "ready"].indexOf(step) ? (
                    <Check strokeWidth={1.5} className="w-3 h-3" />
                  ) : (
                    idx + 1
                  )}
                </div>
                <span className="hidden sm:inline">
                  {s === "upload" ? "Upload" : s === "preview" ? "Preview" : s === "configure" ? "Configure" : "Import"}
                </span>
              </div>
              {idx < 3 && <ArrowRight strokeWidth={1.5} className="w-3 h-3 text-fg-faint" />}
            </React.Fragment>
          ))}
        </div>

        <div className="flex-1 overflow-auto min-h-0">
          {/* Step 1: Upload */}
          {step === "upload" && (
            <div className="p-4">
              <button
                type="button"
                onDrop={handleDrop}
                onDragOver={handleDragOver}
                onClick={() => fileInputRef.current?.click()}
                className="w-full border-2 border-dashed border-hairline-strong rounded-xl p-12 text-center cursor-pointer hover:border-brand-tint/30 hover:bg-brand-tint/5 transition-all"
              >
                <Upload strokeWidth={1.5} className="w-10 h-10 text-fg-subtle mx-auto mb-4" />
                <p className="text-xs text-fg-tertiary mb-1">Drop a file here or click to browse</p>
                <p className="text-xs text-fg-subtle">Supports CSV and JSON files</p>
                <div className="flex items-center justify-center gap-4 mt-4">
                  <div className="flex items-center gap-1.5 text-fg-muted">
                    <FileSpreadsheet strokeWidth={1.5} className="w-3.5 h-3.5" />
                    <span className="text-xs">CSV</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-fg-muted">
                    <FileBraces strokeWidth={1.5} className="w-3.5 h-3.5" />
                    <span className="text-xs">JSON</span>
                  </div>
                </div>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.json,.tsv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFileSelect(file);
                }}
              />
              {error && (
                <div className="mt-4 p-3 rounded-lg bg-danger-tint/10 border border-danger-tint/20 flex items-center gap-2">
                  <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 text-danger shrink-0" />
                  <span className="text-xs text-danger">{error}</span>
                </div>
              )}
            </div>
          )}

          {/* Step 2: Preview */}
          {step === "preview" && parsedData && (
            <div className="p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  {fileType === "json" ? (
                    <FileBraces strokeWidth={1.5} className="w-5 h-5 text-hue-amber" />
                  ) : (
                    <FileText strokeWidth={1.5} className="w-5 h-5 text-hue-emerald" />
                  )}
                  <div>
                    <p className="text-xs font-medium">{fileName}</p>
                    <p className="text-xs text-fg-muted">
                      {parsedData.totalRows} rows, {parsedData.headers.length} columns
                    </p>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-fg-muted"
                  onClick={() => {
                    resetState();
                  }}
                >
                  <X strokeWidth={1.5} className="w-3 h-3 mr-1" /> Reset
                </Button>
              </div>

              {fileType === "csv" && (
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={firstRowIsHeader}
                      onChange={(e) => updateCsvPreview(e.target.checked, csvDelimiter)}
                      className="rounded border-edge bg-panel"
                    />
                    <span className="text-xs text-fg-secondary">First row is header</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-fg-secondary">
                    CSV delimiter
                    <select
                      value={csvDelimiter}
                      onChange={(e) => {
                        const delimiter = e.target.value;
                        if (delimiter === "," || delimiter === ";" || delimiter === "\t") {
                          updateCsvPreview(firstRowIsHeader, delimiter);
                        }
                      }}
                      className="rounded border border-edge bg-panel px-2 py-1 text-fg"
                    >
                      <option value=",">Comma (,)</option>
                      <option value=";">Semicolon (;)</option>
                      <option value={"\t"}>Tab</option>
                    </select>
                  </label>
                </div>
              )}

              {/* Preview Table */}
              <div className="border border-hairline rounded-lg overflow-auto max-h-60">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-raised">
                      {parsedData.headers.map((h) => (
                        <th
                          key={h}
                          className="px-3 py-2 text-left text-xs uppercase text-fg-muted font-mono border-b border-hairline whitespace-nowrap"
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {parsedData.rows.slice(0, 10).map((row, idx) => (
                      <tr key={idx} className="border-b border-hairline hover:bg-fill-subtle">
                        {row.map((cell, cidx) => (
                          <td
                            key={cidx}
                            className="px-3 py-1.5 text-fg-secondary font-mono whitespace-nowrap max-w-[200px] truncate"
                          >
                            {cell || <span className="text-fg-subtle italic">NULL</span>}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {parsedData.totalRows > 10 && (
                  <div className="text-center py-2 text-xs text-fg-subtle bg-raised">
                    ... and {parsedData.totalRows - 10} more rows
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <Button
                  size="sm"
                  className="bg-brand-solid hover:bg-brand-solid-hover h-8 text-xs gap-1"
                  onClick={() => setStep("configure")}
                >
                  Configure Import <ArrowRight strokeWidth={1.5} className="w-3 h-3" />
                </Button>
              </div>
            </div>
          )}

          {/* Step 3: Configure */}
          {step === "configure" && parsedData && (
            <div className="p-4 space-y-4">
              {/* Target Table */}
              <div className="space-y-2">
                <span className="text-xs text-fg-tertiary font-medium">Target Table</span>
                <div className="flex items-center gap-2">
                  <button
                    className={cn(
                      "flex-1 px-3 py-2 rounded-lg border text-xs text-left transition-all",
                      !createNewTable
                        ? "border-brand-tint/40 bg-brand-tint/10 text-brand"
                        : "border-hairline-strong text-fg-muted hover:bg-fill",
                    )}
                    onClick={() => setCreateNewTable(false)}
                  >
                    <Table2 strokeWidth={1.5} className="w-3.5 h-3.5 mb-1" />
                    {"Existing Table"}
                  </button>
                  {newTableOffered && (
                    <button
                      className={cn(
                        "flex-1 px-3 py-2 rounded-lg border text-xs text-left transition-all",
                        createNewTable
                          ? "border-success-tint/40 bg-success-tint/10 text-success"
                          : "border-hairline-strong text-fg-muted hover:bg-fill",
                      )}
                      onClick={() => setCreateNewTable(true)}
                    >
                      <FileSpreadsheet strokeWidth={1.5} className="w-3.5 h-3.5 mb-1" />
                      {"New Table"}
                    </button>
                  )}
                </div>
              </div>

              {createNewTable ? (
                <div>
                  <label htmlFor="import-new-table-name" className="text-xs text-fg-tertiary">
                    New Table Name
                  </label>
                  <Input
                    id="import-new-table-name"
                    value={newTableName}
                    onChange={(e) => setNewTableName(e.target.value)}
                    placeholder="imported_data"
                    className="mt-1 bg-overlay dark:bg-overlay border-hairline-strong text-xs h-9"
                  />
                </div>
              ) : (
                <div>
                  <label htmlFor="import-target-table" className="text-xs text-fg-tertiary">
                    Select Table
                  </label>
                  <select
                    id="import-target-table"
                    value={targetKey}
                    onChange={(e) => setTargetKey(e.target.value)}
                    className="w-full mt-1 bg-overlay border border-hairline-strong rounded-md px-3 py-2 text-xs text-fg-secondary outline-none focus:border-brand-tint/40"
                  >
                    <option value="">-- Select a table --</option>
                    {/* VALUED by the address and LABELLED by the name: two objects in two
                        containers share a label, and it was both the React key and the value
                        an INSERT was built from (#789). */}
                    {targets.map((t) => (
                      <option key={pathKey(t.path)} value={pathKey(t.path)}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  {schemaError !== null && (
                    <div data-testid="import-schema-error" className="mt-2 flex items-start gap-2 text-warning">
                      <SchemaReadFailure message={schemaError} />
                    </div>
                  )}
                </div>
              )}

              {/* Column Mapping */}
              <div className="space-y-2">
                <span className="text-xs text-fg-tertiary font-medium">Column Mapping</span>
                <div className="border border-hairline rounded-lg overflow-hidden">
                  <div className="bg-raised grid grid-cols-[1fr,auto,1fr] gap-2 px-3 py-1.5 text-xs text-fg-muted border-b border-hairline">
                    <span>Source Column</span>
                    <span></span>
                    <span>Target Column</span>
                  </div>
                  <div className="max-h-40 overflow-auto">
                    {parsedData.headers.map((header) => (
                      <div
                        key={header}
                        className="grid grid-cols-[1fr,auto,1fr] gap-2 items-center px-3 py-1.5 border-b border-hairline"
                      >
                        <span className="text-xs text-fg-secondary font-mono truncate">{header}</span>
                        <ArrowRight strokeWidth={1.5} className="w-3 h-3 text-fg-subtle" />
                        <Input
                          aria-label={`Target column for ${header}`}
                          value={columnMapping[header] || ""}
                          onChange={(e) => setColumnMapping((prev) => ({ ...prev, [header]: e.target.value }))}
                          className="h-7 text-xs bg-overlay dark:bg-overlay border-hairline-strong"
                          placeholder={header}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex justify-between">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs text-fg-muted"
                  onClick={() => setStep("preview")}
                >
                  {"Back"}
                </Button>
                <Button
                  size="sm"
                  className="bg-brand-solid hover:bg-brand-solid-hover h-8 text-xs gap-1"
                  onClick={() => setStep("ready")}
                  disabled={!createNewTable && selectedTarget === null}
                >
                  Review SQL <ArrowRight strokeWidth={1.5} className="w-3 h-3" />
                </Button>
              </div>
            </div>
          )}

          {/* Step 4: Ready / Review */}
          {step === "ready" && (
            <div className="p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium">Ready to Import</p>
                  <p className="text-xs text-fg-muted mt-0.5">
                    {parsedData?.totalRows} rows into{" "}
                    {createNewTable ? newTableName || "imported_data" : objectPathLabel(selectedTarget?.path ?? [])}
                  </p>
                </div>
                {databaseType && (
                  <span className="text-xs text-fg-muted bg-fill px-2 py-1 rounded">{databaseType}</span>
                )}
              </div>

              {/* SQL Preview */}
              {nameRefusal === null ? (
                <div className="border border-hairline rounded-lg bg-raised overflow-auto max-h-60">
                  <pre className="p-3 text-xs text-fg-tertiary font-mono whitespace-pre-wrap">
                    {generatedSQL.substring(0, 3000)}
                    {generatedSQL.length > 3000 && "\n\n... (truncated for preview)"}
                  </pre>
                </div>
              ) : (
                <p data-testid="import-name-refused" className="text-xs text-danger">
                  {nameRefusal}
                </p>
              )}

              {importError && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-danger-tint/10 border border-danger-tint/20 flex items-start gap-2"
                >
                  <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 text-danger shrink-0 mt-0.5" />
                  <span className="text-xs text-danger whitespace-pre-wrap">{importError}</span>
                </div>
              )}

              <div className="flex justify-between">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs text-fg-muted"
                  onClick={() => setStep("configure")}
                >
                  {"Back"}
                </Button>
                <div className="flex gap-2">
                  {/*
                    `CopyButton` rather than a bare `navigator.clipboard.writeText` (B43):
                    that API is absent over plain HTTP off loopback — which several
                    distribution channels are — so the write threw inside this handler and
                    the user got no sign the clipboard was still empty.
                  */}
                  <CopyButton
                    text={generatedSQL}
                    testId="import-copy-sql"
                    label="Copy SQL"
                    className="h-8 px-3 gap-1.5 border border-hairline-strong text-xs rounded-md"
                  />
                  <Button
                    size="sm"
                    className="bg-success-solid hover:bg-success-solid-hover h-8 text-xs gap-1"
                    onClick={handleImport}
                    // No statement: a name it cannot spell, or a table list the shell is still reading.
                    disabled={isImporting || generatedSQL === ""}
                  >
                    {isImporting ? (
                      <>
                        <LoaderCircle strokeWidth={1.5} className="w-3 h-3 animate-spin" /> Importing...
                      </>
                    ) : (
                      <>
                        <Upload strokeWidth={1.5} className="w-3 h-3" /> Execute Import
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
