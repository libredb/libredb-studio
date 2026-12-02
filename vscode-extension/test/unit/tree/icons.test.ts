import assert from "node:assert/strict";
import type { ObjectKindSpec, ObjectRole } from "@/lib/db/types";
import {
  EngineIcons,
  type IconNode,
  NEUTRAL_ENGINE_ICON,
  nodeIcon,
  ROLE_ICONS,
  readEngineIndex,
} from "../../../src/host/tree/icons";
import type { EngineCatalog, EngineForm } from "../../../src/protocol";
import { PG } from "../../fakes/profiles";
import { ThemeIcon, Uri } from "../../fakes/vscode";

const TABLE: ObjectKindSpec = { id: "table", role: "relation", label: "Table", labelPlural: "Tables" };
const ORDERS = { path: ["public", "orders"], name: "orders", kind: "table" };
const base = { connectionId: PG.id };

function objectNode(role: ObjectRole | undefined): IconNode {
  return { ...base, id: "o/x", node: "object", object: ORDERS, kindLabel: "Table", role, hasColumns: true };
}

function column(isPrimary: boolean): IconNode {
  return {
    ...base,
    id: "l/x",
    node: "column",
    object: ORDERS,
    column: { name: "id", type: "integer", nullable: false, isPrimary },
  };
}

describe("tree icons", () => {
  describe("readEngineIndex", () => {
    it("reads an object of labels", () => {
      assert.deepEqual(readEngineIndex('{"postgres":{"label":"PostgreSQL"}}'), { postgres: { label: "PostgreSQL" } });
    });

    for (const text of ["[]", '{"postgres":{}}', '{"postgres":{"label":3}}', "not json", "null", '{"postgres":"x"}']) {
      it(`refuses ${text}`, () => {
        assert.throws(
          () => readEngineIndex(text),
          (error: Error) => error.message.startsWith("media/engines/index.json is not an engine index:"),
        );
      });
    }
  });

  describe("EngineIcons", () => {
    const icons = new EngineIcons(
      Uri.file("/ext"),
      { postgres: { label: "PostgreSQL" } },
      { current: () => undefined },
    );

    it("answers the two generated files of a listed type", () => {
      const path = icons.iconPath("postgres") as { light: Uri; dark: Uri };
      assert.ok(!(path instanceof ThemeIcon));
      assert.equal(path.light.fsPath, "/ext/media/engines/postgres.light.svg");
      assert.equal(path.dark.fsPath, "/ext/media/engines/postgres.dark.svg");
    });

    it("a type the engine index does not hold gets the neutral icon", () => {
      assert.equal(NEUTRAL_ENGINE_ICON, "database");
      for (const type of ["acmestore", "constructor", "__proto__"]) {
        const path = icons.iconPath(type);
        assert.ok(path instanceof ThemeIcon, type);
        assert.equal(path.id, NEUTRAL_ENGINE_ICON, type);
      }
    });

    it("answers a listed type's label, and an unlisted type's id", () => {
      assert.equal(icons.label("postgres"), "PostgreSQL");
      for (const type of ["acmestore", "constructor", "__proto__"]) assert.equal(icons.label(type), type);
    });

    it("a served engine's label is its display name", () => {
      let current: EngineCatalog | undefined;
      const served = (type: string, label: string) => ({ type, label }) as EngineForm;
      const named = new EngineIcons(
        Uri.file("/ext"),
        { postgres: { label: "PostgreSQL" } },
        { current: () => current },
      );
      // No backend answered yet: the index's label of a bundled engine, the id of any other.
      assert.equal(named.label("acmestore"), "acmestore");
      assert.equal(named.label("postgres"), "PostgreSQL");
      current = {
        engines: [served("acmestore", "Acme Store"), served("postgres", "PostgreSQL (served)")],
        pasteFormats: "",
      };
      assert.equal(named.label("acmestore"), "Acme Store");
      assert.equal(named.label("postgres"), "PostgreSQL (served)");
      // An id the served list does not hold, a prototype key among them, is named as before.
      for (const type of ["acmeother", "constructor", "__proto__"]) assert.equal(named.label(type), type);
      // The answer of a backend that is no longer the current one is not read: current() answers none.
      current = undefined;
      assert.equal(named.label("acmestore"), "acmestore");
    });
  });

  describe("nodeIcon", () => {
    const cases: [string, IconNode, string | undefined][] = [
      [
        "a container",
        {
          ...base,
          id: "k/x",
          node: "container",
          container: { path: ["p"], name: "p", level: 0 },
          levelLabel: "Schema",
        },
        "symbol-namespace",
      ],
      [
        "a group",
        {
          ...base,
          id: "g/x",
          node: "group",
          containerPath: [],
          group: { id: "g", label: "G" },
          kinds: [],
          counts: undefined,
        },
        "folder",
      ],
      ["a folder", { ...base, id: "f/x", node: "folder", containerPath: [], kind: TABLE }, "folder"],
      ["a relation", objectNode("relation"), "table"],
      ["a routine", objectNode("routine"), "symbol-method"],
      ["an attached object", objectNode("attached"), "symbol-method"],
      ["a group object", objectNode("group"), "folder-library"],
      ["a config object", objectNode("config"), "file-code"],
      ["a primary key column", column(true), "key"],
      ["a column", column(false), "symbol-field"],
      ["an invalid entry", { id: "i/1", node: "invalid", reason: "R" }, "error"],
      ["an error", { ...base, id: "x/x", node: "error", message: "boom" }, "error"],
      ["an empty node", { ...base, id: "n/x", node: "empty", label: "No Tables" }, undefined],
      ["an object with no role", objectNode(undefined), undefined],
    ];

    for (const [what, node, id] of cases) {
      it(`gives ${what} ${id ?? "no icon"}`, () => {
        assert.equal(nodeIcon(node)?.id, id);
      });
    }

    it("colours the error node and leaves the invalid one uncoloured", () => {
      assert.equal(nodeIcon({ ...base, id: "x/x", node: "error", message: "boom" })?.color?.id, "list.errorForeground");
      assert.equal(nodeIcon({ id: "i/1", node: "invalid", reason: "R" })?.color, undefined);
    });

    it("maps every role", () => {
      assert.deepEqual(ROLE_ICONS, {
        relation: "table",
        routine: "symbol-method",
        attached: "symbol-method",
        group: "folder-library",
        config: "file-code",
      });
    });
  });
});
