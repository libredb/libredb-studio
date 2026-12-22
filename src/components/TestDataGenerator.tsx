"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle, Play, RefreshCw, TriangleAlert, WandSparkles, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/copy-button";
import { SchemaReadFailure } from "@/components/SchemaReadFailure";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { sqlWritingOf } from "@/lib/db/sql-writing";
import { connectionEngineRefusal, servedEngine } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { unavailableConnectionNotice } from "@/lib/connection-availability";
import type { ProviderCapabilities } from "@/lib/db/types";
import { objectPathLabel, pathKey } from "@/lib/db/object-path";
import { quoteIdentifier, quoteObjectPath } from "@/lib/query-generators";
import { testDataFunctionNamed } from "@/lib/db/query-generators";
import {
  FAKE,
  FOREIGN_KEY_FAKER,
  inferFakerType,
  LEFT_OUT_GENERATORS,
  randomHex,
  type TestDataRequestWriter,
  uniqueValue,
  writesUnquotedNumber,
} from "@/lib/test-data/values";

/**
 * The sentence the dialog draws in place of the request where the engine's provider package writes Generate Test Data's
 * request on a server and the shell handed no way to ask for it, or the ask was refused without a sentence.
 */
const TEST_DATA_REQUEST_UNAVAILABLE_SENTENCE =
  "Studio cannot ask for this engine's test data request here: its provider package writes it on Studio's server, and this page offers no way to ask for it.";

/**
 * The sentence the dialog draws when a host's run rejects without a message of its own, so the refusal its author
 * wrote is never replaced by nothing (#3316).
 */
const TEST_DATA_RUN_FAILED_SENTENCE = "The test data statement failed and the host gave no message.";

export interface TestDataGeneratorProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * The object's ADDRESS, one element per segment (#789, Task 35). The generated INSERT is
   * a statement this modal can RUN, so the target it names has to be the object the operator
   * clicked: a bare label addressed whichever `customers` the connection defaulted to.
   */
  tablePath: readonly string[];
  tableSchema: DetailedObject | null;
  /**
   * The type id of the connection the rows are written for, as a plain string because this dialog is published.
   * A value that is not exactly the id of an engine the page's catalog serves, the empty string and `null` included, is
   * refused by name (FND-1), and an id only refused packages name with the server's sentence that the engine is
   * unavailable: the dialog draws the Connection unavailable notice in place of the statement and offers neither Copy
   * nor Execute.
   * Omitted beside `capabilities`, it is refused the same way, with a sentence that says the call needs the
   * connection's type; omitted with no `capabilities` either, the statement is written as with no connection open.
   */
  databaseType?: string;
  /**
   * The connected provider's declaration, handed with its `databaseType`. It replaced a bare `queryLanguage` string
   * because the statement now needs the dialect's QUOTING as well as its language: the language and a declared
   * `identifierQuoting` come from this declaration, and an SQL engine's own quoting from the catalog entry of the engine
   * `databaseType` names.
   */
  capabilities?: ProviderCapabilities;
  /**
   * How the dialog asks for the whole request an engine's provider package writes for Generate Test Data, where the
   * engine's dialect row names that function (`requestFunctions.insert`): the package's code never runs in the browser,
   * so the shell asks a server, with the object's path, its columns, the row count and the unique columns. Asked on
   * opening, on a row count change and on Regenerate, and its answer shown and run as written; omitted, such an engine
   * is drawn the reason in place of the request and offered neither Copy nor Execute. Not read for any other engine.
   */
  writeTestDataRequest?: TestDataRequestWriter;
  /**
   * Why the schema read that would hold the object failed, or null. With no `tableSchema`, the dialog says so in place
   * of the statement and its columns, asks no provider package for one and offers no row count, Regenerate, Copy or
   * Execute.
   */
  schemaError?: string | null;
  /**
   * Runs the statement the dialog hands over, and says how it went (#3316). The contract is the Import dialog's
   * (#1396): `onFailure` beside the statement, and `false` together with a message handed to it keeps this dialog open
   * with the statement, the row count and the message shown; anything else closes it, a host that reports no outcome
   * and a `false` with no message (a run handed to the safety dialog or cancelled) included. A rejection is a failure:
   * the dialog stays open with the error's message, or {@link TEST_DATA_RUN_FAILED_SENTENCE} where it carries none.
   * Both are optional, so a host that takes today's one argument and returns nothing keeps today's behaviour.
   */
  onExecuteQuery: (query: string, onFailure?: (message: string) => void) => Promise<boolean | void> | void;
}

