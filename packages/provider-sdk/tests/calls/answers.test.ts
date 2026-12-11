/**
 * The host reads what a console execute answered, once, before it pumps a row, and refuses by name a member it cannot
 * read; it reads what a tree call answered against its action's form the
 * same way, what a source call answered against the SDK's closed source document, and
 * what a monitoring panel, pool statistics, health, maintenance run or maintenance preview call answered against its SDK
 * type, and what a key scan answered against its request and the engine's key scan shape.
 *
 * Each case hands one of the answer checks one answer and asserts the exact refusal list: a pointer
 * into the answer, the key where the answer has one it cannot have, and never a value of the answer. A getter is planted
 * where a member is read and counts its calls, so a case shows it was never called. Every planted value is generated at
 * run time.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AGENT_READING_COLUMNS_MAX,
  type AgentReadingAnswer,
  type AgentReadingRequest,
  ANSWER_LIST_MAX,
  type AnswerCheck,
  type CallRefusal,
  CallRefusalError,
  type CallRefusalRule,
  callRefusalSentence,
  checkAgentReadingAnswer,
  checkCancelAnswer,
  checkEditAnswer,
  checkEndScopeAnswer,
  checkExecuteAnswer,
  checkHealthAnswer,
  checkKeyScanAnswer,
  checkMaintenancePreviewAnswer,
  checkMaintenanceRunAnswer,
  checkPanelAnswer,
  checkPoolStatsAnswer,
  checkSourceAnswer,
  checkTreeAnswer,
  EDIT_CHARACTER_LIMIT,
  EDIT_PLAN_EXECUTABLE_LIMIT,
  type EditApplyRequest,
  type EditCurrentRequest,
  type EditPlanRequest,
  type EditRequest,
  editUnitExecutableLength,
  isKeyScanCursor,
  KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH,
  type KeyScanAnswer,
  type KeyScanRequest,
  type MonitoringPanelRequest,
  PAGE_MAX_BYTES,
  SOURCE_CHARACTER_LIMIT,
  SOURCE_PART_LIMIT,
  type SourceRequest,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { composeStatementLanguageData, type KeyScanShape } from "@libredb/provider-sdk/manifest";
import { plantedReading } from "../helpers/planted-reading";

const marker = (): string => randomUUID();

/** A revoked Proxy: every reading of it throws. */
function revoked(): object {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

/** Throws an error of its own. */
function thrower(): never {
  throw new Error(marker());
}

/**
 * A list that says it is `length` long and holds no item, counting in `reads` each reading of an item's descriptor; its
 * length is a Proxy's answer (`listOfLength`), so it holds no memory for it.
 */
function longList(length: number, reads: { count: number }): unknown[] {
  return listOfLength(length, reads);
}

/** `target` behind a trap whose reading of its length's descriptor runs `onLength`, which answers that descriptor. */
function onLengthRead<T extends object>(
  target: T,
  onLength: (descriptor: PropertyDescriptor | undefined) => PropertyDescriptor | undefined,
): T {
  return new Proxy(target, {
    getOwnPropertyDescriptor: (inner, key) =>
      key === "length"
        ? onLength(Reflect.getOwnPropertyDescriptor(inner, key))
        : Reflect.getOwnPropertyDescriptor(inner, key),
  });
}

/**
 * A list that holds no item and whose length is `length`, answered alike by its length's descriptor and by its `get`
 * trap, so a reader of either form meets it; each reading of an item's descriptor is counted in `reads`.
 */
function listOfLength(length: unknown, reads: { count: number }): unknown[] {
  return new Proxy([] as unknown[], {
    get: (target, key) => (key === "length" ? length : Reflect.get(target, key)),
    getOwnPropertyDescriptor: (target, key) => {
      if (key === "length") return { ...Reflect.getOwnPropertyDescriptor(target, key), value: length };
      reads.count += 1;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
}

/** A length that converts to 0 on its first conversion and to `after` on every later one. */
function shiftingLength(after: number): object {
  let conversions = 0;
  return { valueOf: () => (conversions++ === 0 ? 0 : after) };
}

/**
 * Each length that is no count, made fresh by its function so a shifting one starts unconverted: a length whose
 * conversion shifts, text, a fraction, a negative number and NaN.
 */
function nonCountLengths(): readonly (() => unknown)[] {
  return [() => shiftingLength(3), () => "1", () => 1.5, () => -1, () => Number.NaN];
}

function unreadable(pointer: string, name?: string): CallRefusal {
  return name === undefined
    ? { rule: "execute-answer-unreadable", pointer }
    : { rule: "execute-answer-unreadable", pointer, name };
}

/** A result source over `columns`, with `rowCount` when given; its functions are never called by the check. */
function sourceOf(columns: unknown = [{ name: "id" }], rowCount?: unknown): Record<string, unknown> {
  return {
    columns,
    ...(rowCount === undefined ? {} : { rowCount }),
    next: () => Promise.reject(new Error("the check pulled a source")),
    close: () => Promise.reject(new Error("the check closed a source")),
  };
}

/** A well-formed answer, with `over` replacing its members. */
function answerOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { results: [sourceOf()], warnings: [], executionTimeMs: 3, pageApplied: false, ...over };
}

/** `base` with `key` an accessor counting its calls in `reads`. */
function withAccessor(base: object, key: string, reads: { count: number }, value: unknown = marker()): object {
  return Object.defineProperty(base, key, {
    enumerable: true,
    get() {
      reads.count += 1;
      return value;
    },
  });
}

/** The refusals `checkExecuteAnswer` answers for `answer`, none where it reads the answer. */
function executeRefusals(answer: unknown): readonly CallRefusal[] {
  const check = checkExecuteAnswer(answer);
  return check.kind === "read" ? [] : check.refusals;
}

/** The refusals `checkTreeAnswer` answers for `answer` to `request`, none where it reads the answer. */
function treeRefusals(request: TreeRequest, answer: unknown): readonly CallRefusal[] {
  const check = checkTreeAnswer(request, answer);
  return check.kind === "read" ? [] : check.refusals;
}

describe("checkExecuteAnswer", () => {
  test("an execute answer's result list, first row count, execution time, warning list or warning outside the SDK's types is refused as execute-answer-unreadable at its pointer, a getter never called", () => {
    const reads = { count: 0 };

    // Vacuity: well-formed answers pass, with any execution time a finite non-negative number and warnings of the SDK.
    for (const executionTimeMs of [0, 1.5, 1e9]) expect(executeRefusals(answerOf({ executionTimeMs }))).toEqual([]);
    expect(
      executeRefusals(
        answerOf({
          results: [sourceOf([{ name: "a" }, { name: "b", type: "text" }], 0), sourceOf(marker(), -1)],
          warnings: [{ message: marker() }, { message: marker(), code: 7, severity: "W" }, { message: "", code: "c" }],
        }),
      ),
    ).toEqual([]);
    expect(executeRefusals(answerOf({ results: [] }))).toEqual([]);
    expect(executeRefusals(answerOf({ results: [sourceOf(undefined, 2 ** 53 - 1)] }))).toEqual([]);

    // The execution time.
    for (const executionTimeMs of [-1, Number.NaN, Number.POSITIVE_INFINITY, "1", null, undefined]) {
      expect(executeRefusals(answerOf({ executionTimeMs }))).toEqual([unreadable("/executionTimeMs")]);
    }
    const { executionTimeMs: _, ...timeless } = answerOf();
    expect(executeRefusals(timeless)).toEqual([unreadable("/executionTimeMs")]);
    expect(executeRefusals(withAccessor(answerOf(), "executionTimeMs", reads, 1))).toEqual([
      unreadable("/executionTimeMs"),
    ]);

    // The result list and the first result's row count; a later result is not read.
    for (const results of [marker(), null, { 0: sourceOf() }]) {
      expect(executeRefusals(answerOf({ results }))).toEqual([unreadable("/results")]);
    }
    expect(executeRefusals(withAccessor(answerOf(), "results", reads, []))).toEqual([unreadable("/results")]);
    for (const rowCount of [-1, 1.5, 2 ** 53, null, "1", Number.NaN]) {
      expect(executeRefusals(answerOf({ results: [sourceOf(undefined, rowCount)] }))).toEqual([
        unreadable("/results/0/rowCount"),
      ]);
    }
    expect(executeRefusals(answerOf({ results: [withAccessor(sourceOf(), "rowCount", reads, 1)] }))).toEqual([
      unreadable("/results/0/rowCount"),
    ]);

    // The first result's columns: a list of named columns, each name text, not empty and not repeated.
    const { columns: _columns, ...columnless } = sourceOf();
    for (const source of [sourceOf(marker()), sourceOf(null), sourceOf({ 0: { name: "a" } }), columnless]) {
      expect(executeRefusals(answerOf({ results: [source] }))).toEqual([unreadable("/results/0/columns")]);
    }
    expect(
      executeRefusals(
        answerOf({
          results: [
            sourceOf([
              { name: "a" },
              { name: "" },
              { name: 7 },
              null,
              withAccessor({}, "name", reads, "z"),
              { name: "a" },
            ]),
          ],
        }),
      ),
    ).toEqual([
      unreadable("/results/0/columns/1/name"),
      unreadable("/results/0/columns/2/name"),
      unreadable("/results/0/columns/3/name"),
      unreadable("/results/0/columns/4/name"),
      unreadable("/results/0/columns/5/name"),
    ]);
    expect(executeRefusals(answerOf({ results: [withAccessor(sourceOf(), "columns", reads, [])] }))).toEqual([
      unreadable("/results/0/columns"),
    ]);
    expect(executeRefusals(answerOf({ results: [null] }))).toEqual([unreadable("/results/0/columns")]);

    // The warning list and each warning.
    for (const warnings of [marker(), null, undefined, { 0: { message: "m" } }]) {
      expect(executeRefusals(answerOf({ warnings }))).toEqual([unreadable("/warnings")]);
    }
    expect(executeRefusals(withAccessor(answerOf(), "warnings", reads, []))).toEqual([unreadable("/warnings")]);
    const extra = marker();
    expect(
      executeRefusals(
        answerOf({
          warnings: [
            null,
            marker(),
            { message: 1 },
            { message: "m", code: {} },
            { message: "m", [extra]: 1 },
            withAccessor({}, "message", reads),
            { message: "m", severity: 1 },
            { code: 1 },
            new (class Warning {
              message = "m";
            })(),
          ],
        }),
      ),
    ).toEqual([
      unreadable("/warnings/0"),
      unreadable("/warnings/1"),
      unreadable("/warnings/2/message"),
      unreadable("/warnings/3/code"),
      unreadable(`/warnings/4/${extra}`, extra),
      unreadable("/warnings/5/message"),
      unreadable("/warnings/6/severity"),
      unreadable("/warnings/7/message"),
      unreadable("/warnings/8"),
    ]);
    const holed: unknown[] = [{ message: "m" }];
    holed.length = 2;
    expect(executeRefusals(answerOf({ warnings: holed }))).toEqual([unreadable("/warnings/1")]);

    // An answer that is no object has none of its members; an inherited name is a key like any other.
    for (const answer of [undefined, null, marker(), 1]) {
      expect(executeRefusals(answer)).toEqual([
        unreadable("/results"),
        unreadable("/executionTimeMs"),
        unreadable("/warnings"),
      ]);
    }
    expect(executeRefusals(answerOf({ warnings: [{ message: "m", constructor: 1 }] }))).toEqual([
      unreadable("/warnings/0/constructor", "constructor"),
    ]);

    expect(reads.count).toBe(0);
  });

  test("a column's vector shape is read as a closed record of the SDK's type, and refused by pointer otherwise", () => {
    const reads = { count: 0 };
    const at = (index: number, member?: string): string =>
      member === undefined ? `/results/0/columns/${index}/vector` : `/results/0/columns/${index}/vector/${member}`;
    const refusalsOf = (...vectors: unknown[]): readonly CallRefusal[] =>
      executeRefusals(
        answerOf({ results: [sourceOf(vectors.map((vector, index) => ({ name: `c${index}`, vector })))] }),
      );

    // Vacuity: every kind, every element type, a null or counted dimension, and each sparse encoding pass; a column
    // with no vector, or an own vector with no value, reads as having none.
    expect(
      executeRefusals(
        answerOf({
          results: [
            sourceOf([
              { name: "a" },
              { name: "b", vector: undefined },
              { name: "c", type: marker(), vector: { kind: "dense", dtype: "float32", dimension: 4 } },
              { name: "d", vector: { kind: "sparse", dtype: "float32", dimension: null, sparseEncoding: "index-map" } },
              { name: "e", vector: { kind: "sparse", dtype: "uint8", dimension: 0, sparseEncoding: "indices-values" } },
              { name: "f", vector: { kind: "multi", dtype: "bfloat16", dimension: 2 ** 53 - 1 } },
            ]),
          ],
        }),
      ),
    ).toEqual([]);
    for (const dtype of ["float32", "float64", "float16", "bfloat16", "int8", "uint8", "binary"]) {
      expect(refusalsOf({ kind: "dense", dtype, dimension: 1 })).toEqual([]);
    }
    expect(refusalsOf(Object.assign(Object.create(null), { kind: "dense", dtype: "int8", dimension: 1 }))).toEqual([]);

    // A vector that is no plain record, or behind an accessor, is refused at the vector, its getter never called.
    for (const vector of [null, marker(), 1, [], new (class Shape {})()]) {
      expect(refusalsOf(vector)).toEqual([unreadable(at(0))]);
    }
    expect(
      executeRefusals(answerOf({ results: [sourceOf([withAccessor({ name: "a" }, "vector", reads, {})])] })),
    ).toEqual([unreadable(at(0))]);

    // A vector a column inherits, as a getter or a data value anywhere on its prototype chain, is refused at the
    // vector, its getter never called: a reader of `column.vector` would find it, and it was never read as a shape.
    const inheritedGetter = new (class Column {
      name = "a";
      get vector(): unknown {
        reads.count += 1;
        return { kind: marker(), dtype: { nested: marker() }, dimension: marker() };
      }
    })();
    const inheritedData = Object.create(Object.create({ vector: { kind: marker() } }), {
      name: { value: "a", enumerable: true },
    });
    for (const column of [inheritedGetter, inheritedData]) {
      expect(executeRefusals(answerOf({ results: [sourceOf([column])] }))).toEqual([unreadable(at(0))]);
    }

    // A key outside the four is named; a member missing, an accessor or outside its vocabulary is refused at its pointer.
    const extra = marker();
    expect(refusalsOf({ kind: "dense", dtype: "float32", dimension: 4, [extra]: marker() })).toEqual([
      unreadable(at(0, extra), extra),
    ]);
    expect(refusalsOf({ dtype: "float32", dimension: 4 })).toEqual([unreadable(at(0, "kind"))]);
    expect(refusalsOf({ kind: "dense", dimension: 4 })).toEqual([unreadable(at(0, "dtype"))]);
    expect(refusalsOf({ kind: "dense", dtype: "float32" })).toEqual([unreadable(at(0, "dimension"))]);
    expect(refusalsOf(withAccessor({ dtype: "float32", dimension: 4 }, "kind", reads, "dense"))).toEqual([
      unreadable(at(0, "kind")),
    ]);
    for (const kind of [marker(), "Dense", 1, null, undefined]) {
      expect(refusalsOf({ kind, dtype: "float32", dimension: 4 })).toEqual([unreadable(at(0, "kind"))]);
    }
    for (const dtype of [marker(), "float", 1, null]) {
      expect(refusalsOf({ kind: "dense", dtype, dimension: 4 })).toEqual([unreadable(at(0, "dtype"))]);
    }
    for (const dimension of [1.5, -1, Number.NaN, "4", 2 ** 53, undefined]) {
      expect(refusalsOf({ kind: "dense", dtype: "float32", dimension })).toEqual([unreadable(at(0, "dimension"))]);
    }
    for (const sparseEncoding of [marker(), "index_map", 1, null]) {
      expect(refusalsOf({ kind: "sparse", dtype: "float32", dimension: null, sparseEncoding })).toEqual([
        unreadable(at(0, "sparseEncoding")),
      ]);
    }

    // A sparse column states its encoding, and a dense or multi column states none.
    expect(
      refusalsOf(
        { kind: "sparse", dtype: "float32", dimension: null },
        { kind: "sparse", dtype: "float32", dimension: null, sparseEncoding: undefined },
        { kind: "dense", dtype: "float32", dimension: 4, sparseEncoding: "index-map" },
        { kind: "multi", dtype: "float32", dimension: 2, sparseEncoding: "indices-values" },
      ),
    ).toEqual([
      unreadable(at(0, "sparseEncoding")),
      unreadable(at(1, "sparseEncoding")),
      unreadable(at(2, "sparseEncoding")),
      unreadable(at(3, "sparseEncoding")),
    ]);

    // A column whose name is refused is not read further; a reading that throws is refused at the pointer being read.
    expect(
      executeRefusals(
        answerOf({
          results: [
            sourceOf([
              { name: "", vector: marker() },
              { name: "b", vector: revoked() },
            ]),
          ],
        }),
      ),
    ).toEqual([unreadable("/results/0/columns/0/name"), unreadable(at(1))]);
    const throwing = new Proxy(
      { name: "a", vector: {} },
      {
        getOwnPropertyDescriptor: (target, key) =>
          key === "vector" ? thrower() : Reflect.getOwnPropertyDescriptor(target, key),
      },
    );
    expect(executeRefusals(answerOf({ results: [sourceOf([throwing])] }))).toEqual([unreadable(at(0))]);
    const kindThrows = new Proxy(
      { kind: "dense", dtype: "float32", dimension: 4 },
      {
        getOwnPropertyDescriptor: (target, key) =>
          key === "kind" ? thrower() : Reflect.getOwnPropertyDescriptor(target, key),
      },
    );
    expect(refusalsOf(kindThrows)).toEqual([unreadable(at(0, "kind"))]);

    // No refusal carries a value.
    const planted = marker();
    const sentences = refusalsOf({ kind: planted, dtype: planted, dimension: planted }).map(callRefusalSentence);
    expect(sentences.join(" ")).not.toContain(planted);
    expect(reads.count).toBe(0);
  });

  test("a first result's sparseRows that is not true is refused at its pointer, and an accessor is never read", () => {
    const reads = { count: 0 };
    for (const sparseRows of [false, 1, "true", null, {}, marker()]) {
      expect(executeRefusals(answerOf({ results: [{ ...sourceOf(), sparseRows }] }))).toEqual([
        unreadable("/results/0/sparseRows"),
      ]);
    }
    expect(executeRefusals(answerOf({ results: [withAccessor(sourceOf(), "sparseRows", reads, true)] }))).toEqual([
      unreadable("/results/0/sparseRows"),
    ]);
    // A statement the first result inherits is one a reader of `source.sparseRows` would find and the check never read.
    const inherited = Object.assign(Object.create({ sparseRows: true }) as object, sourceOf());
    expect(executeRefusals(answerOf({ results: [inherited] }))).toEqual([unreadable("/results/0/sparseRows")]);
    expect(reads.count).toBe(0);
  });

  test("a first result that states sparseRows true, or does not state it, is read", () => {
    const stated = { ...sourceOf(), sparseRows: true };
    for (const results of [[stated], [sourceOf()], [{ ...sourceOf(), sparseRows: undefined }], [sourceOf(), stated]]) {
      expect(executeRefusals(answerOf({ results }))).toEqual([]);
    }
    // Only the first result is read, so a later result's statement is not.
    expect(executeRefusals(answerOf({ results: [sourceOf(), { ...sourceOf(), sparseRows: false }] }))).toEqual([]);
  });

  test("an optional execute answer member present with no value reads as absent, as it does in a tree answer", () => {
    const source = { ...sourceOf(), rowCount: undefined };

    expect(
      executeRefusals(
        answerOf({ results: [source], warnings: [{ message: marker(), code: undefined, severity: undefined }] }),
      ),
    ).toEqual([]);
    // A required member present with no value is still missing.
    expect(executeRefusals(answerOf({ warnings: [{ message: undefined }] }))).toEqual([
      unreadable("/warnings/0/message"),
    ]);
  });

  test("an execute answer's refusal sentence names the pointer and the key, never a value", () => {
    const planted = marker();
    const refusals = [
      ...executeRefusals(answerOf({ executionTimeMs: planted })),
      ...executeRefusals(answerOf({ warnings: [{ message: planted, [planted]: planted }] })),
    ];

    expect(refusals.map(callRefusalSentence)).toEqual([
      'The execute answer value at "/executionTimeMs" is missing, an accessor, or not of the type the provider contract defines there, so Studio did not read it.',
      `The execute answer has the key ${JSON.stringify(planted)} at ${JSON.stringify(`/warnings/0/${planted}`)}, which a warning cannot have, so Studio did not read it.`,
    ]);
    expect(new CallRefusalError(refusals.slice(0, 1)).message).not.toContain(planted);
  });

  test("an execute answer the check reads is answered as itself, by reference, and a refused one as its refusals alone", () => {
    const answer = answerOf();
    const read: AnswerCheck<unknown> = checkExecuteAnswer(answer);
    expect(read).toEqual({ kind: "read", answer });
    expect(read.kind === "read" && read.answer).toBe(answer);

    const refused = checkExecuteAnswer(answerOf({ executionTimeMs: marker() }));
    expect(refused).toEqual({ kind: "refused", refusals: [unreadable("/executionTimeMs")] });
    expect(Object.keys(refused)).toEqual(["kind", "refusals"]);
  });

  test("an execute answer whose reading throws is refused at the pointer being read, and the check never throws", () => {
    // A revoked Proxy throws on every reading: as the answer, its result list, its first result, the first result's
    // columns, a column, the warning list and a warning.
    expect(executeRefusals(revoked())).toEqual([
      unreadable("/results"),
      unreadable("/executionTimeMs"),
      unreadable("/warnings"),
    ]);
    expect(executeRefusals(answerOf({ results: revoked() }))).toEqual([unreadable("/results")]);
    expect(executeRefusals(answerOf({ results: [revoked()] }))).toEqual([
      unreadable("/results/0/columns"),
      unreadable("/results/0/rowCount"),
      unreadable("/results/0/sparseRows"),
    ]);
    expect(executeRefusals(answerOf({ results: [sourceOf(revoked())] }))).toEqual([unreadable("/results/0/columns")]);
    expect(executeRefusals(answerOf({ results: [sourceOf([{ name: "a" }, revoked()])] }))).toEqual([
      unreadable("/results/0/columns/1/name"),
    ]);
    expect(executeRefusals(answerOf({ warnings: revoked() }))).toEqual([unreadable("/warnings")]);
    expect(executeRefusals(answerOf({ warnings: [{ message: "m" }, revoked()] }))).toEqual([unreadable("/warnings/1")]);

    // A trap that throws while one member is read is refused at that member, and the answer's other members are read.
    const answer = new Proxy(answerOf({ executionTimeMs: marker() }), {
      getOwnPropertyDescriptor: (target, key) =>
        key === "results" ? thrower() : Reflect.getOwnPropertyDescriptor(target, key),
    });
    expect(executeRefusals(answer)).toEqual([unreadable("/results"), unreadable("/executionTimeMs")]);
    const warning = new Proxy(
      { message: "m", code: 1 },
      {
        getOwnPropertyDescriptor: (target, key) =>
          key === "code" ? thrower() : Reflect.getOwnPropertyDescriptor(target, key),
      },
    );
    expect(executeRefusals(answerOf({ warnings: [warning, { message: 1 }] }))).toEqual([
      unreadable("/warnings/0/code"),
      unreadable("/warnings/1/message"),
    ]);
    const results = new Proxy([sourceOf()], {
      getOwnPropertyDescriptor: (target, key) =>
        key === "0" ? thrower() : Reflect.getOwnPropertyDescriptor(target, key),
    });
    expect(executeRefusals(answerOf({ results }))).toEqual([unreadable("/results/0")]);
    const warnings = onLengthRead([], thrower);
    expect(executeRefusals(answerOf({ warnings }))).toEqual([unreadable("/warnings")]);
  });

  test("an execute answer list longer than its bound is refused at the list before any item is read, and its first hole is refused once and ends it", () => {
    const reads = { count: 0 };

    expect(executeRefusals(answerOf({ results: longList(ANSWER_LIST_MAX.results + 1, reads) }))).toEqual([
      unreadable("/results"),
    ]);
    expect(executeRefusals(answerOf({ warnings: longList(ANSWER_LIST_MAX.warnings + 1, reads) }))).toEqual([
      unreadable("/warnings"),
    ]);
    expect(executeRefusals(answerOf({ results: [sourceOf(longList(ANSWER_LIST_MAX.columns + 1, reads))] }))).toEqual([
      unreadable("/results/0/columns"),
    ]);
    expect(reads.count).toBe(0);
    // A list as long as its bound is read.
    const columns = Array.from({ length: ANSWER_LIST_MAX.columns }, (_, index) => ({ name: `c${index}` }));
    expect(executeRefusals(answerOf({ results: [sourceOf(columns)] }))).toEqual([]);

    // The first hole is refused at its index, and nothing after it is read.
    const warningsHoled: unknown[] = [{ message: "m" }];
    warningsHoled[2] = null;
    warningsHoled.length = 1000;
    expect(executeRefusals(answerOf({ warnings: warningsHoled }))).toEqual([unreadable("/warnings/1")]);
    const columnsHoled: unknown[] = [{ name: "a" }];
    columnsHoled[2] = null;
    expect(executeRefusals(answerOf({ results: [sourceOf(columnsHoled)] }))).toEqual([
      unreadable("/results/0/columns/1"),
    ]);
  });

  test("an execute answer list whose length is no count is refused at the list before any item is read", () => {
    const reads = { count: 0 };
    for (const length of nonCountLengths()) {
      expect(executeRefusals(answerOf({ results: listOfLength(length(), reads) }))).toEqual([unreadable("/results")]);
      expect(executeRefusals(answerOf({ warnings: listOfLength(length(), reads) }))).toEqual([unreadable("/warnings")]);
      expect(executeRefusals(answerOf({ results: [sourceOf(listOfLength(length(), reads))] }))).toEqual([
        unreadable("/results/0/columns"),
      ]);
    }
    expect(reads.count).toBe(0);
  });
});

function treeUnreadable(pointer: string, name?: string): CallRefusal {
  return name === undefined
    ? { rule: "tree-answer-unreadable", pointer }
    : { rule: "tree-answer-unreadable", pointer, name };
}

/** One request of each action, its container and path fresh for each call. */
function requestsOf(): Readonly<Record<TreeRequest["action"], TreeRequest>> {
  const container = [marker()];
  return {
    containers: { action: "containers" },
    count: { action: "count", container },
    list: { action: "list", container, kind: "table" },
    describe: { action: "describe", path: [...container, marker()], kind: "table" },
    describeMany: { action: "describeMany", container, kind: "table", limit: 2 },
  };
}

/** A well-formed object detail, every optional member present, with `over` replacing its members. */
function detailOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path: [marker(), marker()],
    columns: [
      {
        name: marker(),
        type: marker(),
        baseType: marker(),
        declaredType: marker(),
        nullable: true,
        isPrimary: false,
        defaultValue: marker(),
        defaultExpression: marker(),
        provenance: "sampled",
        projectable: true,
      },
      { name: marker(), type: marker(), nullable: false, isPrimary: true },
    ],
    indexes: [{ name: marker(), columns: [marker()], unique: true }],
    foreignKeys: [
      {
        columnName: marker(),
        referencedTable: marker(),
        referencedPath: [marker(), marker()],
        referencedColumn: marker(),
      },
      { columnName: marker(), referencedTable: marker(), referencedColumn: marker() },
    ],
    exclusionConstraints: [{ name: marker(), definition: marker() }],
    ...over,
  };
}

/** A well-formed answer of each action, every optional member present. */
function answersOf(): Readonly<Record<TreeRequest["action"], Record<string, unknown>>> {
  return {
    containers: {
      containers: [
        { path: [marker()], name: marker(), level: 0, isSessionDefault: true, kinds: ["table"] },
        { path: [marker()], name: marker(), level: 0 },
      ],
    },
    count: {
      counts: { table: { count: 2 }, view: { count: 0, sampledFrom: marker() }, index: { unavailable: marker() } },
    },
    list: {
      objects: [
        {
          path: [marker(), marker()],
          name: marker(),
          kind: "table",
          status: marker(),
          rowCount: 3,
          sizeBytes: 2 ** 53 - 1,
          readRanges: [{ key: marker() }, { prefix: marker() }, { start: marker(), end: marker() }],
        },
        { path: [marker(), marker()], name: marker(), kind: "view" },
      ],
    },
    describe: { detail: detailOf() },
    describeMany: {
      details: [detailOf(), detailOf({ indexes: { unavailable: marker() }, exclusionConstraints: [] })],
      truncated: { limit: 2, reason: marker() },
    },
  };
}

describe("checkTreeAnswer", () => {
  test("a tree answer outside its action's form is refused as tree-answer-unreadable at its pointer, a key it cannot have named and no value carried", () => {
    const requests = requestsOf();
    const planted = marker();
    const extra = `k${marker()}`;

    // An answer that is no plain record is refused once, at the top level, whatever the action.
    for (const action of Object.keys(requests) as TreeRequest["action"][]) {
      for (const answer of [undefined, null, planted, 1, [], new (class Answer {})()]) {
        expect(treeRefusals(requests[action], answer)).toEqual([treeUnreadable("")]);
      }
    }

    // The member its action answers, missing, and a key no form of it has, named in the answer's key order.
    expect(treeRefusals(requests.containers, {})).toEqual([treeUnreadable("/containers")]);
    expect(treeRefusals(requests.count, {})).toEqual([treeUnreadable("/counts")]);
    expect(treeRefusals(requests.list, {})).toEqual([treeUnreadable("/objects")]);
    expect(treeRefusals(requests.describe, {})).toEqual([treeUnreadable("/detail")]);
    expect(treeRefusals(requests.describeMany, {})).toEqual([treeUnreadable("/details")]);
    expect(treeRefusals(requests.list, { [extra]: planted, objects: [], containers: [] })).toEqual([
      treeUnreadable(`/${extra}`, extra),
      treeUnreadable("/containers", "containers"),
    ]);
    expect(treeRefusals(requests.describe, { detail: null })).toEqual([treeUnreadable("/detail")]);

    // A container.
    expect(treeRefusals(requests.containers, { containers: { 0: {} } })).toEqual([treeUnreadable("/containers")]);
    expect(
      treeRefusals(requests.containers, {
        containers: [
          { path: planted, name: 1, level: -1, isSessionDefault: planted, kinds: [1], [extra]: planted },
          { path: [1], name: planted },
          null,
        ],
      }),
    ).toEqual([
      treeUnreadable("/containers/0/path"),
      treeUnreadable("/containers/0/name"),
      treeUnreadable("/containers/0/level"),
      treeUnreadable("/containers/0/isSessionDefault"),
      treeUnreadable("/containers/0/kinds/0"),
      treeUnreadable(`/containers/0/${extra}`, extra),
      treeUnreadable("/containers/1/path/0"),
      treeUnreadable("/containers/1/level"),
      treeUnreadable("/containers/2"),
    ]);
    for (const level of [1.5, Number.NaN, 2 ** 53, "0", null]) {
      expect(treeRefusals(requests.containers, { containers: [{ path: [planted], name: planted, level }] })).toEqual([
        treeUnreadable("/containers/0/level"),
      ]);
    }

    // A count of each kind: its form read by whether it has an own `unavailable`.
    expect(treeRefusals(requests.count, { counts: [] })).toEqual([treeUnreadable("/counts")]);
    expect(
      treeRefusals(requests.count, {
        counts: {
          table: { count: -1 },
          view: null,
          index: { unavailable: 1 },
          sequence: { count: 1, sampledFrom: 2 },
          trigger: { count: 1, [extra]: planted },
          type: { unavailable: planted, count: 1 },
          domain: {},
        },
      }),
    ).toEqual([
      treeUnreadable("/counts/table/count"),
      treeUnreadable("/counts/view"),
      treeUnreadable("/counts/index/unavailable"),
      treeUnreadable("/counts/sequence/sampledFrom"),
      treeUnreadable(`/counts/trigger/${extra}`, extra),
      treeUnreadable("/counts/type/count", "count"),
      treeUnreadable("/counts/domain/count"),
    ]);

    // An object, and the pieces of its range it may read.
    expect(
      treeRefusals(requests.list, {
        objects: [
          {
            path: [planted],
            name: planted,
            kind: 1,
            status: 2,
            rowCount: 1.5,
            sizeBytes: -1,
            readRanges: [{ key: 1 }, { start: planted }, {}, null, { prefix: planted, [extra]: planted }],
          },
          { name: planted, kind: planted, readRanges: planted },
        ],
      }),
    ).toEqual([
      treeUnreadable("/objects/0/kind"),
      treeUnreadable("/objects/0/status"),
      treeUnreadable("/objects/0/rowCount"),
      treeUnreadable("/objects/0/sizeBytes"),
      treeUnreadable("/objects/0/readRanges/0/key"),
      treeUnreadable("/objects/0/readRanges/1/end"),
      treeUnreadable("/objects/0/readRanges/2/start"),
      treeUnreadable("/objects/0/readRanges/2/end"),
      treeUnreadable("/objects/0/readRanges/3"),
      treeUnreadable(`/objects/0/readRanges/4/${extra}`, extra),
      treeUnreadable("/objects/1/readRanges"),
      treeUnreadable("/objects/1/path"),
    ]);

    // An object's detail: its columns, indexes, foreign keys and exclusion constraints.
    expect(
      treeRefusals(requests.describe, {
        detail: {
          path: [planted],
          columns: [
            { name: planted, nullable: "no", isPrimary: false, provenance: "inferred", projectable: 1, [extra]: 1 },
          ],
          indexes: [{ name: planted, columns: planted, unique: true }],
          foreignKeys: [{ columnName: planted, referencedTable: planted, referencedPath: [planted, 1] }],
          exclusionConstraints: [{ name: planted }],
          comment: planted,
        },
      }),
    ).toEqual([
      treeUnreadable("/detail/columns/0/nullable"),
      treeUnreadable("/detail/columns/0/provenance"),
      treeUnreadable("/detail/columns/0/projectable"),
      treeUnreadable(`/detail/columns/0/${extra}`, extra),
      treeUnreadable("/detail/columns/0/type"),
      treeUnreadable("/detail/indexes/0/columns"),
      treeUnreadable("/detail/foreignKeys/0/referencedPath/1"),
      treeUnreadable("/detail/foreignKeys/0/referencedColumn"),
      treeUnreadable("/detail/exclusionConstraints/0/definition"),
      treeUnreadable("/detail/comment", "comment"),
    ]);
    for (const indexes of [{ unavailable: 1 }, planted, null]) {
      expect(treeRefusals(requests.describe, { detail: detailOf({ indexes }) })).toEqual([
        treeUnreadable(
          indexes === null || typeof indexes === "string" ? "/detail/indexes" : "/detail/indexes/unavailable",
        ),
      ]);
    }

    // A batch of details, and the bound that stopped it short.
    expect(treeRefusals(requests.describeMany, { details: planted, truncated: { limit: -1, reason: 1 } })).toEqual([
      treeUnreadable("/details"),
      treeUnreadable("/truncated/limit"),
      treeUnreadable("/truncated/reason"),
    ]);
    expect(treeRefusals(requests.describeMany, { details: [detailOf({ path: undefined })], truncated: 1 })).toEqual([
      treeUnreadable("/details/0/path"),
      treeUnreadable("/truncated"),
    ]);

    // No refusal carries a value of the answer, and the sentence names the pointer and the key alone.
    const refusals = [
      ...treeRefusals(requests.list, { objects: [{ path: [planted], name: planted, kind: planted, status: 1 }] }),
      ...treeRefusals(requests.list, { objects: [], [extra]: planted }),
    ];
    expect(JSON.stringify(refusals)).not.toContain(planted);
    expect(refusals.map(callRefusalSentence)).toEqual([
      'The tree answer value at "/objects/0/status" is missing, an accessor, or not what the provider contract allows there for the request, so Studio did not read it.',
      `The tree answer has the key ${JSON.stringify(extra)} at ${JSON.stringify(`/${extra}`)}, which the provider contract does not define there, so Studio did not read it.`,
    ]);
  });

  // A referenced path names one table: an empty one wrote `REFERENCES ` with no table, and no engine's object is deeper
  // than two container levels and its name.
  test("a foreign key's referenced path of no segment, an empty segment or more than three segments is refused", () => {
    const requests = requestsOf();
    const keyWith = (referencedPath: unknown) => ({
      detail: detailOf({
        foreignKeys: [{ columnName: marker(), referencedTable: marker(), referencedPath, referencedColumn: marker() }],
      }),
    });

    for (const admitted of [[marker()], [marker(), marker()], [marker(), marker(), marker()]]) {
      expect(treeRefusals(requests.describe, keyWith(admitted))).toEqual([]);
    }
    expect(treeRefusals(requests.describe, keyWith([]))).toEqual([
      treeUnreadable("/detail/foreignKeys/0/referencedPath"),
    ]);
    expect(treeRefusals(requests.describe, keyWith([marker(), ""]))).toEqual([
      treeUnreadable("/detail/foreignKeys/0/referencedPath/1"),
    ]);
    expect(treeRefusals(requests.describe, keyWith([marker(), marker(), marker(), marker()]))).toEqual([
      treeUnreadable("/detail/foreignKeys/0/referencedPath"),
    ]);
  });

  test("needsConfiguration under a parent or beside a container, and more details than the request's limit, are refused as tree-answer-unreadable", () => {
    const requests = requestsOf();
    const container = { path: [marker()], name: marker(), level: 0 };
    const reason = marker();

    // Only a top-level listing that answers no container may say its inventory needs configuration.
    expect(treeRefusals(requests.containers, { containers: [], needsConfiguration: reason })).toEqual([]);
    expect(
      treeRefusals({ action: "containers", parent: [marker()] }, { containers: [], needsConfiguration: reason }),
    ).toEqual([treeUnreadable("/needsConfiguration")]);
    expect(treeRefusals(requests.containers, { containers: [container], needsConfiguration: reason })).toEqual([
      treeUnreadable("/needsConfiguration"),
    ]);
    expect(
      treeRefusals(
        { action: "containers", parent: [marker()] },
        { containers: [container], needsConfiguration: reason },
      ),
    ).toEqual([treeUnreadable("/needsConfiguration")]);
    // A sentence that is not text is refused once, for its type.
    expect(treeRefusals(requests.containers, { containers: [container], needsConfiguration: 1 })).toEqual([
      treeUnreadable("/needsConfiguration"),
    ]);

    // At most the request's limit of details; none is counted where the request sends no limit.
    const batch = { details: [detailOf(), detailOf(), detailOf()] };
    expect(treeRefusals({ action: "describeMany", container: [marker()], kind: "table", limit: 2 }, batch)).toEqual([
      treeUnreadable("/details"),
    ]);
    expect(treeRefusals({ action: "describeMany", container: [marker()], kind: "table", limit: 3 }, batch)).toEqual([]);
    expect(treeRefusals({ action: "describeMany", container: [marker()], kind: "table" }, batch)).toEqual([]);
  });

  test("a getter in a tree answer is refused and never called, and an optional member present with no value reads as absent", () => {
    const requests = requestsOf();
    const reads = { count: 0 };
    const name = marker();

    expect(treeRefusals(requests.containers, withAccessor({}, "containers", reads, []))).toEqual([
      treeUnreadable("/containers"),
    ]);
    expect(
      treeRefusals(requests.containers, withAccessor({ containers: [] }, "needsConfiguration", reads, marker())),
    ).toEqual([treeUnreadable("/needsConfiguration")]);
    expect(treeRefusals(requests.count, { counts: withAccessor({}, "table", reads, { count: 1 }) })).toEqual([
      treeUnreadable("/counts/table"),
    ]);
    expect(
      treeRefusals(requests.list, { objects: withAccessor([], "0", reads, { path: [], name, kind: "table" }) }),
    ).toEqual([treeUnreadable("/objects/0")]);
    expect(
      treeRefusals(requests.describe, {
        detail: detailOf({
          columns: [withAccessor({ name, type: name, nullable: true, isPrimary: false }, "defaultValue", reads)],
        }),
      }),
    ).toEqual([treeUnreadable("/detail/columns/0/defaultValue")]);
    expect(reads.count).toBe(0);

    // A hole in a list is no element.
    const holed: unknown[] = [{ path: [name], name, kind: "table" }];
    holed.length = 2;
    expect(treeRefusals(requests.list, { objects: holed })).toEqual([treeUnreadable("/objects/1")]);

    // An optional member present with no value reads as absent: in a column, an object, a container, a detail, a
    // batch, and a containers answer, where it says nothing about the inventory beside a container.
    expect(
      treeRefusals(requests.describe, {
        detail: detailOf({
          columns: [
            {
              name,
              type: name,
              baseType: undefined,
              declaredType: undefined,
              nullable: true,
              isPrimary: false,
              defaultValue: undefined,
              defaultExpression: undefined,
              provenance: undefined,
              projectable: undefined,
            },
          ],
          exclusionConstraints: undefined,
        }),
      }),
    ).toEqual([]);
    expect(
      treeRefusals(requests.list, {
        objects: [
          {
            path: [name],
            name,
            kind: "table",
            status: undefined,
            rowCount: undefined,
            sizeBytes: undefined,
            readRanges: undefined,
          },
        ],
      }),
    ).toEqual([]);
    expect(
      treeRefusals(requests.containers, {
        containers: [{ path: [name], name, level: 0, isSessionDefault: undefined, kinds: undefined }],
        needsConfiguration: undefined,
      }),
    ).toEqual([]);
    expect(treeRefusals(requests.describeMany, { details: [], truncated: undefined })).toEqual([]);
    expect(treeRefusals(requests.count, { counts: { table: { count: 1, sampledFrom: undefined } } })).toEqual([]);
    // A required member present with no value is still missing.
    expect(treeRefusals(requests.list, { objects: [{ path: [name], name: undefined, kind: "table" }] })).toEqual([
      treeUnreadable("/objects/0/name"),
    ]);
  });

  test("a well-formed answer of each action passes, an inherited key name included, without throwing", () => {
    const requests = requestsOf();
    const answers = answersOf();

    for (const action of Object.keys(requests) as TreeRequest["action"][]) {
      expect(treeRefusals(requests[action], answers[action])).toEqual([]);
    }
    expect(treeRefusals(requests.containers, { containers: [] })).toEqual([]);
    expect(treeRefusals(requests.list, { objects: [] })).toEqual([]);
    expect(treeRefusals(requests.describeMany, { details: [] })).toEqual([]);

    // A kind is any text, an inherited name included, and a record with no prototype is a plain record.
    // Object.assign sets each key as an own data property, as a plain assignment would over an inherited method.
    const counts: object = Object.assign(JSON.parse('{"__proto__": {"count": 1}}'), {
      constructor: { count: 2 },
      toString: { unavailable: marker() },
    });
    expect(Object.getOwnPropertyNames(counts)).toEqual(["__proto__", "constructor", "toString"]);
    expect(treeRefusals(requests.count, { counts })).toEqual([]);
    expect(treeRefusals(requests.count, Object.assign(Object.create(null), { counts: {} }))).toEqual([]);

    // An action no form exists for is not this check's: the request check refuses it first.
    expect(treeRefusals({ action: "search" } as unknown as TreeRequest, { containers: [] })).toEqual([]);
  });

  test("a tree answer the check reads is answered as itself, by reference, and a refused one as its refusals alone", () => {
    const requests = requestsOf();
    const answers = answersOf();
    for (const action of Object.keys(requests) as TreeRequest["action"][]) {
      const check: AnswerCheck<unknown> = checkTreeAnswer(requests[action], answers[action]);
      expect(check).toEqual({ kind: "read", answer: answers[action] });
      expect(check.kind === "read" && check.answer).toBe(answers[action]);
    }

    const refused = checkTreeAnswer(requests.list, { objects: null });
    expect(refused).toEqual({ kind: "refused", refusals: [treeUnreadable("/objects")] });
    expect(Object.keys(refused)).toEqual(["kind", "refusals"]);
  });

  test("a member of another arm of a union present with no value reads as absent, so the arm its defined keys name is read", () => {
    const requests = requestsOf();
    const name = marker();

    // KindCount: a count beside an unavailable with no value is a count; an unavailable beside a count with no value
    // and a sampledFrom with no value is the engine's sentence.
    expect(
      treeRefusals(requests.count, {
        counts: {
          table: { count: 1, unavailable: undefined },
          view: { count: 2, sampledFrom: name, unavailable: undefined },
          index: { unavailable: name, count: undefined, sampledFrom: undefined },
        },
      }),
    ).toEqual([]);

    // ObjectReadRange: a prefix beside a key with no value is a prefix; a range beside a key and a prefix with no value
    // is a range; a key beside the range's members with no value is a key.
    const readRanges = [
      { key: undefined, prefix: name },
      { key: undefined, prefix: undefined, start: name, end: name },
      { key: name, prefix: undefined, start: undefined, end: undefined },
    ];
    expect(treeRefusals(requests.list, { objects: [{ path: [name], name, kind: "table", readRanges }] })).toEqual([]);

    // A defined member of another arm is still a key the chosen arm cannot have, and an arm's own required member
    // present with no value is still missing.
    expect(treeRefusals(requests.count, { counts: { table: { count: 1, unavailable: name } } })).toEqual([
      treeUnreadable("/counts/table/count", "count"),
    ]);
    expect(treeRefusals(requests.count, { counts: { table: { count: undefined, unavailable: undefined } } })).toEqual([
      treeUnreadable("/counts/table/count"),
    ]);
  });

  test("a tree answer whose reading throws is refused at the pointer being read, and the check never throws", () => {
    const requests = requestsOf();
    const name = marker();
    // A revoked Proxy throws on every reading: as the answer, a record in it and a list in it.
    for (const action of Object.keys(requests) as TreeRequest["action"][]) {
      expect(treeRefusals(requests[action], revoked())).toEqual([treeUnreadable("")]);
    }
    expect(treeRefusals(requests.list, { objects: [revoked()] })).toEqual([treeUnreadable("/objects/0")]);
    expect(treeRefusals(requests.list, { objects: revoked() })).toEqual([treeUnreadable("/objects")]);
    expect(treeRefusals(requests.count, { counts: revoked() })).toEqual([treeUnreadable("/counts")]);
    expect(treeRefusals(requests.count, { counts: { table: revoked() } })).toEqual([treeUnreadable("/counts/table")]);
    expect(treeRefusals(requests.describe, { detail: detailOf({ indexes: revoked() }) })).toEqual([
      treeUnreadable("/detail/indexes"),
    ]);
    expect(
      treeRefusals(requests.list, { objects: [{ path: [name], name, kind: "table", readRanges: [revoked()] }] }),
    ).toEqual([treeUnreadable("/objects/0/readRanges/0")]);

    // A trap that throws while one member is read is refused at that member, and the record's other members are read.
    const object = new Proxy(
      { path: [name], name, kind: "table" },
      {
        getOwnPropertyDescriptor: (target, key) =>
          key === "name" ? thrower() : Reflect.getOwnPropertyDescriptor(target, key),
      },
    );
    expect(treeRefusals(requests.list, { objects: [object] })).toEqual([treeUnreadable("/objects/0/name")]);
    const list = onLengthRead([name], thrower);
    expect(treeRefusals(requests.list, { objects: [{ path: list, name, kind: "table" }] })).toEqual([
      treeUnreadable("/objects/0/path"),
    ]);

    // A list whose every reading of its length throws is refused at the list once, its form's refusal.
    const containers = onLengthRead([], thrower);
    expect(treeRefusals(requests.containers, { containers, needsConfiguration: name })).toEqual([
      treeUnreadable("/containers"),
    ]);
    expect(treeRefusals(requests.describeMany, { details: containers })).toEqual([treeUnreadable("/details")]);
  });

  test("an answer list with an own key that is neither an index nor its length is refused at that key, by name", () => {
    const requests = requestsOf();
    const name = marker();
    const extra = `k${marker()}`;
    const tagged = <T extends unknown[]>(list: T, value: unknown = marker()): T =>
      Object.assign(list, { [extra]: value });

    expect(treeRefusals(requests.list, { objects: tagged([]) })).toEqual([treeUnreadable(`/objects/${extra}`, extra)]);
    expect(treeRefusals(requests.containers, { containers: [{ path: tagged([name]), name, level: 0 }] })).toEqual([
      treeUnreadable(`/containers/0/path/${extra}`, extra),
    ]);
    expect(treeRefusals(requests.describeMany, { details: tagged([detailOf()], undefined) })).toEqual([
      treeUnreadable(`/details/${extra}`, extra),
    ]);
    // A key that reads as a number but is no array index of the list is no index of it, and leaves its length alone.
    const numeric = Object.assign([], { "01": 1, "-1": 1, "4294967295": 1 });
    expect(numeric.length).toBe(0);
    expect(treeRefusals(requests.list, { objects: numeric })).toEqual([
      treeUnreadable("/objects/01", "01"),
      treeUnreadable("/objects/-1", "-1"),
      treeUnreadable("/objects/4294967295", "4294967295"),
    ]);
    // An accessor under such a key is refused by name and never called.
    const reads = { count: 0 };
    expect(treeRefusals(requests.list, { objects: withAccessor([], extra, reads) })).toEqual([
      treeUnreadable(`/objects/${extra}`, extra),
    ]);
    expect(reads.count).toBe(0);
  });

  test("each member of a tree answer is read once, so a trap that answers anew on a later reading never makes the check throw", () => {
    const requests = requestsOf();
    const name = marker();

    /**
     * `answer` behind a trap that answers each of its own members as it is on its first reading and as a revoked Proxy
     * on every later one, counting the readings of each member in `readings`.
     */
    const stateful = (answer: Record<string, unknown>, readings: Record<string, number>): object =>
      new Proxy(answer, {
        getOwnPropertyDescriptor: (target, key) => {
          const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
          if (typeof key !== "string" || descriptor === undefined) return descriptor;
          readings[key] = (readings[key] ?? 0) + 1;
          return readings[key] === 1 ? descriptor : { ...descriptor, value: revoked() };
        },
      });

    const many: Record<string, number> = {};
    expect(treeRefusals(requests.describeMany, stateful({ details: [] }, many))).toEqual([]);
    expect(many).toEqual({ details: 1 });
    const containers: Record<string, number> = {};
    expect(
      treeRefusals(requests.containers, stateful({ containers: [], needsConfiguration: name }, containers)),
    ).toEqual([]);
    expect(containers).toEqual({ containers: 1, needsConfiguration: 1 });
    const beside: Record<string, number> = {};
    expect(
      treeRefusals(
        requests.containers,
        stateful({ containers: [{ path: [name], name, level: 0 }], needsConfiguration: name }, beside),
      ),
    ).toEqual([treeUnreadable("/needsConfiguration")]);
    expect(beside).toEqual({ containers: 1, needsConfiguration: 1 });

    // A list's length is read once: a length whose second reading throws is never read twice.
    let lengths = 0;
    const details = onLengthRead([detailOf()], (descriptor) => (++lengths > 1 ? thrower() : descriptor));
    expect(treeRefusals(requests.describeMany, { details })).toEqual([]);
    expect(lengths).toBe(1);
  });

  test("a tree answer list longer than its bound is refused at the list before any item is read, and its first hole is refused once and ends it", () => {
    const requests = requestsOf();
    const name = marker();
    const reads = { count: 0 };

    // A describeMany request's limit bounds its details; every other list takes its member's bound.
    expect(treeRefusals(requests.describeMany, { details: longList(3, reads) })).toEqual([treeUnreadable("/details")]);
    expect(
      treeRefusals(requests.containers, {
        containers: [{ path: longList(ANSWER_LIST_MAX.path + 1, reads), name, level: 0 }],
      }),
    ).toEqual([treeUnreadable("/containers/0/path")]);
    expect(
      treeRefusals(requests.containers, {
        containers: [{ path: [name], name, level: 0, kinds: longList(ANSWER_LIST_MAX.kinds + 1, reads) }],
      }),
    ).toEqual([treeUnreadable("/containers/0/kinds")]);
    expect(
      treeRefusals(requests.list, {
        objects: [{ path: [name], name, kind: "table", readRanges: longList(ANSWER_LIST_MAX.readRanges + 1, reads) }],
      }),
    ).toEqual([treeUnreadable("/objects/0/readRanges")]);
    expect(
      treeRefusals(requests.describe, {
        detail: detailOf({
          columns: longList(ANSWER_LIST_MAX.columns + 1, reads),
          indexes: longList(ANSWER_LIST_MAX.indexes + 1, reads),
          foreignKeys: longList(ANSWER_LIST_MAX.foreignKeys + 1, reads),
          exclusionConstraints: longList(ANSWER_LIST_MAX.exclusionConstraints + 1, reads),
        }),
      }),
    ).toEqual([
      treeUnreadable("/detail/columns"),
      treeUnreadable("/detail/indexes"),
      treeUnreadable("/detail/foreignKeys"),
      treeUnreadable("/detail/exclusionConstraints"),
    ]);
    expect(
      treeRefusals(requests.describe, {
        detail: detailOf({ indexes: [{ name, columns: longList(ANSWER_LIST_MAX.columns + 1, reads), unique: true }] }),
      }),
    ).toEqual([treeUnreadable("/detail/indexes/0/columns")]);
    expect(reads.count).toBe(0);
    // A list as long as its bound is read.
    const path = Array.from({ length: ANSWER_LIST_MAX.path }, () => name);
    expect(treeRefusals(requests.containers, { containers: [{ path, name, level: 0 }] })).toEqual([]);

    // The first hole is refused at its index, and nothing after it is read.
    const object = { path: [name], name, kind: "table" };
    const holed: unknown[] = [object];
    holed[2] = null;
    holed.length = 1000;
    expect(treeRefusals(requests.list, { objects: holed })).toEqual([treeUnreadable("/objects/1")]);
    const pathHoled: unknown[] = [name];
    pathHoled[2] = 1;
    expect(treeRefusals(requests.list, { objects: [{ ...object, path: pathHoled }] })).toEqual([
      treeUnreadable("/objects/0/path/1"),
    ]);
  });

  test("a tree answer list whose length is no count is refused at the list before any item is read", () => {
    const requests = requestsOf();
    const name = marker();
    const reads = { count: 0 };
    for (const length of nonCountLengths()) {
      expect(treeRefusals(requests.list, { objects: listOfLength(length(), reads) })).toEqual([
        treeUnreadable("/objects"),
      ]);
      // A describeMany request's limit bounds its details, and a length that is no count is refused before it.
      expect(treeRefusals(requests.describeMany, { details: listOfLength(length(), reads) })).toEqual([
        treeUnreadable("/details"),
      ]);
      expect(
        treeRefusals(requests.containers, { containers: [{ path: listOfLength(length(), reads), name, level: 0 }] }),
      ).toEqual([treeUnreadable("/containers/0/path")]);
    }
    expect(reads.count).toBe(0);
  });
});

function sourceUnreadable(pointer: string, name?: string): CallRefusal {
  return name === undefined
    ? { rule: "source-answer-unreadable", pointer }
    : { rule: "source-answer-unreadable", pointer, name };
}

/** The refusals `checkSourceAnswer` answers for `answer` to `request`, none where it reads the answer. */
function sourceRefusals(request: SourceRequest, answer: unknown): readonly CallRefusal[] {
  const check = checkSourceAnswer(request, answer);
  return check.kind === "read" ? [] : check.refusals;
}

/** A readable part, every optional member present, with `over` replacing its members. */
function readablePartOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: marker(),
    label: marker(),
    text: marker(),
    language: "sql",
    form: "complete",
    origin: "stored",
    truncated: { limit: 10, reason: marker() },
    edit: { offered: false, reason: marker() },
    ...over,
  };
}

