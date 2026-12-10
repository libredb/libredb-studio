/**
 * The kubectl dialect's row and what it writes: a tree click, Generate Command and each declared row action, as the
 * function table's request functions the manifest names (`editor.dialect.requestFunctions`), which Studio calls on its
 * server.
 *
 * tests/fixtures/legacy-generators.json holds what the legacy generators wrote (`KUBECTL_GENERATORS` of Studio's legacy
 * Kubernetes provider, on the branch's base tree) for each path of its corpus: the click, Generate Command and each row
 * action, written by the lane's generator from Studio's tree, never typed. Ported from Studio's legacy dialect and
 * history-mask tests with their titles where the body is the same call: a legacy `kubectlRowActionQuery` is the
 * package's function at the row action slot, handed what Studio hands it.
 */
import { describe, expect, test } from "bun:test";
import {
  type DialectRequestFunction,
  type DialectRowActionFunction,
  dialectRequestArguments,
  dialectRowActionArguments,
  readFunctionSlots,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { CREDENTIAL_FLAGS } from "../../src/commands";
import { kubectlGetQuery, kubectlRowActionQuery, kubectlSelectQuery, kubectlTableQuery } from "../../src/generators";
import { kubectlRefusal } from "../../src/guard";
import record from "../../src/index";
import legacy from "../fixtures/legacy-generators.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const dialect = engine?.editor.dialect;
if (dialect == null) throw new Error("The manifest states no dialect row.");
const functions = record.functions?.kubernetes ?? {};

/** A request function of the row, by its slot, from the entry's function table. */
function requestFunction(slot: "table" | "select"): DialectRequestFunction {
  const name = dialect?.requestFunctions?.[slot];
  if (name === undefined) throw new Error(`The dialect row names no ${slot} function.`);
  return functions[name] as DialectRequestFunction;
}

/** The row action function the row names, from the entry's function table. */
function rowActionFunction(): DialectRowActionFunction {
  const name = dialect?.requestFunctions?.rowAction;
  if (name === undefined) throw new Error("The dialect row names no row action function.");
  return functions[name] as DialectRowActionFunction;
}

/** What a row action writes for `path`, handed what Studio hands: the object's kind and the read-only mode. */
const action = (path: readonly string[], id: string, kind = "pods", readOnly = false): string | null =>
  rowActionFunction()(...dialectRowActionArguments(path, id, { kind, readOnly }));

describe("the kubectl dialect's records", () => {
  test("offers no profile, model, count statement or SQL export", () => {
    // The legacy row, less the generators Studio's catalog no longer holds for a package engine: the request
    // functions are the package's. The legacy row states its column profile, code generation and count offers as false
    // and its request templates as null, which the manifest leaves out, each its only spelling of none (#3247, #3252),
    // so the comparison is with the legacy row less those members; its SQL export offer, false, the manifest states as
    // the withholding (#3253).
    const { requestFunctions, ...row } = dialect;
    const { offersColumnProfiling, offersCodeGeneration, offersCountQuery, generators, offersSqlExport, ...legacyRow } =
      legacyDeclaration.editor.dialect;
    expect([offersColumnProfiling, offersCodeGeneration, offersCountQuery, generators, offersSqlExport]).toEqual([
      false,
      false,
      false,
      null,
      false,
    ]);
    expect(row).toEqual({ ...legacyRow, withholdsSqlExport: true } as never);
    for (const member of ["offersColumnProfiling", "offersCodeGeneration", "offersCountQuery", "generators"]) {
      expect([member, Object.hasOwn(row, member)]).toEqual([member, false]);
    }
    expect(row).toMatchObject({ name: "kubectl", withholdsSqlExport: true });
    expect(requestFunctions).toEqual({
      table: "kubectlTableQuery",
      select: "kubectlSelectQuery",
      rowAction: "kubectlRowActionQuery",
    });
    const slots = readFunctionSlots(engine as NonNullable<typeof engine>).names;
    for (const [slot, name] of Object.entries(requestFunctions ?? {}))
      expect(slots).toContainEqual({ slot: `/editor/dialect/requestFunctions/${slot}` as never, name });
    expect(functions.kubectlTableQuery).toBe(kubectlTableQuery);
    expect(functions.kubectlSelectQuery).toBe(kubectlSelectQuery);
    expect(functions.kubectlRowActionQuery).toBe(kubectlRowActionQuery);
  });

  test("the dialect declares exactly the console's credential flags", () => {
    expect(dialect.historyMask).toEqual({ credentialFlags: [...CREDENTIAL_FLAGS] });
  });

  test("a tree click and Generate Command write one get, never a MongoDB document", () => {
    const table = requestFunction("table");
    const select = requestFunction("select");
    expect(table(...dialectRequestArguments(["shop", "widgets.probe.libredb.dev"], []))).toBe(
      "kubectl get widgets.probe.libredb.dev -n shop",
    );
    expect(select(...dialectRequestArguments(["Cluster", "node/k3d-0"], []))).toBe("kubectl get node/k3d-0");
  });

  test("the click, Generate Command and every row action write legacy's statement for every path of the corpus", () => {
    const table = requestFunction("table");
    const select = requestFunction("select");
    const differing = legacy.rows.flatMap((row) => {
      const ours = {
        path: row.path,
        table: table(...dialectRequestArguments(row.path, [])),
        select: select(...dialectRequestArguments(row.path, [], { namesKey: false, readOnly: true })),
        rowActions: Object.fromEntries(Object.keys(row.rowActions).map((id) => [id, action(row.path, id)])),
      };
      return JSON.stringify(ours) === JSON.stringify(row) ? [] : [{ legacy: row, ours }];
    });
    expect(differing).toEqual([]);
    expect(legacy.rows.length).toBeGreaterThan(10);
  });

  test("every statement written for a row the action is declared for is one the parser runs", () => {
    // A built-in object's segment carries its kind (`pod/web`), and Describe is declared on every built-in kind, Logs
    // on pods; a custom resource type's segment names the type, and List is declared on it.
    for (const row of legacy.rows) {
      const segment = row.path[row.path.length - 1] as string;
      const declared = !segment.includes("/")
        ? ["list"]
        : segment.startsWith("pod/")
          ? ["describe", "logs"]
          : ["describe"];
      const written = [row.table, row.select, ...declared.map((id) => action(row.path, id))];
      for (const text of written) expect([text, kubectlRefusal(text ?? "")]).toEqual([text, undefined]);
    }
  });
});

describe("the row action statements", () => {
  test("Describe uses the stored name, which already carries its kind, with -n but not under Cluster", () => {
    expect(action(["shop", "pod/web-6f7d"], "describe")).toBe("kubectl describe pod/web-6f7d -n shop");
    expect(action(["Cluster", "clusterrole/system:aggregate-to-view"], "describe", "clusterroles")).toBe(
      "kubectl describe clusterrole/system:aggregate-to-view",
    );
  });

  test("Logs reads the last 50 lines of a pod, the rows a table's preview reads", () => {
    expect(action(["shop", "pod/web-1"], "logs")).toBe("kubectl logs pod/web-1 -n shop --tail=50");
  });

  test("List gets a custom resource type's objects, in the namespace or across the cluster", () => {
    expect(action(["shop", "widgets.probe.libredb.dev"], "list", "customresources")).toBe(
      "kubectl get widgets.probe.libredb.dev -n shop",
    );
    expect(action(["Cluster", "nodes.metrics.k8s.io"], "list", "customresources")).toBe(
      "kubectl get nodes.metrics.k8s.io",
    );
    expect(kubectlGetQuery(["Cluster", "nodes.metrics.k8s.io"])).toBe("kubectl get nodes.metrics.k8s.io");
  });

  test("an action the provider does not declare is a programming error", () => {
    // Studio calls the function only for an action the object model declares for the row's kind, so another one is
    // a caller that skipped that check, refused in legacy's words.
    expect(() => action(["shop", "pod/web"], "exec")).toThrow('Kubernetes declares no row action "exec"');
    expect(legacy.undeclared.refusal).toBe('Kubernetes declares no row action "exec"');
  });

  test("a read-only connection is written the same reads, since every row action reads", () => {
    for (const id of ["describe", "logs", "list"])
      expect(action(["shop", "pod/web-1"], id, "pods", true)).toBe(action(["shop", "pod/web-1"], id, "pods", false));
  });
});