/** A column of the object and the generator its values come from. */
type ColumnConfig = DetailedObject["columns"][number] & { readonly faker: ReturnType<typeof inferFakerType> };

/** What one INSERT is written from. */
interface TestDataInsertInput {
  readonly tableSchema: DetailedObject;
  readonly columnConfigs: readonly ColumnConfig[];
  readonly rowCount: number;
  /**
   * The Regenerate count. Nothing here reads it, since every call draws new random values: it is an input so the memo
   * that calls this lists the count, and a new count makes a new statement.
   */
  readonly generation: number;
  readonly tablePath: readonly string[];
  readonly databaseType: string | undefined;
  readonly engine: ReturnType<typeof servedEngine> | undefined;
  readonly capabilities: ProviderCapabilities | undefined;
}

/** The INSERT of `rowCount` rows of generated values, new on each call. */
function testDataInsert({
  tableSchema,
  columnConfigs,
  rowCount,
  tablePath,
  databaseType,
  engine,
  capabilities,
}: TestDataInsertInput): string {
  // Every value and request is written under the engine's SQL writing from its catalog entry, Studio's no-connection
  // writing with no connection; an entry that states none gets no statement at all.
  const writing = sqlWritingOf(engine);
  if (writing === null) throw new Error("Cannot generate test data: this engine's provider states no SQL writing.");

  // Filter out the columns the engine or the user fills in
  const cols = columnConfigs.filter((c) => !LEFT_OUT_GENERATORS.has(c.faker.generator));

  // The columns under a unique constraint: the primary key and every column of a unique index.
  const uniqueColumns = new Set([
    ...cols.filter((c) => c.isPrimary).map((c) => c.name),
    ...(Array.isArray(tableSchema.indexes)
      ? tableSchema.indexes.filter((index) => index.unique).flatMap((index) => index.columns)
      : []),
  ]);
  // One token per generation, so Regenerate and the next opening give values no earlier run used.
  const runToken = uniqueColumns.size > 0 ? randomHex(3) : "";
  // What each unique column has already written in this run.
  const taken = new Map<string, Set<string>>();

  if (capabilities?.queryLanguage === "json") {
    // A JSON language's insert is a request of the engine's own, which no SQL writing row writes.
    throw new Error(`Cannot generate test data: the ${databaseType} writing row declares no document insert.`);
  }

  // Nothing is left to write once a column whose type has no generator is out. A table of only keys the engine fills in
  // keeps the INSERT that names no column, which some engines run, one row of defaults per empty pair of parentheses.
  if (cols.length === 0 && columnConfigs.some((c) => c.faker.generator === "none")) return "";

  // SQL INSERT
  // A served engine here, or no type and no declaration: a refused value returned first, so no generator reads it.
  /*
    What the statement names. With a declaration it is the address quoted per segment, the
    same rule and the same function the query generators use, so a name containing a dot
    cannot become a qualifier. Without one - `provider-meta` has not answered yet - it is the
    dotted spelling, which is what `useTabManager` writes in the same position for the same
    reason: a qualified address is valid wherever the bare label is, and a bare label here
    would write rows into another container's table.
  */
  const target =
    capabilities === undefined ? objectPathLabel(tablePath) : quoteObjectPath(tablePath, engine, capabilities);
  // Quoted by the CONNECTED engine's rule, like the target above: a hardcoded `"`
  // made the two halves of one statement speak different dialects, and an engine that quotes
  // names otherwise reads `"email"` as a string literal rather than a column, so the INSERT did not parse.
  // The fallback is the old spelling, for a caller that has no declaration to read.
  const colNames = cols
    .map((c) => (capabilities === undefined ? `"${c.name}"` : quoteIdentifier(c.name, engine, capabilities)))
    .join(", ");
  const rows = Array.from({ length: rowCount }, (_, i) => {
    const values = cols.map((col) => {
      const gen = FAKE[col.faker.generator as keyof typeof FAKE];
      const next = (): string => (gen ? gen(i) : `value_${i}`);
      const val = uniqueColumns.has(col.name)
        ? String(uniqueValue(col.name, col.faker.generator, next, i, runToken, taken))
        : next();
      // Determine if value should be quoted. The value itself decides, not the
      // type alone: a value written unquoted IS statement grammar, so one that
      // does not look like a number is quoted and the engine gets to object
      // (PR #304 review).
      const type = (col.baseType ?? col.type).toLowerCase();
      if (type.includes("bool") && /^(true|false)$/i.test(val)) return val;
      if (writesUnquotedNumber(type) && /^-?\d+(\.\d+)?$/.test(val)) return val;
      // A date or a timestamp in the engine's own literal where its row states one
      // (#1400: one engine reads quoted ISO text through a session date format and refuses
      // it, and another reads a datetime's through the session's date order, so each
      // package states templates); every other engine writes the text as its literal.
      if (col.faker.generator === "date") return writing.temporalLiteral?.(val, "date") ?? writing.escapeLiteral(val);
      if (col.faker.generator === "datetime")
        return writing.temporalLiteral?.(val, "timestamp") ?? writing.escapeLiteral(val);
      // No generator can produce a quote or a backslash today, so the quoting
      // itself is shared rather than a fix: the next generator added inherits a
      // literal the connected engine reads as data (#290).
      return writing.escapeLiteral(val);
    });
    return `(${values.join(", ")})`;
  });

  // One statement per row where an INSERT takes a single row (#1410).
  if (capabilities?.supportsMultiRowInsert === false) {
    return rows.map((row) => `INSERT INTO ${target} (${colNames})\nVALUES\n  ${row};`).join("\n\n");
  }
  return `INSERT INTO ${target} (${colNames})\nVALUES\n  ${rows.join(",\n  ")};`;
}