/** A source answer to `request` holding `parts`, with `over` replacing its members. */
function sourceAnswerOf(
  request: SourceRequest,
  parts: readonly unknown[],
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return { path: [...request.path], kind: request.kind, parts: [...parts], ...over };
}

describe("checkSourceAnswer", () => {
  const request: SourceRequest = { path: [marker(), "", marker()], kind: "routine" };

  test("a source answer outside the SDK's closed form is refused as source-answer-unreadable at its pointer, a key it cannot have named and no value carried", () => {
    const planted = marker();
    const extra = `k${marker()}`;

    // An answer that is no plain record is refused once, at the top level.
    for (const answer of [undefined, null, planted, 1, [], new (class Answer {})()]) {
      expect(sourceRefusals(request, answer)).toEqual([sourceUnreadable("")]);
    }
    // Every member missing, and a key the document cannot have named, an inherited name included.
    expect(sourceRefusals(request, {})).toEqual([
      sourceUnreadable("/path"),
      sourceUnreadable("/kind"),
      sourceUnreadable("/parts"),
    ]);
    const inherited = Object.assign(sourceAnswerOf(request, [readablePartOf()]), { constructor: planted });
    expect(sourceRefusals(request, { ...sourceAnswerOf(request, [readablePartOf()]), [extra]: planted })).toEqual([
      sourceUnreadable(`/${extra}`, extra),
    ]);
    expect(sourceRefusals(request, inherited)).toEqual([sourceUnreadable("/constructor", "constructor")]);

    // A readable part: each member of the wrong type or outside its vocabulary, and a key it cannot have, named.
    expect(
      sourceRefusals(
        request,
        sourceAnswerOf(request, [
          readablePartOf({
            id: 1,
            label: null,
            text: [],
            language: 2,
            form: "whole",
            origin: "guessed",
            truncated: { limit: -1, reason: planted, [extra]: planted },
            edit: { offered: "yes" },
            [extra]: planted,
          }),
        ]),
      ),
    ).toEqual([
      sourceUnreadable("/parts/0/id"),
      sourceUnreadable("/parts/0/label"),
      sourceUnreadable("/parts/0/text"),
      sourceUnreadable("/parts/0/language"),
      sourceUnreadable("/parts/0/form"),
      sourceUnreadable("/parts/0/origin"),
      sourceUnreadable("/parts/0/truncated/limit"),
      sourceUnreadable(`/parts/0/truncated/${extra}`, extra),
      sourceUnreadable("/parts/0/edit/offered"),
      sourceUnreadable(`/parts/0/${extra}`, extra),
    ]);
    for (const limit of [1.5, Number.NaN, 2 ** 53, "1", null]) {
      expect(
        sourceRefusals(request, sourceAnswerOf(request, [readablePartOf({ truncated: { limit, reason: planted } })])),
      ).toEqual([sourceUnreadable("/parts/0/truncated/limit")]);
    }
    // An edit refused with no reason, and one offered with a reason, are neither form of an edit.
    expect(sourceRefusals(request, sourceAnswerOf(request, [readablePartOf({ edit: { offered: false } })]))).toEqual([
      sourceUnreadable("/parts/0/edit/offered"),
    ]);
    expect(
      sourceRefusals(request, sourceAnswerOf(request, [readablePartOf({ edit: { offered: true, reason: planted } })])),
    ).toEqual([sourceUnreadable("/parts/0/edit/offered")]);
    // A readable part missing its members.
    expect(sourceRefusals(request, sourceAnswerOf(request, [{ id: planted, label: planted }]))).toEqual([
      sourceUnreadable("/parts/0/text"),
      sourceUnreadable("/parts/0/language"),
      sourceUnreadable("/parts/0/form"),
      sourceUnreadable("/parts/0/origin"),
    ]);

    // A hybrid: a text beside the engine's sentence is read as the refused form, and its text is named.
    expect(
      sourceRefusals(
        request,
        sourceAnswerOf(request, [
          { ...readablePartOf({ truncated: undefined, edit: undefined }), unavailable: planted },
        ]),
      ),
    ).toEqual([
      sourceUnreadable("/parts/0/text", "text"),
      sourceUnreadable("/parts/0/language", "language"),
      sourceUnreadable("/parts/0/form", "form"),
      sourceUnreadable("/parts/0/origin", "origin"),
    ]);
    // A statement is true only, and only beside the engine's sentence.
    expect(
      sourceRefusals(
        request,
        sourceAnswerOf(request, [{ id: planted, label: planted, unavailable: planted, statement: "true" }]),
      ),
    ).toEqual([sourceUnreadable("/parts/0/statement")]);
    expect(
      sourceRefusals(request, sourceAnswerOf(request, [readablePartOf({ statement: true, truncated: undefined })])),
    ).toEqual([sourceUnreadable("/parts/0/statement", "statement")]);
    // A part that is no plain record, and a part list that is no list.
    expect(sourceRefusals(request, sourceAnswerOf(request, [null, planted]))).toEqual([
      sourceUnreadable("/parts/0"),
      sourceUnreadable("/parts/1"),
    ]);
    expect(sourceRefusals(request, sourceAnswerOf(request, [], { parts: { 0: readablePartOf() } }))).toEqual([
      sourceUnreadable("/parts"),
    ]);

    // No refusal carries a value of the answer.
    const refusals = [
      ...sourceRefusals(request, { path: [planted], kind: planted, parts: [{ id: planted, label: planted }] }),
      ...sourceRefusals(request, sourceAnswerOf(request, [readablePartOf({ form: planted, [extra]: planted })])),
    ];
    const text = JSON.stringify(refusals) + new CallRefusalError(refusals).message;
    expect(text).not.toContain(planted);
    expect(callRefusalSentence(sourceUnreadable("/parts/0/text"))).toBe(
      'The source answer value at "/parts/0/text" is missing, an accessor, empty, longer than the SDK\'s bound, or not what the provider contract allows there for the request, so Studio did not read it.',
    );
    expect(callRefusalSentence(sourceUnreadable("/parts/0/text", "text"))).toBe(
      'The source answer has the key "text" at "/parts/0/text", which the provider contract does not define there, so Studio did not read it.',
    );
  });

  test("a source answer naming another path or kind than its request, no part, more parts than the SDK's bound, an empty text or a sentence past the character bound is refused, and a text past the bound is not", () => {
    const part = (): Record<string, unknown> => readablePartOf();
    const [first, , third] = request.path;

    // Another object than the request names: a segment, a shorter or longer path, or another kind.
    expect(sourceRefusals(request, sourceAnswerOf(request, [part()], { path: [first, "", marker()] }))).toEqual([
      sourceUnreadable("/path/2"),
    ]);
    expect(sourceRefusals(request, sourceAnswerOf(request, [part()], { path: [first, ""] }))).toEqual([
      sourceUnreadable("/path"),
    ]);
    expect(sourceRefusals(request, sourceAnswerOf(request, [part()], { path: [first, "", third, ""] }))).toEqual([
      sourceUnreadable("/path"),
    ]);
    expect(sourceRefusals(request, sourceAnswerOf(request, [part()], { path: [first, 1, third] }))).toEqual([
      sourceUnreadable("/path/1"),
    ]);
    expect(sourceRefusals(request, sourceAnswerOf(request, [part()], { kind: "view" }))).toEqual([
      sourceUnreadable("/kind"),
    ]);

    // No part, and one more part than the SDK's bound, refused at the list before any part is read.
    const reads = { count: 0 };
    expect(sourceRefusals(request, sourceAnswerOf(request, []))).toEqual([sourceUnreadable("/parts")]);
    expect(
      sourceRefusals(request, sourceAnswerOf(request, [], { parts: longList(SOURCE_PART_LIMIT + 1, reads) })),
    ).toEqual([sourceUnreadable("/parts")]);
    expect(reads.count).toBe(0);
    const most = Array.from({ length: SOURCE_PART_LIMIT }, () => part());
    expect(sourceRefusals(request, sourceAnswerOf(request, most))).toEqual([]);

    // An empty or whitespace text, an empty id, label or language, and an empty sentence of the engine's.
    for (const empty of ["", " \n\t "]) {
      expect(
        sourceRefusals(
          request,
          sourceAnswerOf(request, [
            readablePartOf({ id: empty, label: empty, text: empty, language: empty }),
            { id: marker(), label: marker(), unavailable: empty },
            readablePartOf({ truncated: { limit: 1, reason: empty }, edit: { offered: false, reason: empty } }),
          ]),
        ),
      ).toEqual([
        sourceUnreadable("/parts/0/id"),
        sourceUnreadable("/parts/0/label"),
        sourceUnreadable("/parts/0/text"),
        sourceUnreadable("/parts/0/language"),
        sourceUnreadable("/parts/1/unavailable"),
        sourceUnreadable("/parts/2/truncated/reason"),
        sourceUnreadable("/parts/2/edit/reason"),
      ]);
    }

    // A sentence past the character bound is refused, since no mark can state its cut; a text past it is not.
    const over = "x".repeat(SOURCE_CHARACTER_LIMIT + 1);
    const longest = "x".repeat(SOURCE_CHARACTER_LIMIT);
    expect(
      sourceRefusals(
        request,
        sourceAnswerOf(request, [
          readablePartOf({ id: over, label: over, language: over, text: over }),
          { id: marker(), label: marker(), unavailable: over, statement: true },
          readablePartOf({ truncated: { limit: 1, reason: over }, edit: { offered: false, reason: over } }),
        ]),
      ),
    ).toEqual([
      sourceUnreadable("/parts/0/id"),
      sourceUnreadable("/parts/0/label"),
      sourceUnreadable("/parts/0/language"),
      sourceUnreadable("/parts/1/unavailable"),
      sourceUnreadable("/parts/2/truncated/reason"),
      sourceUnreadable("/parts/2/edit/reason"),
    ]);
    expect(
      sourceRefusals(
        request,
        sourceAnswerOf(request, [readablePartOf({ id: longest, label: longest, text: over, truncated: undefined })]),
      ),
    ).toEqual([]);

    // A part id an earlier part holds is refused at the later id, whatever the parts' forms.
    const id = marker();
    expect(
      sourceRefusals(
        request,
        sourceAnswerOf(request, [
          readablePartOf({ id }),
          { id: marker(), label: marker(), unavailable: marker() },
          { id, label: marker(), unavailable: marker(), statement: true },
          readablePartOf({ id }),
        ]),
      ),
    ).toEqual([sourceUnreadable("/parts/2/id"), sourceUnreadable("/parts/3/id")]);
  });

  test("a getter in a source answer is refused and never called, an optional member present with no value reads as absent, and a well-formed answer of each part form passes", () => {
    const reads = { count: 0 };
    const parts = [
      readablePartOf(),
      readablePartOf({ form: "partial", origin: "regenerated", truncated: undefined, edit: { offered: true } }),
      readablePartOf({ origin: "rendered", truncated: undefined, edit: undefined }),
      { id: marker(), label: marker(), unavailable: marker() },
      { id: marker(), label: marker(), unavailable: marker(), statement: true },
    ];
    const answer = sourceAnswerOf(request, parts);
    const check: AnswerCheck<unknown> = checkSourceAnswer(request, answer);
    expect(check).toEqual({ kind: "read", answer });
    expect(check.kind === "read" && check.answer).toBe(answer);
    const refused = checkSourceAnswer(request, sourceAnswerOf(request, []));
    expect(refused).toEqual({ kind: "refused", refusals: [sourceUnreadable("/parts")] });

    // A getter is refused at its pointer, never called: on the document, in its path, on a part, in a part's member.
    expect(sourceRefusals(request, withAccessor(sourceAnswerOf(request, [readablePartOf()]), "kind", reads))).toEqual([
      sourceUnreadable("/kind"),
    ]);
    expect(
      sourceRefusals(
        request,
        sourceAnswerOf(request, [readablePartOf()], { path: withAccessor([...request.path], "1", reads, "") }),
      ),
    ).toEqual([sourceUnreadable("/path/1")]);
    expect(
      sourceRefusals(request, sourceAnswerOf(request, [], { parts: withAccessor([readablePartOf()], "0", reads, {}) })),
    ).toEqual([sourceUnreadable("/parts/0")]);
    expect(sourceRefusals(request, sourceAnswerOf(request, [withAccessor(readablePartOf(), "text", reads)]))).toEqual([
      sourceUnreadable("/parts/0/text"),
    ]);
    // A getter for the sentence chooses the refused form, which then holds no text.
    expect(
      sourceRefusals(
        request,
        sourceAnswerOf(request, [withAccessor({ id: marker(), label: marker() }, "unavailable", reads)]),
      ),
    ).toEqual([sourceUnreadable("/parts/0/unavailable")]);
    expect(reads.count).toBe(0);

    // A hole in the part list is refused once and ends the list.
    const holed: unknown[] = [readablePartOf()];
    holed[2] = readablePartOf();
    expect(sourceRefusals(request, sourceAnswerOf(request, [], { parts: holed }))).toEqual([
      sourceUnreadable("/parts/1"),
    ]);

    // An optional member present with no value reads as absent, a member of another form's included.
    expect(
      sourceRefusals(
        request,
        sourceAnswerOf(request, [
          readablePartOf({ truncated: undefined, edit: undefined, unavailable: undefined, statement: undefined }),
          { id: marker(), label: marker(), unavailable: marker(), statement: undefined, text: undefined },
        ]),
      ),
    ).toEqual([]);
    // A required member present with no value is still missing.
    expect(sourceRefusals(request, sourceAnswerOf(request, [readablePartOf({ text: undefined })]))).toEqual([
      sourceUnreadable("/parts/0/text"),
    ]);

    // A reading that throws is refused at the pointer being read, and the check never throws.
    expect(sourceRefusals(request, revoked())).toEqual([sourceUnreadable("")]);
    expect(sourceRefusals(request, sourceAnswerOf(request, [revoked()]))).toEqual([sourceUnreadable("/parts/0")]);
    expect(sourceRefusals(request, sourceAnswerOf(request, [], { parts: onLengthRead([], thrower) }))).toEqual([
      sourceUnreadable("/parts"),
    ]);
    for (const length of nonCountLengths()) {
      expect(sourceRefusals(request, sourceAnswerOf(request, [], { parts: listOfLength(length(), reads) }))).toEqual([
        sourceUnreadable("/parts"),
      ]);
    }
    expect(reads.count).toBe(0);
  });
});

