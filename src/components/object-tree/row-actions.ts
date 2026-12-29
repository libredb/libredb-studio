/**
 * What one tree row may be asked to do, derived from the provider's DECLARATION (#789).
 *
 * Pure and DOM-free, for the reason `flatten.ts` is: the gating is the whole of the
 * decision, so it is decided where a test can put a declaration in and read a list of
 * action ids out, rather than through a rendered menu.
 *
 * Six actions lost their only entry point when the sidebar stopped rendering the flat
 * explorer, whose row menu lives on in `src/components/schema-explorer/TableItem.tsx` for
 * the mobile schema tab. That menu had to ask `capabilities.tablesAreDerivedGroupings` and
 * two hardcoded maintenance slots, because a flat table list carries no statement about
 * what a row IS. A tree row carries its kind, so every gate here reads the declaration for
 * that kind instead:
 *
 * - `role === "relation"` for anything that addresses rows: a routine is not selected from,
 *   not profiled and not analyzed.
 * - `offersTestDataGeneration` for the one action that writes rows: the kind's
 *   `acceptsRowWrites` AND the engine's own `supportsTestDataGeneration` (#1468). It used to
 *   borrow the results grid's `supportsInlineRowEdit` for the engine half, which is about an
 *   `UPDATE ... SET` and kept the generator off a document engine, whose collection takes
 *   its own batch insert. The mobile `TableItem.tsx` asks the same predicate.
 * - `maintenanceControl(..., "perEntity")` for the two maintenance items, which is the same
 *   gate the admin Operations tab and the monitoring Tables tab ask (#496), so three
 *   surfaces cannot disagree about what a provider declared.
 * - `offersColumnProfiling` and `offersCodeGeneration` for the two actions whose destination
 *   speaks only some query languages: `POST /api/db/profile` builds SQL, or reads the requests a package's dialect
 *   writes, a count among them, and the code generator maps columns onto table and document models, so a metric of a metrics
 *   query language is offered neither (#1085). Both sit beside `maintenanceControl` in `src/lib/db/types.ts`,
 *   and the mobile menu asks the same two. Their dialect half, with Generate Count Query's, is the
 *   engine's dialect row as its catalog entry states it (`TreeRowActionContext.dialect`), never a
 *   lookup of the dialect the capabilities name.
 *
 * Never the kind ID and never the database type id. `tests/unit/lib/no-engine-branches.test.ts` forbids the second inside
 * `src/lib/db`, and the object model exists so the UI does not need the first.
 *
 * ONE gate of the flat menu has a successor of its own, and it was the only one that was not
 * a statement about a KIND until the two language gates above joined it. `TableItem.tsx`
 * withheld three items whenever `capabilities.tablesAreDerivedGroupings` was true - Profile,
 * Generate Test Data and the two per-row maintenance links - because those rows are key-prefix
 * groupings a server derived from a bounded scan rather than objects anybody named. Since #1085
 * (decision D-M) it asks this file's row-write rule for Generate Test Data instead, and still
 * asks the flag for the other two. It does NOT withhold Generate Query,
 * and that is right rather than an oversight: a key-value engine's generator answers
 * `SCAN 0 MATCH user:* COUNT 50` for a prefix group, a runnable command against exactly the
 * keys the row summarises (`src/lib/query-generators.ts`), and the row click that opens data
 * runs the same thing. Measured in the source on 2026-09-11 while Task 20 migrated that engine; an
 * earlier version of this note said Generate Query was withheld, and it was not.
 *
 * Two of the three therefore need no new gate: a derived grouping declares no
 * `acceptsRowWrites`, so the test-data and create items are already withheld; such an engine
 * declares its one maintenance operation as `perEntity: false` or declares none
 * (`supportsMaintenance: false`), so `maintenanceControl` withholds those.
 * PROFILE is the one that has no kind-level
 * declaration behind it - profiling needs an ADDRESSABLE object, while every other relation
 * action here needs only a pattern - so it reads the same engine-wide flag the flat menu
 * read. A provider whose relation rows are key-prefix groupings sets it, and it
 * is read `=== true` here for the reason its own docblock gives: absent means ordinary
 * objects. Standing ruling 4 against #789 Tasks 20 and 23.
 */