/** `value` under the identity it had when `key` last changed, for a dependency list that must read it by content. */
function useKeptWhileKeyed<T>(value: T, key: string | undefined): T {
  const [kept, setKept] = useState({ value, key });
  if (kept.key === key) return kept.value;
  setKept({ value, key });
  return value;
}

export function TestDataGenerator({
  isOpen,
  onClose,
  tablePath,
  tableSchema,
  databaseType,
  capabilities,
  writeTestDataRequest,
  schemaError = null,
  onExecuteQuery,
}: TestDataGeneratorProps) {
  const tableName = objectPathLabel(tablePath);
  // The address, kept by its comparable spelling for the dependency lists below: an array prop is
  // a new identity on every render and would defeat the memo.
  const tablePathKey = pathKey(tablePath);
  const keptTablePath = useKeptWhileKeyed(tablePath, tablePathKey);
  // The declaration, kept by its content for the same lists: the statement holds random values, so a host that builds an
  // equal declaration in a new object on each render would otherwise regenerate every row. Keyed on its JSON, as
  // `CreateTableModal` keys its draft on the spec's JSON: a declaration arrives as JSON.
  const keptCapabilities = useKeptWhileKeyed(
    capabilities,
    capabilities === undefined ? undefined : JSON.stringify(capabilities),
  );
  const [rowCount, setRowCount] = useState(10);
  const [refreshKey, setRefreshKey] = useState(0);
  // The run's own state (#3316): whether one is in flight, the refusal it ended in, and a counter bumped by every
  // close, so an answer that settles after the dialog was closed or opened again changes nothing.
  const [isRunning, setIsRunning] = useState(false);
  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const openingRef = useRef(0);

  /** Closes the dialog, forgetting the run in flight so an outcome that arrives after it is dropped. */
  const handleClose = useCallback(() => {
    openingRef.current += 1;
    setIsRunning(false);
    setFailureMessage(null);
    onClose();
  }, [onClose]);

  // A host that closes the dialog on its own (`isOpen` falls) drops the run in flight as well.
  useEffect(() => {
    if (!isOpen) {
      openingRef.current += 1;
      // oxlint-disable-next-line react/set-state-in-effect -- the close is the host's own `isOpen` prop, an event no handler of this component carries.
      setIsRunning(false);
      setFailureMessage(null);
    }
  }, [isOpen]);

  // Escape closes the dialog, as it closes the Code Generator (#3748); an Escape a layer above it already handled is left alone.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      handleClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, handleClose]);
  // Why `databaseType` is refused, or null for an engine the page's catalog serves and for no connection at all (FND-1):
  // capabilities without a type are refused too. The statement checks it before any writing rule is read, so a refused
  // value never reaches a per-engine table, and a declaration never reaches a generator without its engine.
  const engineCatalog = useEngineCatalog();
  const typeRefusal = connectionEngineRefusal(engineCatalog, databaseType, capabilities);
  // The served engine whose catalog entry the statement's names are quoted by; undefined for no connection.
  const engine =
    typeRefusal !== null || databaseType === undefined ? undefined : servedEngine(engineCatalog, databaseType);
  // This dialog takes no connection name, so the notice names "This connection".
  const typeNotice = typeRefusal === null ? null : unavailableConnectionNotice({}, typeRefusal.sentence);

  // The failed read that left the object's columns unknown: no statement is written from it, and none is asked for.
  const readFailure = typeNotice === null && tableSchema === null ? schemaError : null;

  // An engine whose provider package writes Generate Test Data's whole request on a server (its dialect row names that
  // function): the dialog asks the shell for it and shows the answer as written, whatever the engine's language.
  const packageWrites = engine !== undefined && testDataFunctionNamed(engine);
  // What the request is asked for: the engine, the object, the row count and the Regenerate count, so a change of any
  // asks again and an answer for an earlier ask is never shown.
  const askKey = `${databaseType ?? ""}\u0000${tablePathKey}\u0000${rowCount}\u0000${refreshKey}`;
  const [packageAnswer, setPackageAnswer] = useState<{
    readonly key: string;
    readonly text?: string;
    readonly sentence?: string;
  } | null>(null);
  useEffect(() => {
    if (!isOpen || !packageWrites || writeTestDataRequest === undefined || readFailure !== null) return undefined;
    let current = true;
    const columns = (tableSchema?.columns ?? []).map(({ name, type }) => ({ name, type }));
    const names = new Set(columns.map(({ name }) => name));
    // The columns under a unique constraint, as the SQL INSERT reads them: the primary key and every column of a
    // unique index, each one of the columns asked with.
    const unique = [
      ...new Set([
        ...(tableSchema?.columns ?? []).filter((c) => c.isPrimary).map((c) => c.name),
        ...(Array.isArray(tableSchema?.indexes)
          ? tableSchema.indexes.filter((index) => index.unique).flatMap((index) => index.columns)
          : []),
      ]),
    ].filter((name) => names.has(name));
    writeTestDataRequest(keptTablePath, columns, { rows: rowCount, unique }).then(
      (text) => {
        if (current) setPackageAnswer({ key: askKey, text });
      },
      (error: unknown) => {
        if (!current) return;
        const sentence =
          error instanceof Error && error.message !== "" ? error.message : TEST_DATA_REQUEST_UNAVAILABLE_SENTENCE;
        setPackageAnswer({ key: askKey, sentence });
      },
    );
    return () => {
      current = false;
    };
  }, [isOpen, packageWrites, writeTestDataRequest, askKey, keptTablePath, rowCount, tableSchema, readFailure]);
  // The answer for this ask, or undefined while it is asked for.
  const answered = packageWrites && packageAnswer?.key === askKey ? packageAnswer : undefined;
  const packageSentence = !packageWrites
    ? null
    : writeTestDataRequest === undefined
      ? TEST_DATA_REQUEST_UNAVAILABLE_SENTENCE
      : (answered?.sentence ?? null);
  const refusalNotice =
    typeNotice ?? (packageSentence === null ? null : { title: "Test data unavailable", description: packageSentence });
  // Copy and Execute wait for a request to hand over.
  const awaitingRequest = packageWrites && refusalNotice === null && answered?.text === undefined;

  const columnConfigs = useMemo(() => {
    // The package picks each value of a request it writes, so no generator is read for its columns.
    if (!tableSchema?.columns || packageWrites) return [];
    const foreignKeyColumns = new Set(tableSchema.foreignKeys?.map((fk) => fk.columnName));
    return tableSchema.columns.map((col) => {
      // The FAMILY where the provider reports one, and the declaration otherwise (#1033):
      // An engine may report `enum('int','text')` in `type`, and every test below is a
      // substring test, so the declaration alone types an ENUM of two words as a number.
      const inferred = inferFakerType(col.name, col.baseType ?? col.type);
      // A foreign key is decided by the catalog, not by its name: `dept_id` and `manager` are both
      // references, and `manager` would otherwise be generated as an age (#1400).
      return { ...col, faker: foreignKeyColumns.has(col.name) ? FOREIGN_KEY_FAKER : inferred };
    });
  }, [tableSchema, packageWrites]);

  const foreignKeyNames = columnConfigs.filter((c) => c.faker.generator === "foreignKey").map((c) => c.name);

  // The columns whose type Studio generates no value of (#3825), and those of them an INSERT cannot leave out.
  const noGenerator = columnConfigs.filter((c) => c.faker.generator === "none");
  const requiredNames = noGenerator.filter((c) => !c.nullable && c.defaultValue === undefined).map((c) => c.name);

  const generatedQuery = useMemo(() => {
    if (typeRefusal !== null || packageWrites || !tableSchema?.columns || columnConfigs.length === 0) return "";
    return testDataInsert({
      tableSchema,
      columnConfigs,
      rowCount,
      generation: refreshKey,
      tablePath: keptTablePath,
      databaseType,
      engine,
      capabilities: keptCapabilities,
    });
  }, [
    tableSchema,
    columnConfigs,
    rowCount,
    refreshKey,
    keptTablePath,
    databaseType,
    engine,
    keptCapabilities,
    typeRefusal,
    packageWrites,
  ]);
  // What the preview shows and Copy and Execute hand over: the package's answer as written, or the INSERT.
  const shownRequest = packageWrites ? (answered?.text ?? "") : generatedQuery;
  // The columns panel: each column and its type where the package writes the request, else each column's generator.
  const packageColumns = packageWrites ? (tableSchema?.columns ?? []) : [];
  const columnCount = packageWrites
    ? packageColumns.length
    : columnConfigs.filter((c) => !LEFT_OUT_GENERATORS.has(c.faker.generator)).length;

  /**
   * Runs the statement shown, waits for the host's answer and keeps the dialog when that answer is a refusal with a
   * message or a rejection (#3316). Only `false` beside a message keeps it open: every other outcome, the empty one
   * of an old one-argument host included, closes the dialog as before.
   */
  const handleExecute = async () => {
    const statement = shownRequest;
    setIsRunning(true);
    setFailureMessage(null);
    const opening = openingRef.current;
    let failure: string | undefined;
    try {
      const outcome = await onExecuteQuery(statement, (message) => {
        failure = message;
      });
      if (outcome !== false) failure = undefined;
    } catch (error) {
      failure = error instanceof Error && error.message !== "" ? error.message : TEST_DATA_RUN_FAILED_SENTENCE;
    }
    if (opening !== openingRef.current) return;
    if (failure === undefined) {
      handleClose();
      return;
    }
    setIsRunning(false);
    setFailureMessage(failure);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a layer on the fixed overlay; `<dialog open>` keeps its UA position and margin here, and showModal would take the page's focus from the shell.
        role="dialog"
        aria-modal="true"
        aria-label="Test Data Generator"
        className="bg-overlay border border-hairline-strong rounded-xl shadow-2xl w-full max-w-2xl mx-4 max-h-[85vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-hairline">
          <div className="flex items-center gap-2">
            <WandSparkles strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-amber" />
            <span className="text-xs font-medium text-fg">Test Data Generator</span>
            <span className="text-xs text-fg-muted font-mono">{tableName}</span>
          </div>
          <button
            onClick={handleClose}
            aria-label="Close"
            title="Close"
            className="p-1 rounded hover:bg-fill text-fg-muted"
          >
            <X strokeWidth={1.5} className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* A failed read leaves nothing to write, so it draws neither the controls nor the columns. */}
        {readFailure === null && (
          <>
            {/* Controls */}
            <div className="px-5 py-3 border-b border-hairline bg-surface flex items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-xs text-fg-muted font-medium">Rows:</span>
                <div className="flex items-center gap-1">
                  {[5, 10, 25, 50, 100].map((n) => (
                    <button
                      key={n}
                      onClick={() => setRowCount(n)}
                      className={cn(
                        "px-2 py-0.5 rounded text-xs font-medium transition-colors",
                        rowCount === n
                          ? "bg-hue-amber-tint/20 text-hue-amber border border-hue-amber-tint/20"
                          : "text-fg-muted hover:text-fg-secondary hover:bg-fill",
                      )}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              <button
                onClick={() => setRefreshKey((k) => k + 1)}
                className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-fg-muted hover:text-fg-secondary hover:bg-fill transition-colors"
                title="Regenerate random data"
              >
                <RefreshCw strokeWidth={1.5} className="w-3 h-3" /> Regenerate
              </button>
            </div>

            {/* Column mapping preview */}
            <div data-testid="test-data-columns" className="px-5 py-2 border-b border-hairline bg-surface">
              <div className="flex flex-wrap gap-1.5">
                {columnConfigs.map((col) => (
                  <span
                    key={col.name}
                    className={cn(
                      "text-xs px-1.5 py-0.5 rounded font-mono",
                      LEFT_OUT_GENERATORS.has(col.faker.generator)
                        ? "bg-overlay text-fg-subtle line-through"
                        : "bg-hue-amber-tint/10 text-hue-amber/80",
                    )}
                    title={`${col.name} → ${col.faker.generator} (e.g., ${col.faker.example})`}
                  >
                    {col.name}: {col.faker.generator}
                  </span>
                ))}
                {packageColumns.map((col) => (
                  <span
                    key={col.name}
                    className="text-xs px-1.5 py-0.5 rounded font-mono bg-hue-amber-tint/10 text-hue-amber/80"
                  >
                    {col.name}: {col.type}
                  </span>
                ))}
              </div>
              {foreignKeyNames.length > 0 && (
                <p className="mt-2 text-xs text-fg-subtle">
                  Foreign key columns are left out of the INSERT ({foreignKeyNames.join(", ")}). Fill them with ids that
                  exist in the table they reference if they are NOT NULL.
                </p>
              )}
              {noGenerator.length > 0 && (
                <p data-testid="test-data-no-generator" className="mt-2 text-xs text-fg-subtle">
                  {`Left out of the INSERT, because Studio generates no values of their type: ${noGenerator.map((c) => `${c.name} (${c.type})`).join(", ")}.`}
                  {requiredNames.length > 0 && (
                    <span className="text-warning">
                      {` The INSERT fails until you add a value for each that is NOT NULL, has no default and is not computed by the engine: ${requiredNames.join(", ")}.`}
                    </span>
                  )}
                </p>
              )}
            </div>
          </>
        )}

        {/* Preview */}
        <div className="flex-1 overflow-auto relative">
          {readFailure !== null ? (
            <div data-testid="test-data-schema-error" className="flex items-start gap-2 p-5 text-warning">
              <SchemaReadFailure message={readFailure} />
            </div>
          ) : refusalNotice === null ? (
            <pre className="p-5 text-xs font-mono text-hue-blue-alt whitespace-pre-wrap leading-relaxed">
              {shownRequest}
            </pre>
          ) : (
            <div className="p-5">
              <span className="text-xs font-medium text-warning">{refusalNotice.title}</span>
              <p data-testid="test-data-refusal" className="text-xs text-fg-tertiary mt-0.5 break-words">
                {refusalNotice.description}
              </p>
            </div>
          )}
        </div>

        {/* Why the last run did not land, where the results pane under the dialog cannot say it (#3316) */}
        {failureMessage !== null && (
          <div className="px-5 pb-3">
            <div
              role="alert"
              className="p-3 rounded-lg bg-danger-tint/10 border border-danger-tint/20 flex items-start gap-2"
            >
              <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 text-danger shrink-0 mt-0.5" />
              <span className="text-xs text-danger whitespace-pre-wrap break-words">{failureMessage}</span>
            </div>
          </div>
        )}

        {/* Actions, of which a failed read leaves none */}
        {readFailure === null && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-hairline bg-surface">
            <p className="text-xs text-fg-subtle">{`${columnCount} columns • ${rowCount} rows`}</p>
            <div className="flex items-center gap-2">
              {/*
                `CopyButton` rather than a local `copied` flag (B43): the flag flipped in the
                same statement that started the write, which reads "Copied!" over an empty
                clipboard wherever `navigator.clipboard` is absent: plain HTTP off loopback,
                which several distribution channels are. A refused type offers neither: there is no statement.
              */}
              {refusalNotice === null && !awaitingRequest && (
                <>
                  {shownRequest.trim() !== "" && (
                    <CopyButton
                      text={shownRequest}
                      testId="test-data-copy"
                      className="gap-1.5 px-3 py-1.5 rounded-lg bg-fill text-xs font-medium hover:bg-fill-strong"
                    />
                  )}
                  <button
                    onClick={handleExecute}
                    disabled={isRunning || shownRequest.trim() === ""}
                    className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-warning-solid hover:bg-warning-solid-hover text-white text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isRunning ? (
                      <>
                        <LoaderCircle strokeWidth={1.5} className="w-3 h-3 animate-spin" /> Running...
                      </>
                    ) : (
                      <>
                        <Play strokeWidth={1.5} className="w-3 h-3 fill-current" /> Execute
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