/** A refusal of `rule` at `pointer`, naming `name` where the answer has a key it cannot have. */
function refusalOf(rule: CallRefusalRule): (pointer: string, name?: string) => CallRefusal {
  return (pointer, name) => (name === undefined ? { rule, pointer } : { rule, pointer, name });
}

const panelUnreadable = refusalOf("panel-answer-unreadable");
const poolUnreadable = refusalOf("pool-stats-answer-unreadable");
const healthUnreadable = refusalOf("health-answer-unreadable");
const runUnreadable = refusalOf("maintenance-run-answer-unreadable");
const previewUnreadable = refusalOf("maintenance-preview-answer-unreadable");

/** A copy of `record` without its member `key`. */
function without(record: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

/** The refusals of `check`, none where it read the answer. */
function refusalsOf(check: AnswerCheck<unknown>): readonly CallRefusal[] {
  return check.kind === "read" ? [] : check.refusals;
}

/** One request of each panel, the two lists bounded at `limit`. */
function panelRequestsOf(limit = 2): Readonly<Record<MonitoringPanelRequest["panel"], MonitoringPanelRequest>> {
  return {
    overview: { panel: "overview" },
    performance: { panel: "performance" },
    slowQueries: { panel: "slowQueries", limit },
    activeSessions: { panel: "activeSessions", limit },
    tables: { panel: "tables" },
    indexes: { panel: "indexes", schema: marker() },
    storage: { panel: "storage" },
  };
}

const overviewOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: marker(),
  uptime: marker(),
  startTime: new Date(1_700_000_000_000),
  activeConnections: 2,
  maxConnections: 100,
  databaseSize: marker(),
  databaseSizeBytes: 8_388_608,
  tableCount: 3,
  tableCountSampledFrom: marker(),
  indexCount: 4,
  ...over,
});
const slowQueryOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  queryId: marker(),
  query: marker(),
  calls: 7,
  totalTime: 12.5,
  avgTime: 1.75,
  minTime: 0,
  maxTime: 4.2,
  rows: 70,
  sharedBlksHit: 9,
  sharedBlksRead: 1,
  ...over,
});
const sessionOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  pid: 4242,
  user: marker(),
  database: marker(),
  applicationName: marker(),
  clientAddr: marker(),
  state: marker(),
  activity: "idle-in-transaction",
  query: marker(),
  queryStart: new Date(1_700_000_000_000),
  duration: marker(),
  durationMs: 1500,
  waitEventType: marker(),
  waitEvent: marker(),
  blocked: false,
  terminable: true,
  ...over,
});
const tableOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaName: marker(),
  tableName: marker(),
  rowCount: 10,
  liveRowCount: 9,
  deadRowCount: 1,
  tableSize: marker(),
  tableSizeBytes: 8192,
  indexSize: marker(),
  indexSizeBytes: 16_384,
  totalSize: marker(),
  totalSizeBytes: 24_576,
  lastVacuum: new Date(1_700_000_000_000),
  lastAnalyze: new Date(1_700_000_000_000),
  bloatRatio: 0.25,
  ...over,
});
const indexOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaName: marker(),
  tableName: marker(),
  indexName: marker(),
  indexType: marker(),
  columns: [marker()],
  isUnique: true,
  isPrimary: false,
  indexSize: marker(),
  indexSizeBytes: 8192,
  scans: 3,
  usageRatio: 0.5,
  ...over,
});
const storageOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: marker(),
  location: marker(),
  size: marker(),
  sizeBytes: 8192,
  usagePercent: 12.5,
  walSize: marker(),
  walSizeBytes: 4096,
  ...over,
});