import {
  Bot,
  ChartColumn,
  Code,
  FileCode,
  Funnel,
  Hash,
  KeyRound,
  Play,
  Plus,
  Search,
  Trash2,
  WandSparkles,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import {
  findKind,
  isKindWord,
  kindAcceptsRowWrites,
  kindHasSource,
  offersTestDataGeneration,
  rowActionsForKind,
} from "@/lib/db/object-kinds";
import {
  declaredEntityOperations,
  maintenanceControl,
  type DialectOffers,
  offersCodeGeneration,
  offersColumnProfiling,
  offersCountQuery,
  type DatabaseObject,
  type ObjectKindSpec,
  type ProviderCapabilities,
  type ProviderLabels,
} from "@/lib/db/types";
import type { TreeRowModel } from "./flatten";

/**
 * What a shell can do with a row. An ABSENT handler is an action that shell does not
 * have, and it is simply not offered: the embedded workspace mounts no maintenance page
 * and no create-table modal, so it passes neither and the tree draws neither. That is the
 * same rule `ObjectTree.onLoad` already uses, and it keeps the tree from knowing which
 * shell it is in.
 */
export interface TreeRowActionHandlers {
  /** Put a generated statement in a new tab WITHOUT running it. */
  readonly onGenerateSelect?: (object: DatabaseObject) => void;
  /** Prepare a count in the editor; a full-table scan must remain an explicit Run. */
  readonly onGenerateCount?: (object: DatabaseObject) => void;
  readonly onProfileObject?: (object: DatabaseObject) => void;
  readonly onGenerateCode?: (object: DatabaseObject) => void;
  /** Generates rows and can run them, which is why it is gated on `offersTestDataGeneration`. */
  readonly onGenerateTestData?: (object: DatabaseObject) => void;
  /** Deep-links to the maintenance surface with this object named. */
  readonly onOpenMaintenance?: (object: DatabaseObject) => void;
  /**
   * Create an object of this folder's kind IN THIS FOLDER'S CONTAINER, whose path it is
   * handed (`[]` on an engine with no container level). It used to take no target, and the
   * table then landed in the session's default container whichever folder was clicked:
   * measured on one shipped engine, Create Table under `e2e_other` created `e2e.ct_other` (#1391).
   */
  readonly onCreateObject?: (container: readonly string[]) => void;
  /**
   * Open this object's DEFINITION TEXT, read-only (#789 Phase 2).
   *
   * The one handler here that no shell is obliged to have. A shell that cannot mount the
   * source viewer simply does not pass it and the item is not drawn, which is the same rule
   * the maintenance and create handlers already follow.
   */
  readonly onViewSource?: (object: DatabaseObject) => void;
  /**
   * Show this row's key pattern in the surface built for walking it.
   *
   * A fifth thing a shell may or may not have, for the same reason as the four above: the key
   * browser is one mount's business, and a shell that shows no keys panel simply does not pass
   * this and no row offers the item.
   */
  readonly onBrowseKeys?: (object: DatabaseObject) => void;
  /**
   * Run one of the row actions the provider declared on this object's kind (`ProviderCapabilities.rowActions`),
   * by its id, in a new tab of its own. A shell that cannot open and run a tab does not pass it, and no
   * declared action is drawn.
   */
  readonly onRowAction?: (object: DatabaseObject, actionId: string) => void;
  /**
   * Ask the agent about a relation (#3892). The second argument is the engine's own word for it, as the item says it. A
   * shell without an agent does not pass it.
   */
  readonly onAskAgent?: (object: DatabaseObject, objectKind: string) => void;
  /**
   * Why Studio writes no generated statement for the active engine's objects, or null where it writes them: the
   * sentence `generatorRefusalFor` (src/lib/query-generators.ts) answers for the engine's catalog entry. Where it is a
   * sentence, Generate Query and Generate Count Query are still drawn, disabled with it, so the reader learns why rather
   * than finding the items gone.
   */
  readonly statementsRefused?: string | null;
}

/** One item of a row's menu. `id` is stable and is what a test asserts; `label` is read. */
export interface TreeRowAction {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  /** Why the item does nothing, drawn beside it disabled; absent on an item that runs. */
  readonly refusal?: string;
  run(): void;
}

export interface TreeRowActionContext {
  readonly row: TreeRowModel;
  /** The object an object row was built from. Absent on a folder, and on a cache miss. */
  readonly object?: DatabaseObject;
  readonly capabilities: ProviderCapabilities;
  /**
   * The engine's dialect row, from its catalog entry; null where it states none. Generate Count Query, Profile and
   * Generate Code read it.
   */
  readonly dialect: DialectOffers | null;
  /** The engine's own wording. Only the maintenance items read it. */
  readonly labels?: ProviderLabels;
  readonly handlers: TreeRowActionHandlers;
  /**
   * The connection is marked read-only. Its provider refuses every maintenance operation, so the maintenance items
   * are withheld: each only opens the page that would send one (#1418).
   */
  readonly readOnly?: boolean;
}

export function rowActions({
  row,
  object,
  capabilities,
  dialect,
  labels,
  handlers,
  readOnly = false,
}: TreeRowActionContext): readonly TreeRowAction[] {
  // A COLUMN row is not an object and is not addressable as one. The `kind === undefined` guard
  // below already answers nothing for it, because a column row carries no kind id; this line is
  // the STATEMENT of that, so a later change to how a column row addresses itself cannot turn a
  // cache miss into the parent table's whole menu offered against one of its columns. The shape
  // that would be: `objectFor` resolving the parent and `objectActions` offering "Vacuum Table"
  // on `order_id`, with the table's status and row count drawn on the column row beside it.
  if (row.kind === "column" || row.kind === "constraint") return [];
  const kind = row.kindId === undefined ? undefined : findKind(capabilities, row.kindId);
  // A container row, and a row whose kind the provider does not declare. Neither can be
  // reasoned about from a declaration that is not there.
  if (kind === undefined) return [];
  if (row.kind === "folder") return folderActions(row.path, kind, capabilities, handlers);
  // An object row whose object the cache no longer holds: an action with no target is
  // worse than no action, because it looks like it addresses the row under the pointer.
  return object === undefined ? [] : objectActions(object, kind, capabilities, dialect, labels, handlers, readOnly);
}

function objectActions(
  object: DatabaseObject,
  kind: ObjectKindSpec,
  capabilities: ProviderCapabilities,
  dialect: DialectOffers | null,
  labels: ProviderLabels | undefined,
  handlers: TreeRowActionHandlers,
  readOnly: boolean,
): readonly TreeRowAction[] {
  const actions: TreeRowAction[] = [];
  const isRelation = kind.role === "relation";

  // The two generated statements carry the engine's refusal, where its entry's forms are ones Studio does not run.
  const refused = handlers.statementsRefused ?? null;
  const refusal = refused === null ? {} : { refusal: refused };

  const select = handlers.onGenerateSelect;
  if (isRelation && select !== undefined) {
    actions.push({
      id: "generate-select",
      label: labels?.generateAction ?? "Generate Query",
      icon: Funnel,
      ...refusal,
      run: () => select(object),
    });
  }

  const count = handlers.onGenerateCount;
  if (isRelation && count !== undefined && offersCountQuery(capabilities, dialect)) {
    actions.push({
      id: "generate-count",
      label: "Generate Count Query",
      icon: Hash,
      ...refusal,
      run: () => count(object),
    });
  }

  // Profile asks two engine-wide facts rather than a per-kind one: see the note at the top of
  // this file. A key-value engine's `user:*` row is a grouping this server summarised, so the profiler has
  // no object to run its per-column statistics against (#427); and the profile route builds
  // SQL, or reads the requests a package's dialect writes, so any other language is not offered it (#1085).
  const profile = handlers.onProfileObject;
  if (
    isRelation &&
    profile !== undefined &&
    capabilities.tablesAreDerivedGroupings !== true &&
    offersColumnProfiling(capabilities, dialect)
  ) {
    actions.push({ id: "profile", label: `Profile ${kind.label}`, icon: ChartColumn, run: () => profile(object) });
  }

  // Generate Code names the row rather than addressing it, so a derived grouping keeps it
  // (#427); the language gate withholds it where the columns model no stored record (#1085).
  const generateCode = handlers.onGenerateCode;
  if (isRelation && generateCode !== undefined && offersCodeGeneration(capabilities, dialect)) {
    actions.push({ id: "generate-code", label: "Generate Code", icon: Code, run: () => generateCode(object) });
  }

  // The kind takes row writes and the engine takes the generator's rows (#1468).
  const testData = handlers.onGenerateTestData;
  if (testData !== undefined && offersTestDataGeneration(capabilities, kind.id)) {
    actions.push({
      id: "generate-test-data",
      label: "Generate Test Data",
      icon: WandSparkles,
      run: () => testData(object),
    });
  }

  const maintenance = handlers.onOpenMaintenance;
  if (isRelation && maintenance !== undefined && !readOnly) {
    // The row's KIND is asked as well: an operation may run on some relation kinds and not
    // others, one engine's statistics run refusing a view (#786).
    const analyze = maintenanceControl(capabilities, "analyze", "perEntity", kind.id);
    if (analyze.offered) {
      actions.push({
        id: "maintenance-analyze",
        label: analyze.label ?? labels?.analyzeAction ?? `Analyze ${kind.label}`,
        icon: Search,
        run: () => maintenance(object),
      });
    }
    // The redirect, not the literal `vacuum`: four providers point that wording at an
    // operation that is not a vacuum, and the page this item opens follows the same
    // redirect, so reading the literal here would withhold an item the destination has.
    const vacuum = maintenanceControl(capabilities, labels?.vacuumActionOperation ?? "vacuum", "perEntity", kind.id);
    if (vacuum.offered) {
      actions.push({
        id: "maintenance-vacuum",
        label: vacuum.label ?? labels?.vacuumAction ?? `Vacuum ${kind.label}`,
        icon: Trash2,
        run: () => maintenance(object),
      });
    }
    // Every declared operation outside `MaintenanceType` that runs on one object, in declaration order and in the
    // provider's words (spec 3.11). Each opens the same page on the same row as the two items above.
    for (const operation of declaredEntityOperations(capabilities, kind.id)) {
      actions.push({
        id: `maintenance-${operation.type}`,
        label: operation.label,
        icon: Wrench,
        run: () => maintenance(object),
      });
    }
  }

  /*
   * View Source, and the ONE gate in this file that does not ask the role (#789 Phase 2).
   *
   * Every action above addresses ROWS, which is why every one of them asks `role`. This one
   * addresses the definition TEXT, a different fact about a kind that the provider declares
   * as one, so the gate is the declaration for that kind and nothing else. No `isRelation`
   * conjunction, deliberately: the kinds this feature exists for carry `role: "routine"`,
   * `"attached"`, `"group"` and `"config"`, none of which has ever been offered a single
   * action, so a conjunction would withhold the item from exactly the rows it is for.
   *
   * The consequence is expected rather than a side effect: `ObjectTree.hasRowMenu` is
   * `actionsFor(row).length > 0`, so those rows now show the visible ellipsis trigger and
   * announce `aria-haspopup="menu"` for the first time. That single predicate is also what
   * keeps a visible trigger from ever opening an empty menu, which is why no second gate is
   * added beside it.
   *
   * LAST in the sequence, so no existing row's menu is reordered by this addition. On the
   * rows this feature is for it is the only item, so its position there is moot.
   *
   * Phase 3's EDIT gate is not this gate and must not be built from it: editing asks four
   * conjuncts, three of them per-PART facts that live in the opened tab's state rather than
   * on the row (a truncated part is not editable, and a refused part has no text at all).
   */
  const viewSource = handlers.onViewSource;
  if (viewSource !== undefined && kindHasSource(capabilities, kind.id)) {
    actions.push({ id: "view-source", label: "View Source", icon: FileCode, run: () => viewSource(object) });
  }

  /*
   * Browse Keys: the one action that opens ANOTHER READING of the same row rather than acting on
   * the object, and the one row it is for is a key prefix.
   *
   * TWO DECLARATIONS AND NO KIND ID, which is what makes this a gate rather than a special case.
   * `keyScan` says this engine has a key space AND that the shell has a panel for it — the row menu
   * never offers a destination that does not exist. `tablesAreDerivedGroupings` says the rows of its
   * relation kinds are prefixes a server summarised from a bounded scan rather than objects anybody
   * named, which is exactly the fact that makes a name like `user:*` a `MATCH` pattern and not a
   * table name. A key-value engine declares both; every catalog-backed engine declares neither, and its rows are
   * offered nothing here.
   *
   * `role` is asked as well, because a routine row is not a prefix even on an engine whose relation
   * rows are groupings. And the pattern is the object's own NAME, verbatim: `keyGrouping` already
   * built it with its `*`, so a caller that appended or stripped one would address different keys.
   *
   * THE SECOND REASON (Keys panel levels, spec 3.7): an engine that lists its key space one level at a
   * time may name, as `keyScan.levels.rootKind`, the kind whose rows are its key space's first segment,
   * an object store's bucket, and Browse Keys opens the panel on that row's folder. Still a declaration
   * and never a kind id written here. One condition pushes the item, so a row that meets both reasons
   * is offered it once.
   */
  const browseKeys = handlers.onBrowseKeys;
  const rootKind = capabilities.keyScan?.levels?.rootKind;
  if (browseKeys !== undefined && capabilities.keyScan !== undefined) {
    const groupingRow = isRelation && capabilities.tablesAreDerivedGroupings === true;
    if (groupingRow || rootKind === kind.id) {
      actions.push({ id: "browse-keys", label: "Browse Keys", icon: KeyRound, run: () => browseKeys(object) });
    }
  }

  /*
   * The provider's own row actions (Describe, Logs, List), the way Browse Keys reads
   * `keyScan.levels.rootKind`: the declaration names the kinds, so no kind id is written here and no
   * role is asked, because these exist for kinds no role-gated item above serves. LAST, so no existing
   * row's menu is reordered, and in declaration order, under ids no other item uses.
   */
  const runRowAction = handlers.onRowAction;
  if (runRowAction !== undefined) {
    for (const action of rowActionsForKind(capabilities, kind.id)) {
      actions.push({
        id: `row-action:${action.id}`,
        label: action.label,
        icon: Play,
        run: () => runRowAction(object, action.id),
      });
    }
  }

  // The agent answers about what holds rows, and names it in the engine's word, which the server takes as a word only. Under all the others, so no existing row's menu is reordered.
  const askAgent = handlers.onAskAgent;
  if (isRelation && askAgent !== undefined && isKindWord(kind.label)) {
    const noun = kind.label.toLowerCase();
    actions.push({ id: "ask-agent", label: `Ask about this ${noun}`, icon: Bot, run: () => askAgent(object, noun) });
  }
  return actions;
}

/**
 * A folder's own actions.
 *
 * Creating an object is offered on the FOLDER and not on the container, because the folder
 * is the row that names a kind: a container row would have to pick one of the kinds under
 * it. The gate is `role === "relation"` AND `acceptsRowWrites`, which together say "a kind
 * whose objects hold rows the engine can write" - what `CREATE TABLE` makes. A views
 * folder is a relation folder that declares no row writes, and an item there would open a
 * modal that cannot produce a view.
 *
 * And the engine's own `createTable`, the declaration the flat explorer already reads: a kind
 * that takes row writes says nothing about whether the engine declares a grammar for
 * `CreateTableModal`. One shipped engine is the case that showed it, with writable tables and no
 * grammar, where the item opened the form on another engine's DDL; an engine that declares no `createTable`
 * gets no item.
 *
 * `supportsInlineRowEdit` deliberately does NOT gate this one: that flag is the results
 * grid's inline editor, and the three engines that declare it false still create tables.
 */
function folderActions(
  container: readonly string[],
  kind: ObjectKindSpec,
  capabilities: ProviderCapabilities,
  handlers: TreeRowActionHandlers,
): readonly TreeRowAction[] {
  const create = handlers.onCreateObject;
  if (
    create === undefined ||
    capabilities.createTable === undefined ||
    kind.role !== "relation" ||
    !kindAcceptsRowWrites(capabilities, kind.id)
  )
    return [];
  return [{ id: "create", label: `Create ${kind.label}`, icon: Plus, run: () => create(container) }];
}