/** A well-formed answer of each panel, every optional member present. */
function panelAnswersOf(): Readonly<Record<MonitoringPanelRequest["panel"], Record<string, unknown>>> {
  return {
    overview: { overview: overviewOf() },
    performance: {
      performance: {
        cacheHitRatio: 99.5,
        cacheHitAdvice: marker(),
        transactionsPerSecond: 12.5,
        queriesPerSecond: 40,
        bufferPoolUsage: 80,
        deadlocks: 0,
        checkpointWriteTime: marker(),
      },
    },
    slowQueries: { slowQueries: [slowQueryOf(), slowQueryOf({ queryId: undefined })] },
    activeSessions: { activeSessions: [sessionOf(), sessionOf({ pid: marker() })] },
    tables: { tables: [tableOf()] },
    indexes: { indexes: [indexOf()] },
    storage: { storage: [storageOf()] },
  };
}

const poolOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  total: 4,
  idle: 2,
  active: 2,
  waiting: 0,
  max: 10,
  ...over,
});
const healthSessionOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  pid: 4242,
  user: marker(),
  database: marker(),
  state: marker(),
  query: marker(),
  duration: marker(),
  ...over,
});
const healthOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  activeConnections: 3,
  databaseSize: marker(),
  cacheHitRatio: marker(),
  slowQueries: [{ query: marker(), calls: 2, avgTime: marker() }],
  activeSessions: [healthSessionOf()],
  ...over,
});
const runOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  success: true,
  executionTime: 12.5,
  message: marker(),
  rows: [{ a: 1, b: marker() }],
  fields: ["a", "b"],
  ...over,
});
const previewOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  summary: marker(),
  facts: [{ label: marker(), value: marker() }],
  refusal: marker(),
  note: marker(),
  ...over,
});

/** Each value that is no count: negative, a fraction, NaN, text and past the safe integers. */
const NON_COUNTS: readonly unknown[] = [-1, 1.5, Number.NaN, "3", 2 ** 53];

/** Each value that is no measure: negative, infinite, NaN and text. */
const NON_MEASURES: readonly unknown[] = [-1, Number.POSITIVE_INFINITY, Number.NaN, "1.5"];

describe("checkPanelAnswer, checkPoolStatsAnswer, checkHealthAnswer, checkMaintenanceRunAnswer and checkMaintenancePreviewAnswer", () => {
  test("a monitoring panel answer outside its panel's form, or a list past the request's limit, is refused as panel-answer-unreadable at its pointer, a key it cannot have named and no value carried", () => {
    const requests = panelRequestsOf();
    const panel = (request: MonitoringPanelRequest, answer: unknown) => refusalsOf(checkPanelAnswer(request, answer));

    // The answer holds exactly one key, its request's panel.
    for (const answer of [null, [], new Map(), marker(), 3]) {
      expect(panel(requests.overview, answer)).toEqual([panelUnreadable("")]);
    }
    expect(panel(requests.overview, { overview: overviewOf(), performance: {} })).toEqual([
      panelUnreadable("/performance", "performance"),
    ]);
    expect(panel(requests.overview, { performance: {} })).toEqual([
      panelUnreadable("/performance", "performance"),
      panelUnreadable("/overview"),
    ]);

    // Each member of its type: a required one missing, a key the form cannot have, and each value kind.
    const noCeiling = without(overviewOf(), "maxConnections");
    expect(panel(requests.overview, { overview: noCeiling })).toEqual([panelUnreadable("/overview/maxConnections")]);
    const planted = marker();
    expect(panel(requests.overview, { overview: overviewOf({ [planted]: marker() }) })).toEqual([
      panelUnreadable(`/overview/${planted}`, planted),
    ]);
    for (const value of NON_COUNTS) {
      expect(panel(requests.overview, { overview: overviewOf({ tableCount: value }) })).toEqual([
        panelUnreadable("/overview/tableCount"),
      ]);
      expect(panel(requests.performance, { performance: { deadlocks: value } })).toEqual([
        panelUnreadable("/performance/deadlocks"),
      ]);
    }
    for (const value of NON_MEASURES) {
      expect(panel(requests.performance, { performance: { cacheHitRatio: value } })).toEqual([
        panelUnreadable("/performance/cacheHitRatio"),
      ]);
      expect(panel(requests.tables, { tables: [tableOf({ bloatRatio: value })] })).toEqual([
        panelUnreadable("/tables/0/bloatRatio"),
      ]);
    }
    for (const value of [new Date(Number.NaN), new Date(0).toISOString(), 0]) {
      expect(panel(requests.overview, { overview: overviewOf({ startTime: value }) })).toEqual([
        panelUnreadable("/overview/startTime"),
      ]);
    }
    expect(panel(requests.activeSessions, { activeSessions: [sessionOf({ pid: true })] })).toEqual([
      panelUnreadable("/activeSessions/0/pid"),
    ]);
    expect(panel(requests.activeSessions, { activeSessions: [sessionOf({ activity: marker() })] })).toEqual([
      panelUnreadable("/activeSessions/0/activity"),
    ]);
    expect(panel(requests.indexes, { indexes: [indexOf({ columns: marker() })] })).toEqual([
      panelUnreadable("/indexes/0/columns"),
    ]);
    expect(panel(requests.storage, { storage: [storageOf({ sizeBytes: "8192" })] })).toEqual([
      panelUnreadable("/storage/0/sizeBytes"),
    ]);

    // A record that is not plain, and a list's hole, accessor and own key that is no index.
    expect(panel(requests.tables, { tables: [new Map()] })).toEqual([panelUnreadable("/tables/0")]);
    const sparse: unknown[] = new Array(2);
    sparse[1] = storageOf();
    expect(panel(requests.storage, { storage: sparse })).toEqual([panelUnreadable("/storage/0")]);
    const reads = { count: 0 };
    expect(panel(requests.tables, { tables: withAccessor([tableOf()], "0", reads, tableOf()) })).toEqual([
      panelUnreadable("/tables/0"),
    ]);
    expect(reads.count).toBe(0);
    expect(panel(requests.tables, { tables: Object.assign([tableOf()], { [planted]: 1 }) })).toEqual([
      panelUnreadable(`/tables/${planted}`, planted),
    ]);

    // The slow queries and the sessions are at most the request's limit long, refused at the list past it.
    expect(panel(requests.slowQueries, { slowQueries: [slowQueryOf(), slowQueryOf()] })).toEqual([]);
    expect(panel(requests.slowQueries, { slowQueries: [slowQueryOf(), slowQueryOf(), slowQueryOf()] })).toEqual([
      panelUnreadable("/slowQueries"),
    ]);
    expect(panel(requests.activeSessions, { activeSessions: [sessionOf(), sessionOf(), sessionOf()] })).toEqual([
      panelUnreadable("/activeSessions"),
    ]);

    // A request whose panel is outside the vocabulary, which checkMonitoringPanelRequest refuses before any call, has
    // no form: whatever is answered to it is refused at the top level, and the check does not throw.
    const unknown = { panel: marker() } as unknown as MonitoringPanelRequest;
    for (const answer of [{}, { overview: overviewOf() }, null]) {
      expect(panel(unknown, answer)).toEqual([panelUnreadable("")]);
    }

    // No refusal, and no sentence of one, carries a value of the answer.
    const value = marker();
    const refusals = panel(requests.overview, { overview: overviewOf({ version: 3, uptime: value, [value]: value }) });
    expect(JSON.stringify(refusals.filter((refusal) => refusal.name === undefined))).not.toContain(value);
    expect(refusals.map(callRefusalSentence)).toEqual([
      'The monitoring panel answer value at "/overview/version" is missing, an accessor, or not what the provider contract allows there for the request, so Studio did not read it.',
      `The monitoring panel answer has the key ${JSON.stringify(value)} at ${JSON.stringify(`/overview/${value}`)}, which the provider contract does not define there, so Studio did not read it.`,
    ]);
  });

  test("a pool statistics or health answer outside the SDK's types is refused by its rule at its pointer, a count held to a safe integer", () => {
    const pool = (answer: unknown) => refusalsOf(checkPoolStatsAnswer(answer));
    const health = (answer: unknown) => refusalsOf(checkHealthAnswer(answer));

    expect(pool(poolOf())).toEqual([]);
    const noWaiting = without(poolOf(), "waiting");
    expect(pool(noWaiting)).toEqual([poolUnreadable("/waiting")]);
    for (const value of NON_COUNTS) {
      expect(pool(poolOf({ total: value, max: value }))).toEqual([poolUnreadable("/total"), poolUnreadable("/max")]);
    }
    const planted = marker();
    expect(pool(poolOf({ [planted]: 1 }))).toEqual([poolUnreadable(`/${planted}`, planted)]);
    expect(pool([])).toEqual([poolUnreadable("")]);

    expect(health(healthOf())).toEqual([]);
    // What a server says about itself rides beside the shared figures: its uptime and description as text, the
    // health read's round trip as a count of milliseconds.
    expect(health(healthOf({ uptime: marker(), description: marker(), roundTripMs: 3 }))).toEqual([]);
    expect(health(healthOf({ uptime: 1, description: 2 }))).toEqual([
      healthUnreadable("/uptime"),
      healthUnreadable("/description"),
    ]);
    for (const value of NON_COUNTS) {
      expect(health(healthOf({ roundTripMs: value }))).toEqual([healthUnreadable("/roundTripMs")]);
    }
    const plantedHealth = marker();
    expect(health(healthOf({ [plantedHealth]: 1 }))).toEqual([healthUnreadable(`/${plantedHealth}`, plantedHealth)]);
    const noSlowQueries = without(healthOf(), "slowQueries");
    expect(health(noSlowQueries)).toEqual([healthUnreadable("/slowQueries")]);
    for (const value of NON_COUNTS) {
      expect(health(healthOf({ activeConnections: value }))).toEqual([healthUnreadable("/activeConnections")]);
      expect(health(healthOf({ slowQueries: [{ query: marker(), calls: value, avgTime: marker() }] }))).toEqual([
        healthUnreadable("/slowQueries/0/calls"),
      ]);
    }
    const noUser = without(healthSessionOf(), "user");
    expect(health(healthOf({ activeSessions: [noUser], databaseSize: 8 }))).toEqual([
      healthUnreadable("/databaseSize"),
      healthUnreadable("/activeSessions/0/user"),
    ]);
    expect(health(healthOf({ activeSessions: [healthSessionOf({ pid: null, durationMs: 3 })] }))).toEqual([
      healthUnreadable("/activeSessions/0/pid"),
      healthUnreadable("/activeSessions/0/durationMs", "durationMs"),
    ]);
  });

  test("a maintenance run answer whose rows have no fields, a key outside them or a value outside the value codec, and a preview outside its form, are refused by their rules", () => {
    const run = (answer: unknown) => refusalsOf(checkMaintenanceRunAnswer(answer));
    const preview = (answer: unknown) => refusalsOf(checkMaintenancePreviewAnswer(answer));

    expect(run(runOf())).toEqual([]);
    expect(run(runOf({ rows: undefined, fields: undefined }))).toEqual([]);
    const bare = without(without(runOf(), "rows"), "fields");
    expect(run(bare)).toEqual([]);
    // Every value of the codec's domain passes: a bigint, bytes, a valid date, a nested record, a non-finite number.
    const cells = {
      a: BigInt("9223372036854775808"),
      b: Uint8Array.of(1, 2),
      c: new Date(0),
      d: { $: marker(), v: [1, null] },
    };
    expect(run(runOf({ rows: [cells, { a: Number.NaN }], fields: ["a", "b", "c", "d"] }))).toEqual([]);

    // Rows need their fields, and every row key is one of them.
    expect(run(runOf({ fields: undefined }))).toEqual([runUnreadable("/fields")]);
    const planted = marker();
    expect(run(runOf({ rows: [{ a: 1, [planted]: 2 }] }))).toEqual([runUnreadable(`/rows/0/${planted}`, planted)]);
    // A cell outside the value codec's domain.
    expect(run(runOf({ rows: [{ a: () => 1, b: new Map() }, { a: Symbol(planted) }] }))).toEqual([
      runUnreadable("/rows/0/a"),
      runUnreadable("/rows/0/b"),
      runUnreadable("/rows/1/a"),
    ]);
    expect(run(runOf({ rows: [new Map()], fields: [3] }))).toEqual([
      runUnreadable("/fields/0"),
      runUnreadable("/rows/0"),
    ]);
    for (const value of NON_MEASURES) {
      expect(run(runOf({ executionTime: value, success: "true" }))).toEqual([
        runUnreadable("/success"),
        runUnreadable("/executionTime"),
      ]);
    }
    expect(run(runOf({ [planted]: 1 }))).toEqual([runUnreadable(`/${planted}`, planted)]);

    expect(preview(previewOf())).toEqual([]);
    expect(preview(previewOf({ facts: [] }))).toEqual([]);
    expect(preview(previewOf({ facts: [{ label: marker() }], refusal: 3 }))).toEqual([
      previewUnreadable("/facts/0/value"),
      previewUnreadable("/refusal"),
    ]);
    expect(preview(previewOf({ facts: { label: marker(), value: marker() } }))).toEqual([previewUnreadable("/facts")]);
    expect(preview(previewOf({ facts: [{ label: marker(), value: marker(), [planted]: 1 }] }))).toEqual([
      previewUnreadable(`/facts/0/${planted}`, planted),
    ]);
    const sentences = [...run(runOf({ fields: undefined })), ...preview(previewOf({ [planted]: 1 }))].map(
      callRefusalSentence,
    );
    expect(sentences).toEqual([
      'The maintenance run answer value at "/fields" is missing, an accessor, or not what the provider contract allows there for the request, so Studio did not read it.',
      `The maintenance preview answer has the key ${JSON.stringify(planted)} at ${JSON.stringify(`/${planted}`)}, which the provider contract does not define there, so Studio did not read it.`,
    ]);
  });

  test("a getter in any of the five answers is refused and never called, an optional member present with no value reads as absent, and an inherited key name does not throw", () => {
    const reads = { count: 0 };
    const requests = panelRequestsOf();
    const panel = (request: MonitoringPanelRequest, answer: unknown) => refusalsOf(checkPanelAnswer(request, answer));

    expect(panel(requests.overview, { overview: withAccessor(overviewOf(), "version", reads) })).toEqual([
      panelUnreadable("/overview/version"),
    ]);
    expect(panel(requests.overview, withAccessor({}, "overview", reads, overviewOf()))).toEqual([
      panelUnreadable("/overview"),
    ]);
    expect(refusalsOf(checkPoolStatsAnswer(withAccessor(poolOf(), "total", reads, 1)))).toEqual([
      poolUnreadable("/total"),
    ]);
    expect(refusalsOf(checkHealthAnswer(healthOf({ slowQueries: withAccessor([], "0", reads) })))).toEqual([
      healthUnreadable("/slowQueries/0"),
    ]);
    expect(refusalsOf(checkMaintenanceRunAnswer(runOf({ rows: [withAccessor({}, "a", reads, 1)] })))).toEqual([
      runUnreadable("/rows/0/a"),
    ]);
    // Fields behind an accessor beside rows are refused once, at the accessor, not again as rows without fields.
    expect(refusalsOf(checkMaintenanceRunAnswer(withAccessor(runOf(), "fields", reads, ["a"])))).toEqual([
      runUnreadable("/fields"),
    ]);
    expect(refusalsOf(checkMaintenancePreviewAnswer(withAccessor(previewOf(), "summary", reads)))).toEqual([
      previewUnreadable("/summary"),
    ]);
    expect(reads.count).toBe(0);

    // An optional member present with no value reads as absent in each answer.
    const answers = panelAnswersOf();
    for (const [name, request] of Object.entries(requests)) {
      expect(panel(request, answers[name as MonitoringPanelRequest["panel"]])).toEqual([]);
    }
    expect(
      panel(requests.overview, { overview: overviewOf({ startTime: undefined, activeConnections: undefined }) }),
    ).toEqual([]);
    expect(panel(requests.performance, { performance: { cacheHitRatio: undefined } })).toEqual([]);
    expect(
      panel(requests.activeSessions, {
        activeSessions: [sessionOf({ queryStart: undefined, applicationName: undefined, activity: undefined })],
      }),
    ).toEqual([]);
    expect(panel(requests.tables, { tables: [tableOf({ lastVacuum: undefined, rowCount: undefined })] })).toEqual([]);
    expect(refusalsOf(checkPoolStatsAnswer(poolOf({ max: undefined })))).toEqual([]);
    expect(refusalsOf(checkHealthAnswer(healthOf({ activeConnections: undefined })))).toEqual([]);
    expect(refusalsOf(checkMaintenancePreviewAnswer(previewOf({ refusal: undefined, note: undefined })))).toEqual([]);
    // A required member present with no value is missing.
    expect(refusalsOf(checkPoolStatsAnswer(poolOf({ total: undefined })))).toEqual([poolUnreadable("/total")]);

    // An inherited key name is a key like any other, named, and a record with no prototype is plain.
    const inherited: object = Object.assign(JSON.parse('{"__proto__": 1}'), { constructor: 1, toString: 1 });
    expect(refusalsOf(checkPoolStatsAnswer(Object.assign(inherited, poolOf())))).toEqual([
      poolUnreadable("/__proto__", "__proto__"),
      poolUnreadable("/constructor", "constructor"),
      poolUnreadable("/toString", "toString"),
    ]);
    expect(refusalsOf(checkHealthAnswer(Object.assign(Object.create(null), healthOf())))).toEqual([]);

    // A reading that throws is refused at the pointer being read, and no check throws.
    expect(refusalsOf(checkHealthAnswer(revoked()))).toEqual([healthUnreadable("")]);
    expect(refusalsOf(checkMaintenanceRunAnswer(runOf({ rows: [revoked()] })))).toEqual([runUnreadable("/rows/0")]);
    expect(panel(requests.overview, { overview: overviewOf({ startTime: revoked() }) })).toEqual([
      panelUnreadable("/overview/startTime"),
    ]);
    const well = poolOf();
    const read: AnswerCheck<unknown> = checkPoolStatsAnswer(well);
    expect(read.kind === "read" && read.answer).toBe(well);
    expect(Object.keys(checkPoolStatsAnswer(noThrow()))).toEqual(["kind", "refusals"]);
  });
});

/** A record whose own keys answer a trap that throws: the check refuses it rather than throwing. */
function noThrow(): object {
  return new Proxy({}, { ownKeys: thrower });
}

/** A refusal of a cancel answer at `pointer`, naming `name` where given. */
function cancelUnreadable(pointer: string, name?: string): CallRefusal {
  return name === undefined
    ? { rule: "cancel-answer-unreadable", pointer }
    : { rule: "cancel-answer-unreadable", pointer, name };
}

/** A refusal of an end of scope answer at `pointer`, naming `name` where given. */
function endScopeUnreadable(pointer: string, name?: string): CallRefusal {
  return name === undefined
    ? { rule: "end-scope-answer-unreadable", pointer }
    : { rule: "end-scope-answer-unreadable", pointer, name };
}

describe("checkCancelAnswer and checkEndScopeAnswer", () => {
  test("a cancel answer that is not a plain record of one boolean cancelled is refused as cancel-answer-unreadable at its pointer, a getter never called", () => {
    const cancel = (answer: unknown) => refusalsOf(checkCancelAnswer(answer));

    for (const answer of [null, undefined, [], new Map(), new (class Answer {})(), marker(), 3, true]) {
      expect(cancel(answer)).toEqual([cancelUnreadable("")]);
    }
    expect(cancel({})).toEqual([cancelUnreadable("/cancelled")]);
    for (const value of ["yes", 1, 0, null, undefined, marker(), {}, []]) {
      expect(cancel({ cancelled: value })).toEqual([cancelUnreadable("/cancelled")]);
    }
    const reads = { count: 0 };
    expect(cancel(withAccessor({}, "cancelled", reads, true))).toEqual([cancelUnreadable("/cancelled")]);
    expect(reads.count).toBe(0);
    const planted = marker();
    expect(cancel({ cancelled: true, [planted]: marker() })).toEqual([cancelUnreadable(`/${planted}`, planted)]);
    // An inherited key name is a key like any other, named.
    expect(cancel(Object.assign(JSON.parse('{"__proto__": 1}'), { constructor: 1, cancelled: false }))).toEqual([
      cancelUnreadable("/__proto__", "__proto__"),
      cancelUnreadable("/constructor", "constructor"),
    ]);
    // No refusal carries a value of the answer, and the sentences name the pointer and the key alone.
    expect(callRefusalSentence(cancelUnreadable("/cancelled"))).toBe(
      'The cancel answer value at "/cancelled" is missing, an accessor, or not what the provider contract allows there, so Studio did not read it.',
    );
    expect(callRefusalSentence(cancelUnreadable(`/${planted}`, planted))).toBe(
      `The cancel answer has the key ${JSON.stringify(planted)} at ${JSON.stringify(`/${planted}`)}, which the provider contract does not define there, so Studio did not read it.`,
    );
  });

  test("an end of scope answer whose openTransaction is outside none and rolled-back, or that holds another key, is refused as end-scope-answer-unreadable, no value named", () => {
    const endScope = (answer: unknown) => refusalsOf(checkEndScopeAnswer(answer));

    for (const answer of [null, [], marker(), 3]) {
      expect(endScope(answer)).toEqual([endScopeUnreadable("")]);
    }
    expect(endScope({})).toEqual([endScopeUnreadable("/openTransaction")]);
    const outside = marker();
    for (const value of ["maybe", "None", "committed", outside, true, 1, null, undefined]) {
      expect(endScope({ openTransaction: value })).toEqual([endScopeUnreadable("/openTransaction")]);
    }
    const reads = { count: 0 };
    expect(endScope(withAccessor({}, "openTransaction", reads, "none"))).toEqual([
      endScopeUnreadable("/openTransaction"),
    ]);
    expect(reads.count).toBe(0);
    expect(endScope({ openTransaction: "none", cancelled: true })).toEqual([
      endScopeUnreadable("/cancelled", "cancelled"),
    ]);
    const refusals = endScope({ openTransaction: outside });
    expect(JSON.stringify(refusals)).not.toContain(outside);
    expect(refusals.map(callRefusalSentence)).toEqual([
      'The end of scope answer value at "/openTransaction" is missing, an accessor, or not what the provider contract allows there, so Studio did not read it.',
    ]);
    expect(callRefusalSentence(endScopeUnreadable("/cancelled", "cancelled"))).toBe(
      'The end of scope answer has the key "cancelled" at "/cancelled", which the provider contract does not define there, so Studio did not read it.',
    );
  });

  test("a well-formed cancel and end of scope answer pass, and a reading that throws is refused, never thrown", () => {
    for (const cancelled of [true, false]) {
      const answer = { cancelled };
      const check: AnswerCheck<{ readonly cancelled: boolean }> = checkCancelAnswer(answer);
      expect(check.kind === "read" && check.answer).toBe(answer);
    }
    for (const openTransaction of ["none", "rolled-back"] as const) {
      const answer = { openTransaction };
      const check = checkEndScopeAnswer(answer);
      expect(check.kind === "read" && check.answer).toBe(answer);
    }
    expect(refusalsOf(checkCancelAnswer(Object.assign(Object.create(null), { cancelled: true })))).toEqual([]);
    expect(refusalsOf(checkCancelAnswer(revoked()))).toEqual([cancelUnreadable("")]);
    expect(refusalsOf(checkEndScopeAnswer(revoked()))).toEqual([endScopeUnreadable("")]);
    expect(Object.keys(checkCancelAnswer(noThrow()))).toEqual(["kind", "refusals"]);
    expect(Object.keys(checkEndScopeAnswer(noThrow()))).toEqual(["kind", "refusals"]);
  });
});

describe("checkKeyScanAnswer", () => {
  /** A walk of pages of up to 10,000 keys under a `/` separator, a decimal cursor, a prefix pattern and no total. */
  const SHAPE: KeyScanShape = {
    defaultCount: 1_000,
    maxCount: 10_000,
    separator: "/",
    cursor: "decimal",
    pattern: "prefix",
    totalScope: "none",
  };
  const REQUEST: KeyScanRequest = { cursor: "0", pattern: "plant/", count: 3 };
  /** A page of that walk: two keys under the prefix, a descriptor of each, and what it skipped and could not prove. */
  const page = (): Record<string, unknown> => ({
    keys: ["plant/a", "plant/b"],
    cursor: "0",
    types: { "plant/a": "retained", "plant/b": "4,294,967,295s left" },
    total: 0,
    skipped: { count: 2, reason: "Two keys did not fit the page." },
    readOutcome: { scope: "unknown", endReason: "The read stopped at its budget.", provenLoss: ["One was lost."] },
  });
  const refusalsOf = (answer: unknown, request: KeyScanRequest = REQUEST): readonly CallRefusal[] => {
    const check = checkKeyScanAnswer(request, SHAPE, answer);
    return check.kind === "refused" ? check.refusals : [];
  };
  const at = (pointer: string, name?: string): CallRefusal =>
    name === undefined
      ? { rule: "key-scan-answer-unreadable", pointer }
      : { rule: "key-scan-answer-unreadable", pointer, name };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a page each case bends into a shape the check refuses.
  const changed = (change: (answer: Record<string, any>) => void): Record<string, unknown> => {
    const answer = page();
    change(answer);
    return answer;
  };

  test("a page's opaque cursor is held to the same spelling as the request's", () => {
    const OPAQUE: KeyScanShape = { ...SHAPE, cursor: "opaque" };
    const opaqueRefusals = (cursor: unknown): readonly CallRefusal[] => {
      const check = checkKeyScanAnswer(REQUEST, OPAQUE, { ...page(), cursor });
      return check.kind === "refused" ? check.refusals : [];
    };
    const longest = "a".repeat(KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH);
    const written = `k:${Buffer.from(randomUUID()).toString("base64url")}:h`;
    for (const cursor of ["0", "12", "k::n", written, longest]) {
      expect(opaqueRefusals(cursor)).toEqual([]);
      expect(isKeyScanCursor(OPAQUE, cursor)).toBe(true);
    }
    for (const cursor of [
      "",
      `${longest}a`,
      "k: :n",
      "k:/:n",
      "k:=:n",
      "k:+:n",
      "k:.:n",
      "k:\u0000:n",
      "k:\u202e:n",
      "k:\u00e9:n",
      7,
    ]) {
      expect(opaqueRefusals(cursor)).toEqual([at("/cursor")]);
      expect(isKeyScanCursor(OPAQUE, cursor)).toBe(false);
    }
    // Each spelling reads only its own: a decimal shape refuses an opaque cursor, an opaque one admits digits.
    expect(refusalsOf(changed((a) => (a.cursor = "k::n")))).toEqual([at("/cursor")]);
    expect(opaqueRefusals("12")).toEqual([]);
  });

  test("a key scan page is checked against its declared shape", () => {
    const answer = page();
    const check = checkKeyScanAnswer(REQUEST, SHAPE, answer);
    expect(check.kind).toBe("read");
    expect(check.kind === "read" ? check.answer : undefined).toBe(answer as unknown as KeyScanAnswer);
    expect(refusalsOf({ keys: [], cursor: "0", types: {}, total: 0 }, { cursor: "0", count: 1 })).toEqual([]);

    // Keys: at most the request's count, distinct, filled, well-formed, each under the request's pattern.
    expect(refusalsOf(changed((a) => a.keys.push("plant/c", "plant/d")))).toEqual([at("/keys")]);
    expect(refusalsOf(changed((a) => (a.keys = ["plant/a", "plant/a"])))).toEqual([at("/keys/1")]);
    expect(
      refusalsOf(
        changed((a) => (a.keys = ["plant/a", ""])),
        { cursor: "0", count: 3 },
      ),
    ).toEqual([at("/keys/1")]);
    expect(refusalsOf(changed((a) => (a.keys = ["plant/a", "plant/\uD800"])))).toEqual([at("/keys/1")]);
    expect(refusalsOf(changed((a) => (a.keys = ["plant/a", "other/b"])))).toEqual([at("/keys/1")]);
    expect(refusalsOf(changed((a) => (a.keys = ["plant/a", 7])))).toEqual([at("/keys/1")]);
    // Types: a record keyed by answered keys, each a short descriptor with no control character, refused at the
    // record and never at a key, since a key is the engine's data.
    expect(refusalsOf(changed((a) => (a.types["plant/z"] = "live")))).toEqual([at("/types")]);
    expect(refusalsOf(changed((a) => (a.types["plant/a"] = "x".repeat(65))))).toEqual([at("/types")]);
    expect(refusalsOf(changed((a) => (a.types["plant/a"] = "x".repeat(64))))).toEqual([]);
    expect(refusalsOf(changed((a) => (a.types["plant/a"] = "bell\u0007")))).toEqual([at("/types")]);
    expect(refusalsOf(changed((a) => (a.types["plant/a"] = "")))).toEqual([at("/types")]);
    expect(
      refusalsOf(changed((a) => Object.defineProperty(a.types, "plant/b", { enumerable: true, get: () => "live" }))),
    ).toEqual([at("/types")]);
    // The cursor in the shape's spelling, and no total under totalScope none.
    expect(refusalsOf(changed((a) => (a.cursor = "x")))).toEqual([at("/cursor")]);
    expect(refusalsOf(changed((a) => (a.total = 3)))).toEqual([at("/total")]);
    // What it skipped and could not prove: a positive count, filled sentences, a scope that never claims complete.
    expect(refusalsOf(changed((a) => (a.skipped.count = 0)))).toEqual([at("/skipped/count")]);
    expect(refusalsOf(changed((a) => (a.skipped.reason = " ")))).toEqual([at("/skipped/reason")]);
    expect(refusalsOf(changed((a) => (a.readOutcome.endReason = "")))).toEqual([at("/readOutcome/endReason")]);
    expect(refusalsOf(changed((a) => (a.readOutcome.scope = "complete")))).toEqual([at("/readOutcome/scope")]);
    expect(refusalsOf(changed((a) => (a.readOutcome.provenLoss = [""])))).toEqual([at("/readOutcome/provenLoss/0")]);
    expect(refusalsOf(changed((a) => delete a.readOutcome.provenLoss))).toEqual([]);
    // A list past its bound is refused at the list before any item is read.
    const reads = { count: 0 };
    expect(
      refusalsOf(changed((a) => (a.readOutcome.provenLoss = longList(ANSWER_LIST_MAX.provenLoss + 1, reads)))),
    ).toEqual([at("/readOutcome/provenLoss")]);
    expect(reads.count).toBe(0);
    // A level page's prefixes and a cluster's flag are members a page of this shape cannot have.
    expect(refusalsOf(changed((a) => (a.prefixes = ["plant/x/"])))).toEqual([at("/prefixes", "prefixes")]);
    expect(refusalsOf(changed((a) => (a.clustered = false)))).toEqual([at("/clustered", "clustered")]);
    // A getter is refused and never called; a reading that throws is refused, never thrown.
    let calls = 0;
    const withGetter = page();
    Object.defineProperty(withGetter, "cursor", { enumerable: true, get: () => ((calls += 1), "0") });
    expect(refusalsOf(withGetter)).toEqual([at("/cursor")]);
    expect(calls).toBe(0);
    expect(refusalsOf(revoked())).toEqual([at("")]);
    expect(refusalsOf(changed((a) => (a.types = revoked())))).toEqual([at("/types")]);
    // The page's text, keys, descriptors and sentences together, at most PAGE_MAX_BYTES of UTF-8.
    const filler = "x".repeat(SOURCE_CHARACTER_LIMIT);
    const big = Array.from({ length: Math.ceil(PAGE_MAX_BYTES / filler.length) }, () => filler);
    expect(
      refusalsOf(
        changed((a) => (a.readOutcome.provenLoss = big)),
        { cursor: "0", count: 3 },
      ).map((r) => r.pointer),
    ).toEqual([""]);
    // No refusal carries a value of the page.
    const secret = marker();
    const refused = refusalsOf(
      changed((a) => {
        a.keys = [`plant/${secret}`, `plant/${secret}`];
        a.cursor = secret;
        a.types["plant/a"] = `${secret}\u0007`;
      }),
    );
    expect(refused.map((r) => r.pointer)).toEqual(["/keys/1", "/cursor", "/types"]);
    expect(JSON.stringify(refused) + new CallRefusalError(refused).message).not.toContain(secret);
    expect(callRefusalSentence(at("/cursor"))).toBe(
      'The key scan page value at "/cursor" is missing, an accessor, or not what the provider contract allows there for the request and the engine\'s key scan shape, so Studio did not read it.',
    );
    expect(callRefusalSentence(at("/prefixes", "prefixes"))).toBe(
      'The key scan page has the key "prefixes" at "/prefixes", which the provider contract does not define there, so Studio did not read it.',
    );
  });

  /** A walk of one numbered database by a glob pattern, its total the database's count, and a request of it. */
  const COUNTED: KeyScanShape = {
    ...SHAPE,
    separator: ":",
    pattern: "glob",
    totalScope: "database",
    database: "numbered",
  };
  const GLOB: KeyScanRequest = { cursor: "0", pattern: "app:*", count: 3, database: 3 };
  const countedRefusals = (
    answer: Record<string, unknown>,
    request: KeyScanRequest = GLOB,
    shape: KeyScanShape = COUNTED,
  ): readonly CallRefusal[] => {
    const check = checkKeyScanAnswer(request, shape, { keys: ["app:1"], cursor: "0", types: {}, total: 42, ...answer });
    return check.kind === "refused" ? check.refusals : [];
  };

  test("a page under a database total answers a count, and under none still answers 0", () => {
    for (const total of [0, 42, Number.MAX_SAFE_INTEGER]) {
      expect(countedRefusals({ total })).toEqual([]);
      expect(countedRefusals({ total }, GLOB, { ...COUNTED, totalScope: "walk" })).toEqual([]);
    }
    for (const total of [-1, 1.5, "42", Number.NaN, null]) {
      expect(countedRefusals({ total })).toEqual([at("/total")]);
      expect(countedRefusals({ total }, GLOB, { ...COUNTED, totalScope: "walk" })).toEqual([at("/total")]);
    }
    const absent = { keys: ["app:1"], cursor: "0", types: {} };
    const check = checkKeyScanAnswer(GLOB, COUNTED, absent);
    expect(check.kind === "refused" ? check.refusals : []).toEqual([at("/total")]);
    // Under none the total is still exactly 0.
    expect(refusalsOf(changed((a) => (a.total = 5)))).toEqual([at("/total")]);
    expect(refusalsOf(changed((a) => (a.total = 0)))).toEqual([]);
  });

  test("a page says whether it describes one node only under a database total", () => {
    expect(countedRefusals({ clustered: true })).toEqual([]);
    expect(countedRefusals({ clustered: false })).toEqual([]);
    expect(countedRefusals({})).toEqual([]);
    expect(countedRefusals({ clustered: undefined })).toEqual([]);
    for (const clustered of ["yes", 1, null, {}]) {
      expect(countedRefusals({ clustered })).toEqual([at("/clustered")]);
    }
    let calls = 0;
    const withGetter = { keys: ["app:1"], cursor: "0", types: {}, total: 42 };
    Object.defineProperty(withGetter, "clustered", { enumerable: true, get: () => ((calls += 1), true) });
    const check = checkKeyScanAnswer(GLOB, COUNTED, withGetter);
    expect(check.kind === "refused" ? check.refusals : []).toEqual([at("/clustered")]);
    expect(calls).toBe(0);
    // Under any other total the flag qualifies no count, so it is a member the page cannot have.
    expect(countedRefusals({ clustered: true }, GLOB, { ...COUNTED, totalScope: "walk" })).toEqual([
      at("/clustered", "clustered"),
    ]);
    expect(refusalsOf(changed((a) => (a.clustered = true)))).toEqual([at("/clustered", "clustered")]);
  });

  test("a glob page's keys are not held to the pattern, and a prefix page's still are", () => {
    // The engine matched a glob pattern, so a key is read whatever the pattern says.
    expect(countedRefusals({ keys: ["a:1"] }, { ...GLOB, pattern: "a:*" })).toEqual([]);
    expect(countedRefusals({ keys: ["a:1"] }, { ...GLOB, pattern: "b:*" })).toEqual([]);
    expect(countedRefusals({ keys: ["a:1", "b:2"] }, { cursor: "0", count: 3 })).toEqual([]);
    // Every other key rule holds under a glob: each key filled, well-formed and once per page.
    expect(countedRefusals({ keys: ["a:1", "a:1"] })).toEqual([at("/keys/1")]);
    expect(countedRefusals({ keys: ["a:1", ""] })).toEqual([at("/keys/1")]);
    expect(countedRefusals({ keys: ["a:1", "a:\uD800"] })).toEqual([at("/keys/1")]);
    // A prefix page's keys still begin with the pattern, which is literal there.
    const PREFIX: KeyScanShape = { ...COUNTED, pattern: "prefix" };
    expect(countedRefusals({ keys: ["a:1"] }, { ...GLOB, pattern: "a:*" }, PREFIX)).toEqual([at("/keys/0")]);
    expect(countedRefusals({ keys: ["a:*1"] }, { ...GLOB, pattern: "a:*" }, PREFIX)).toEqual([]);
  });

  test("a page under a count hint may hold more keys than the count, up to the list bound", () => {
    const HINT: KeyScanShape = { ...COUNTED, count: "hint" };
    const two: KeyScanRequest = { ...GLOB, count: 2 };
    expect(countedRefusals({ keys: ["a:1", "a:2", "a:3"] }, two, HINT)).toEqual([]);
    // Without the hint the count bounds the page.
    expect(countedRefusals({ keys: ["a:1", "a:2", "a:3"] }, two)).toEqual([at("/keys")]);
    // With it the list bound does, read before any item.
    expect(ANSWER_LIST_MAX.keys).toBe(65_536);
    const bounded = Array.from({ length: ANSWER_LIST_MAX.keys }, (_, index) => `k${index}`);
    expect(countedRefusals({ keys: bounded }, two, HINT)).toEqual([]);
    const reads = { count: 0 };
    expect(countedRefusals({ keys: longList(ANSWER_LIST_MAX.keys + 1, reads) }, two, HINT)).toEqual([at("/keys")]);
    expect(reads.count).toBe(0);
    // A repeated key is refused under the hint too.
    expect(countedRefusals({ keys: ["a:1", "a:2", "a:1"] }, two, HINT)).toEqual([at("/keys/2")]);
  });

  /** A walk that also answers one level at a time, and a request for the level under `a/`. */
  const LEVELS: KeyScanShape = { ...SHAPE, levels: true };
  const LEVEL: KeyScanRequest = { cursor: "0", pattern: "a/", count: 10, level: true };
  const levelRefusals = (answer: Record<string, unknown>, request: KeyScanRequest = LEVEL): readonly CallRefusal[] => {
    const check = checkKeyScanAnswer(request, LEVELS, { cursor: "0", types: {}, total: 0, ...answer });
    return check.kind === "refused" ? check.refusals : [];
  };

  test("a level page answers the keys directly under the pattern and the folders one separator deeper, each once", () => {
    // A key directly under the pattern, the pattern itself as a folder marker, a folder, an empty segment's folder,
    // and a row that is both a key and a folder.
    expect(levelRefusals({ keys: ["a/x", "a/", "a/b"], prefixes: ["a/b/", "a//"] })).toEqual([]);
    expect(levelRefusals({ keys: [], prefixes: [] })).toEqual([]);
    // The top level: no pattern, so a key holds no separator and a folder ends at its first one.
    const top: KeyScanRequest = { cursor: "0", count: 10, level: true };
    expect(levelRefusals({ keys: ["readme"], prefixes: ["x/", "/"] }, top)).toEqual([]);
    expect(levelRefusals({ keys: ["x/y"], prefixes: [] }, top)).toEqual([at("/keys/0")]);
    expect(levelRefusals({ keys: [""], prefixes: [] }, top)).toEqual([at("/keys/0")]);
    expect(levelRefusals({ keys: [], prefixes: [""] }, top)).toEqual([at("/prefixes/0")]);
    // A pattern that ends inside a segment lists that segment's names that begin with it.
    const mid: KeyScanRequest = { cursor: "0", pattern: "a/or", count: 10, level: true };
    expect(levelRefusals({ keys: ["a/orders"], prefixes: ["a/or-archive/"] }, mid)).toEqual([]);
    // A key one level too deep or outside the pattern.
    expect(levelRefusals({ keys: ["a/b/c"], prefixes: [] })).toEqual([at("/keys/0")]);
    expect(levelRefusals({ keys: ["b/x"], prefixes: [] })).toEqual([at("/keys/0")]);
    // A folder two levels deep, the pattern itself, outside the pattern, with no closing separator, twice, no text.
    for (const prefix of ["a/b/c/", "a/", "b/x/", "a/b", "a/\uD800/", 7]) {
      expect(levelRefusals({ keys: [], prefixes: [prefix] })).toEqual([at("/prefixes/0")]);
    }
    expect(levelRefusals({ keys: [], prefixes: ["a/b/", "a/b/"] })).toEqual([at("/prefixes/1")]);
    // A level page states its folders, an empty list where the level holds none.
    expect(levelRefusals({ keys: ["a/x"] })).toEqual([at("/prefixes")]);
    expect(levelRefusals({ keys: ["a/x"], prefixes: "a/b/" })).toEqual([at("/prefixes")]);
    // A walk of keys under the same shape is today's page: its folders are a member it cannot have.
    const keysOnly: KeyScanRequest = { cursor: "0", pattern: "a/", count: 10 };
    expect(levelRefusals({ keys: ["a/b/c"] }, keysOnly)).toEqual([]);
    expect(levelRefusals({ keys: [], prefixes: [] }, keysOnly)).toEqual([at("/prefixes", "prefixes")]);
    // No refusal carries a value of the page.
    const secret = marker();
    const refused = levelRefusals({ keys: [`a/${secret}/x`], prefixes: [`a/${secret}/y/`] });
    expect(refused).toEqual([at("/keys/0"), at("/prefixes/0")]);
    expect(JSON.stringify(refused) + new CallRefusalError(refused).message).not.toContain(secret);
  });

  test("a level page's keys and folders together fit the request's count, and its folders count toward the page's bytes", () => {
    const three: KeyScanRequest = { ...LEVEL, count: 3 };
    expect(levelRefusals({ keys: ["a/x"], prefixes: ["a/b/", "a/c/"] }, three)).toEqual([]);
    expect(levelRefusals({ keys: ["a/x", "a/y"], prefixes: ["a/b/", "a/c/"] }, three)).toEqual([at("")]);
    // Either list alone past the count is refused at the list.
    expect(levelRefusals({ keys: [], prefixes: ["a/b/", "a/c/", "a/d/", "a/e/"] }, three)).toEqual([at("/prefixes")]);
    // Folders long enough to pass PAGE_MAX_BYTES together, within the count, are refused at the answer.
    const segment = "x".repeat(SOURCE_CHARACTER_LIMIT);
    const folders = Array.from({ length: Math.ceil(PAGE_MAX_BYTES / segment.length) }, (_, n) => `a/${n}${segment}/`);
    expect(
      levelRefusals({ keys: [], prefixes: folders }, { ...LEVEL, count: folders.length }).map((r) => r.pointer),
    ).toEqual([""]);
  });
});

describe("checkEditAnswer", () => {
  // biome-ignore lint/suspicious/noExplicitAny: an answer each case bends into a form the check refuses.
  type Json = Record<string, any>;
  const PREFIX = "#!lua name=lib\n";
  const text = `return ${marker()}`;
  const ADDRESS = { path: ["app", "lib"], kind: "library", partId: "code" } as const;
  const planRequest: EditPlanRequest = { action: "plan", ...ADDRESS, text };
  const currentRequest: EditCurrentRequest = { action: "current", ...ADDRESS };
  const step = (): Json => ({
    text: PREFIX + text,
    language: "lua",
    segments: [
      { from: "provider", text: PREFIX },
      { from: "user", start: 0, end: text.length },
    ],
  });
  const command = (): Json => ({
    medium: "command",
    name: "FUNCTION",
    arguments: ["LOAD", "REPLACE"],
    payload: step(),
    trailing: ["get", "lib"],
    payloadLabel: "library code",
  });
  const fact = (): Json => ({ source: "FUNCTION LIST", observed: `${marker()} functions` });
  const revision = (): Json => ({ check: "compared", token: marker(), basis: "sha1(code)", scope: "server" });
  const refusal = (): Json => ({
    refusal: "definition",
    sentence: `bad ${marker()}`,
    code: "ERR",
    hint: "fix it",
    at: { within: "user", line: 1, column: 2 },
  });
  const built = (): Json => ({
    built: true,
    strategy: "replace-in-place-command",
    unit: command(),
    session: [{ mode: "asserted", setting: "check_function_bodies", value: "" }],
    revision: revision(),
    consequences: [{ loses: "replaces-whole-container", fact: fact() }],
    preimage: { text: "return 1\n", language: "lua" },
  });
  const applyRequest: EditApplyRequest = {
    action: "apply",
    ...ADDRESS,
    strategy: "replace-in-place-command",
    unit: command() as EditApplyRequest["unit"],
    session: [],
    revision: revision() as EditApplyRequest["revision"],
    consequences: [],
  };
  const edited = (base: Json, change: (answer: Json) => void): Json => {
    change(base);
    return base;
  };
  const at = (pointer: string, name?: string): CallRefusal =>
    name === undefined
      ? { rule: "edit-answer-unreadable", pointer }
      : { rule: "edit-answer-unreadable", pointer, name };
  const refusalsOf = (request: EditRequest, answer: unknown): readonly CallRefusal[] => {
    const check = checkEditAnswer(request, answer);
    return check.kind === "read" ? [] : check.refusals;
  };
  const readAs = (request: EditRequest, answer: Json): unknown => {
    const check = checkEditAnswer(request, answer);
    if (check.kind === "refused") throw new CallRefusalError(check.refusals);
    return check.answer;
  };

  test("a plan answer is read, and each defect of its form is refused at its pointer", () => {
    const statement = edited(built(), (a) => {
      a.strategy = "guarded-atomic-batch";
      a.unit = {
        medium: "statement",
        steps: [step(), { text: "", language: "sql", segments: [{ from: "provider", text: "" }] }],
      };
    });
    const sample = built();
    expect(readAs(planRequest, sample)).toEqual(sample);
    expect(refusalsOf(planRequest, statement)).toEqual([]);
    expect(refusalsOf(planRequest, { built: false, refusal: refusal() })).toEqual([]);
    expect(refusalsOf(planRequest, { built: false, refusal: { ...refusal(), at: { within: "outside" } } })).toEqual([]);
    const reads = { count: 0 };
    const rows: readonly (readonly [Json | unknown, readonly CallRefusal[]])[] = [
      [edited(built(), (a) => (a.refusal = refusal())), [at("/refusal", "refusal")]],
      [{ built: false, refusal: refusal(), unit: command() }, [at("/unit", "unit")]],
      [edited(built(), (a) => (a.built = "yes")), [at("/built")]],
      [edited(built(), (a) => delete a.built), [at("/built")]],
      [edited(built(), (a) => delete a.preimage), [at("/preimage")]],
      [edited(built(), (a) => (a.planId = marker())), [at("/planId", "planId")]],
      [edited(built(), (a) => (a.strategy = "rewrite")), [at("/strategy")]],
      [edited(built(), (a) => (a.unit.medium = "rpc")), [at("/unit/medium")]],
      [edited(built(), (a) => (a.unit.steps = [step()])), [at("/unit/steps", "steps")]],
      [edited(built(), (a) => (a.unit.name = " ")), [at("/unit/name")]],
      [edited(built(), (a) => (a.unit.arguments = "LOAD")), [at("/unit/arguments")]],
      [edited(built(), (a) => (a.unit.arguments = [1])), [at("/unit/arguments/0")]],
      [edited(built(), (a) => (a.unit.trailing = [null])), [at("/unit/trailing/0")]],
      [edited(built(), (a) => (a.unit.payloadLabel = "")), [at("/unit/payloadLabel")]],
      [edited(built(), (a) => (a.unit.payload.segments = [])), [at("/unit/payload/segments")]],
      [edited(built(), (a) => (a.unit.payload.segments[0].from = "engine")), [at("/unit/payload/segments/0/from")]],
      [edited(built(), (a) => (a.unit.payload.segments[1].start = -1)), [at("/unit/payload/segments/1/start")]],
      [
        edited(built(), (a) => Object.assign(a.unit.payload.segments[1], { start: 2, end: 1 })),
        [at("/unit/payload/segments/1")],
      ],
      [edited(built(), (a) => (a.unit.payload.language = "")), [at("/unit/payload/language")]],
      [edited(built(), (a) => (a.unit.payload.text = 7)), [at("/unit/payload/text")]],
      [edited(built(), (a) => (a.session[0].mode = "set")), [at("/session/0/mode")]],
      [edited(built(), (a) => (a.session[0].setting = "")), [at("/session/0/setting")]],
      [edited(built(), (a) => (a.session = {})), [at("/session")]],
      [
        edited(built(), (a) => (a.revision = { check: "unavailable", reason: "none", token: "t" })),
        [at("/revision/token", "token")],
      ],
      [edited(built(), (a) => (a.revision.scope = "cluster")), [at("/revision/scope")]],
      [edited(built(), (a) => (a.revision.check = "hoped")), [at("/revision/check")]],
      [edited(built(), (a) => (a.consequences[0].loses = "everything")), [at("/consequences/0/loses")]],
      [edited(built(), (a) => (a.consequences[0].fact.observed = "")), [at("/consequences/0/fact/observed")]],
      [edited(built(), (a) => (a.preimage.language = "")), [at("/preimage/language")]],
      [{ built: false, refusal: { ...refusal(), refusal: "other" } }, [at("/refusal/refusal")]],
      [{ built: false, refusal: { ...refusal(), sentence: "" } }, [at("/refusal/sentence")]],
      [{ built: false, refusal: { ...refusal(), code: "" } }, [at("/refusal/code")]],
      [
        { built: false, refusal: { ...refusal(), at: { within: "user", line: 0, column: 1 } } },
        [at("/refusal/at/line")],
      ],
      [
        { built: false, refusal: { ...refusal(), at: { within: "user", line: 1, column: 1.5 } } },
        [at("/refusal/at/column")],
      ],
      [{ built: false, refusal: { ...refusal(), at: { within: "none", line: 1 } } }, [at("/refusal/at/line", "line")]],
      [{ built: false, refusal: { ...refusal(), at: { within: "far" } } }, [at("/refusal/at/within")]],
      [withAccessor(built(), "strategy", reads), [at("/strategy")]],
      [Object.create(built()), [at("")]],
      [[built()], [at("")]],
      [null, [at("")]],
      [revoked(), [at("")]],
    ];
    for (const [answer, expected] of rows) expect(refusalsOf(planRequest, answer)).toEqual(expected);
    expect(reads.count).toBe(0);
    expect(callRefusalSentence(at("/strategy"))).toBe(
      'The object edit answer value at "/strategy" is missing, an accessor, or not what the provider contract allows there for the request, so Studio did not read it.',
    );
  });

  test("a plan answer whose user segments are not the request's text is refused", () => {
    // A user range past the reader's text, a step whose text is not the segments rendered over the reader's text, and a
    // provider segment that is not the step's text at its offset are each refused at the step.
    const past = edited(built(), (a) => (a.unit.payload.segments[1].end = text.length + 1));
    const other = edited(built(), (a) => (a.unit.payload.text = `${PREFIX}DROP ${marker()}`));
    const shifted = edited(built(), (a) => (a.unit.payload.segments[0].text = "#!sh\n"));
    expect(refusalsOf(planRequest, past)).toEqual([at("/unit/payload/segments/1")]);
    expect(refusalsOf(planRequest, other)).toEqual([at("/unit/payload")]);
    expect(refusalsOf(planRequest, shifted)).toEqual([at("/unit/payload")]);
    // The same step over another reader's text is not the request's.
    expect(refusalsOf({ ...planRequest, text: `return ${marker()}` }, built())).toEqual([at("/unit/payload")]);
    // A user range may repeat or skip the reader's text, as long as the rendering is the step's text.
    const twice = edited(built(), (a) => {
      a.unit.payload.text = text + text;
      a.unit.payload.segments = [
        { from: "user", start: 0, end: text.length },
        { from: "user", start: 0, end: text.length },
      ];
    });
    expect(refusalsOf(planRequest, twice)).toEqual([]);
  });

  test("a plan answer past the executable bound, or with a preimage past the edit bound or cut, is refused", () => {
    const whole = "x".repeat(EDIT_CHARACTER_LIMIT);
    const request: EditPlanRequest = { ...planRequest, text: whole };
    const withArgument = (length: number): Json =>
      edited(built(), (a) => {
        a.unit.trailing = [];
        a.unit.arguments = ["a".repeat(length)];
        a.unit.payload = { text: whole, language: "lua", segments: [{ from: "user", start: 0, end: whole.length }] };
      });
    const fits = withArgument(EDIT_PLAN_EXECUTABLE_LIMIT - EDIT_CHARACTER_LIMIT - "FUNCTION".length);
    expect(editUnitExecutableLength(fits.unit)).toBe(EDIT_PLAN_EXECUTABLE_LIMIT);
    expect(refusalsOf(request, fits)).toEqual([]);
    expect(refusalsOf(request, withArgument(EDIT_PLAN_EXECUTABLE_LIMIT - EDIT_CHARACTER_LIMIT))).toEqual([at("/unit")]);
    // A statement unit counts every step's text, and the trailing tokens count; the label is never sent.
    expect(
      editUnitExecutableLength({
        medium: "statement",
        steps: [
          { text: "ab", language: "sql", segments: [{ from: "provider", text: "ab" }] },
          { text: "c", language: "sql", segments: [{ from: "provider", text: "c" }] },
        ],
      }),
    ).toBe(3);
    expect(editUnitExecutableLength(command() as never)).toBe(
      "FUNCTION".length + "LOADREPLACE".length + "getlib".length + PREFIX.length + text.length,
    );
    // The preimage is the text the plan read whole: at most the edit bound, and never cut.
    expect(
      refusalsOf(
        planRequest,
        edited(built(), (a) => (a.preimage.text = whole)),
      ),
    ).toEqual([]);
    expect(
      refusalsOf(
        planRequest,
        edited(built(), (a) => (a.preimage.text = `${whole}x`)),
      ),
    ).toEqual([at("/preimage/text")]);
    expect(
      refusalsOf(
        planRequest,
        edited(built(), (a) => (a.preimage.truncated = { limit: 10, reason: "cut" })),
      ),
    ).toEqual([at("/preimage/truncated", "truncated")]);
    expect(EDIT_CHARACTER_LIMIT).toBe(SOURCE_CHARACTER_LIMIT);
    expect(EDIT_PLAN_EXECUTABLE_LIMIT).toBe(1_200_000);
  });

  test("a current answer is read, cut or whole", () => {
    const whole = { current: { text: `return ${marker()}`, language: "lua" } };
    const cut = { current: { text: "ret", language: "lua", truncated: { limit: 3, reason: "the read was bounded" } } };
    expect(readAs(currentRequest, whole)).toEqual(whole);
    expect(readAs(currentRequest, cut)).toEqual(cut);
    expect(refusalsOf(currentRequest, { current: { text: "", language: "lua" } })).toEqual([]);
    const rows: readonly (readonly [unknown, readonly CallRefusal[]])[] = [
      [{ current: { ...whole.current, truncated: { limit: 0, reason: "cut" } } }, [at("/current/truncated/limit")]],
      [{ current: { ...whole.current, truncated: { limit: 3, reason: "" } } }, [at("/current/truncated/reason")]],
      [{ current: { text: "x".repeat(EDIT_CHARACTER_LIMIT + 1), language: "lua" } }, [at("/current/text")]],
      [{ current: { text: 1, language: "lua" } }, [at("/current/text")]],
      [{ current: whole.current, built: true }, [at("/built", "built")]],
      [{}, [at("/current")]],
      [
        { outcome: "applied", revision: revision() },
        [at("/outcome", "outcome"), at("/revision", "revision"), at("/current")],
      ],
    ];
    for (const [answer, expected] of rows) expect(refusalsOf(currentRequest, answer)).toEqual(expected);
  });

  test("each of the seven apply answers is read, and a hybrid of two is refused", () => {
    const seven: readonly Json[] = [
      { outcome: "applied", revision: revision() },
      {
        outcome: "applied-with-collateral",
        lost: [{ loses: "destroys-overloads", fact: fact() }],
        revision: revision(),
      },
      { outcome: "applied-elsewhere", undone: false, wrote: "otherlib" },
      { outcome: "applied-elsewhere", undone: true },
      { outcome: "conflict", conflict: "object-changed", current: { text: "", language: "lua" } },
      { outcome: "conflict", conflict: "engine-refused-concurrent", sentence: "busy", code: "40001" },
      { outcome: "refused", refusal: refusal() },
      { outcome: "interrupted", committed: "unknown", sentence: "the socket closed" },
      { outcome: "interrupted", committed: "rolled-back", sentence: "rolled back" },
    ];
    for (const answer of seven) expect(readAs(applyRequest, structuredClone(answer))).toEqual(answer);
    const rows: readonly (readonly [unknown, readonly CallRefusal[]])[] = [
      [
        { outcome: "applied", revision: revision(), conflict: "object-changed", current: { text: "", language: "x" } },
        [at("/conflict", "conflict"), at("/current", "current")],
      ],
      [{ outcome: "applied", revision: revision(), duration: 3 }, [at("/duration", "duration")]],
      [{ outcome: "done" }, [at("/outcome")]],
      [{ revision: revision() }, [at("/outcome")]],
      [{ outcome: "conflict", conflict: "other", current: { text: "", language: "x" } }, [at("/conflict")]],
      [{ outcome: "applied-with-collateral", lost: [], revision: revision() }, [at("/lost")]],
      [{ outcome: "applied-elsewhere", undone: "no" }, [at("/undone")]],
      [{ outcome: "applied-elsewhere", undone: true, wrote: "" }, [at("/wrote")]],
      [{ outcome: "interrupted", committed: "maybe", sentence: "s" }, [at("/committed")]],
      [{ outcome: "refused", refusal: { ...refusal(), refusal: "nope" } }, [at("/refusal/refusal")]],
      [{ outcome: "conflict", conflict: "engine-refused-concurrent", sentence: "" }, [at("/sentence")]],
      [{ built: true }, [at("/outcome")]],
    ];
    for (const [answer, expected] of rows) expect(refusalsOf(applyRequest, answer)).toEqual(expected);
  });

  test("a sentence or a one-line datum holding a control, separator or format character is refused", () => {
    const characters = [
      "\u0000",
      "\n",
      "\t",
      "\u007f",
      "\u0085",
      "\u2028",
      "\u2029",
      "\u202e",
      "\u2066",
      "\u200b",
      "\ufeff",
      "\u061c",
      "\u00ad",
    ];
    for (const character of characters) {
      const word = `a${character}b`;
      expect(refusalsOf(planRequest, { built: false, refusal: { ...refusal(), sentence: word } })).toEqual([
        at("/refusal/sentence"),
      ]);
      expect(refusalsOf(planRequest, { built: false, refusal: { ...refusal(), hint: word } })).toEqual([
        at("/refusal/hint"),
      ]);
      expect(
        refusalsOf(
          planRequest,
          edited(built(), (a) => (a.unit.arguments = [word])),
        ),
      ).toEqual([at("/unit/arguments/0")]);
      expect(
        refusalsOf(
          planRequest,
          edited(built(), (a) => (a.unit.name = word)),
        ),
      ).toEqual([at("/unit/name")]);
      expect(
        refusalsOf(
          planRequest,
          edited(built(), (a) => (a.revision.token = word)),
        ),
      ).toEqual([at("/revision/token")]);
      expect(
        refusalsOf(
          planRequest,
          edited(built(), (a) => (a.session[0].value = word)),
        ),
      ).toEqual([at("/session/0/value")]);
      expect(
        refusalsOf(
          planRequest,
          edited(built(), (a) => (a.consequences[0].fact.source = word)),
        ),
      ).toEqual([at("/consequences/0/fact/source")]);
      expect(refusalsOf(applyRequest, { outcome: "applied-elsewhere", undone: true, wrote: word })).toEqual([
        at("/wrote"),
      ]);
      expect(refusalsOf(applyRequest, { outcome: "interrupted", committed: "unknown", sentence: word })).toEqual([
        at("/sentence"),
      ]);
    }
    // A step's text and a preimage's or current text are the reader's and the database's: lines and tabs are theirs.
    const multiline = `line one\n\tline two ${marker()}`;
    expect(
      refusalsOf(
        { ...planRequest, text: multiline },
        edited(built(), (a) => {
          a.unit.payload = {
            text: multiline,
            language: "lua",
            segments: [{ from: "user", start: 0, end: multiline.length }],
          };
          a.preimage.text = multiline;
        }),
      ),
    ).toEqual([]);
    expect(refusalsOf(currentRequest, { current: { text: multiline, language: "lua" } })).toEqual([]);
  });

  test("checkEditAnswer answers a frozen copy built from what it read, which a later change of the answer does not reach", () => {
    const answer = built();
    const before = structuredClone(answer);
    const check = checkEditAnswer(planRequest, answer);
    if (check.kind === "refused") throw new CallRefusalError(check.refusals);
    const copy = check.answer as Json;
    expect(copy).not.toBe(answer);
    expect(copy).toEqual(before);
    const frozenAtEveryDepth = (value: unknown): boolean =>
      typeof value !== "object" ||
      value === null ||
      (Object.isFrozen(value) && Object.values(value).every((member) => frozenAtEveryDepth(member)));
    expect(frozenAtEveryDepth(copy)).toBe(true);
    const unit = copy.unit;
    answer.unit.arguments.push("FLUSH");
    answer.unit.payload.text = "DROP";
    answer.revision.token = marker();
    answer.consequences.length = 0;
    expect(copy.unit).toBe(unit);
    expect(copy.unit.arguments).toEqual(["LOAD", "REPLACE"]);
    expect(copy.unit.payload.text).toBe(PREFIX + text);
    expect(copy.consequences).toHaveLength(1);
    // No refusal carries a value of the answer.
    const secret = marker();
    const refused = refusalsOf(
      planRequest,
      edited(built(), (a) => (a.unit.arguments = [`${secret}\u0000`])),
    );
    expect(JSON.stringify(refused) + new CallRefusalError(refused).message).not.toContain(secret);
  });
});

describe("checkAgentReadingAnswer", () => {
  const reading = plantedReading();
  const request: AgentReadingRequest = { reading: "sample", input: { space: "a" }, maxRows: 50, maxBytes: 65_536 };
  const unreadable = (pointer: string, name?: string): CallRefusal =>
    name === undefined
      ? { rule: "agent-reading-answer-unreadable", pointer }
      : { rule: "agent-reading-answer-unreadable", pointer, name };
  const refusalsOf = (answer: unknown) => {
    const check = checkAgentReadingAnswer(reading, request, answer);
    return check.kind === "read" ? [] : check.refusals;
  };

  test("a reading that leaves its refusals out states none, so an answer that refuses is refused at its code", () => {
    // The reading as a session holds it: the engine's data composed once, its refusals left out read as none (#3253).
    const { refusals: _stated, ...silent } = plantedReading();
    const composed = composeStatementLanguageData({
      name: "acmeread",
      confirmation: { operations: [], reader: "names-no-operation", maxTextBytes: null },
      agent: { request: {} as never, text: { posture: {} } as never, readings: [silent] },
    });
    const held = composed?.agent?.readings?.[0];
    if (held === undefined) throw new Error("the data states one reading");

    expect(held.refusals).toEqual([]);
    const check = checkAgentReadingAnswer(held, request, { kind: "refused", code: "SAMPLER_OFFLINE" });
    expect(check.kind === "read" ? [] : check.refusals).toEqual([unreadable("/code")]);
    expect(checkAgentReadingAnswer(held, request, { kind: "over-ceiling" }).kind).toBe("read");
  });

  test("an agent reading answer is read by its closed forms", () => {
    const value = randomUUID();
    const rows: AgentReadingAnswer = {
      kind: "rows",
      columns: [{ name: "widget" }, { name: "count", type: "integer" }],
      rows: [
        [value, 1],
        ["b", null],
      ],
    };
    const answers: AgentReadingAnswer[] = [
      rows,
      { kind: "rows", columns: [], rows: [] },
      { kind: "refused", code: "SAMPLER_OFFLINE" },
      { kind: "over-ceiling" },
    ];
    for (const answer of answers) {
      expect(checkAgentReadingAnswer(reading, request, answer)).toEqual({ kind: "read", answer });
      const check = checkAgentReadingAnswer(reading, request, answer);
      expect(check.kind === "read" && check.answer).toBe(answer);
    }
    let called = false;
    const accessor = Object.defineProperty({ code: "SAMPLER_OFFLINE" }, "kind", {
      enumerable: true,
      get: () => {
        called = true;
        return "refused";
      },
    });
    // Three rows, the second a hole.
    const holed: unknown[] = [];
    holed[0] = [];
    holed[2] = [];
    const cases: [string, unknown, CallRefusal[]][] = [
      ["no record", "rows", [unreadable("")]],
      ["null", null, [unreadable("")]],
      ["a kind outside the three", { kind: "partial" }, [unreadable("/kind")]],
      ["no kind", { code: "SAMPLER_OFFLINE" }, [unreadable("/kind")]],
      ["a kind behind an accessor", accessor, [unreadable("/kind")]],
      ["an undeclared code", { kind: "refused", code: "SAMPLER_GONE" }, [unreadable("/code")]],
      ["Studio's own code", { kind: "refused", code: "READING_OVER_BUDGET" }, [unreadable("/code")]],
      ["an inherited code", { kind: "refused", code: "toString" }, [unreadable("/code")]],
      ["no code", { kind: "refused" }, [unreadable("/code")]],
      ["a key the form cannot have", { kind: "over-ceiling", rows: [] }, [unreadable("/rows", "rows")]],
      ["no columns", { kind: "rows", rows: [] }, [unreadable("/columns")]],
      ["no rows", { kind: "rows", columns: [] }, [unreadable("/rows")]],
      [
        "a columns list past its bound",
        {
          kind: "rows",
          columns: Array.from({ length: AGENT_READING_COLUMNS_MAX + 1 }, () => ({ name: "c" })),
          rows: [],
        },
        [unreadable("/columns")],
      ],
      [
        "a column named twice",
        { kind: "rows", columns: [{ name: "a" }, { name: "a" }], rows: [] },
        [unreadable("/columns/1/name")],
      ],
      [
        "a column with no name",
        { kind: "rows", columns: [{ type: "text" }], rows: [] },
        [unreadable("/columns/0/name")],
      ],
      [
        "a column key the form cannot have",
        { kind: "rows", columns: [{ name: "a", width: 3 }], rows: [] },
        [unreadable("/columns/0/width", "width")],
      ],
      [
        "a row that is not an array",
        { kind: "rows", columns: [{ name: "a" }], rows: [{ a: 1 }] },
        [unreadable("/rows/0")],
      ],
      ["a row that only looks like one", { kind: "rows", columns: [], rows: [{ length: 0 }] }, [unreadable("/rows/0")]],
      ["a row of another length", { kind: "rows", columns: [{ name: "a" }], rows: [[1, 2]] }, [unreadable("/rows/0")]],
      [
        "a cell outside the value codec's domain",
        { kind: "rows", columns: [{ name: "a" }, { name: "b" }], rows: [[1, () => value]] },
        [unreadable("/rows/0/1")],
      ],
      ["a hole in the rows", { kind: "rows", columns: [], rows: holed }, [unreadable("/rows/1")]],
    ];
    expect(cases.map(([name, answer]) => [name, refusalsOf(answer)])).toEqual(
      cases.map(([name, , refusals]) => [name, refusals]),
    );
    expect(called).toBe(false);
    for (const [, answer] of cases) expect(JSON.stringify(refusalsOf(answer))).not.toContain(value);
    expect(callRefusalSentence(unreadable("/code"))).toBe(
      'The agent reading answer value at "/code" is missing, an accessor, or not what the provider contract allows there for the reading and its request, so Studio did not read it.',
    );
  });

  test("an answer past the row ceiling reads as over-ceiling", () => {
    // Its rows are never read: every one past the request's maxRows is a hole, which a reading would refuse.
    const past: unknown[] = [];
    past.length = request.maxRows + 1;
    const check = checkAgentReadingAnswer(reading, request, { kind: "rows", columns: [], rows: past });
    expect(check).toEqual({ kind: "read", answer: { kind: "over-ceiling" } });
    expect(check.kind === "read" && Object.isFrozen(check.answer)).toBe(true);
    // At the request's maxRows the rows are read, and a smaller request bounds the answer by its own maxRows.
    const at = Array.from({ length: request.maxRows }, () => []);
    expect(refusalsOf({ kind: "rows", columns: [], rows: at })).toEqual([]);
    expect(
      checkAgentReadingAnswer(reading, { ...request, maxRows: 2 }, { kind: "rows", columns: [], rows: at }),
    ).toEqual({
      kind: "read",
      answer: { kind: "over-ceiling" },
    });
    // The members beside the rows are read first, and refused as any answer's.
    expect(refusalsOf({ kind: "rows", columns: "c", rows: past })).toEqual([
      { rule: "agent-reading-answer-unreadable", pointer: "/columns" },
    ]);
  });
});
