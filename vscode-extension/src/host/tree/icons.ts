// The Connections tree's icons (part 3, "Icons"): each engine's logo from media/engines/index.json, which
// scripts/engine-icons.tsx writes at build time from the bundled engines and the icons the bundled packages declare,
// its label from the backend's served engine list or that index, the neutral codicon of a type that index does not
// hold, and the codicon of every other node. The engine lookup is membership in that generated file, never a branch on a type id.
import * as vscode from "vscode";
import type { ObjectRole } from "@/lib/db/types";
import type { BackendCatalog } from "../backend-catalog";
import type { TreeNode } from "./nodes";

/** media/engines/index.json as the build wrote it. */
export type EngineIndex = Readonly<Record<string, { readonly label: string }>>;

function notAnIndex(why: string): Error {
  return new Error(`media/engines/index.json is not an engine index: ${why}.`);
}

/** Parses the file's text; throws "media/engines/index.json is not an engine index: <why>." on anything but an object of { label: string } objects. */
export function readEngineIndex(text: string): EngineIndex {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw notAnIndex((error as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw notAnIndex("it is not an object");
  for (const [type, entry] of Object.entries(parsed)) {
    if (typeof entry !== "object" || entry === null || typeof (entry as { label?: unknown }).label !== "string") {
      throw notAnIndex(`${type} has no string label`);
    }
  }
  return parsed as EngineIndex;
}

/**
 * The codicon of a type the VSIX's logo index does not hold: an engine of a package the VSIX does not bundle, or of a
 * bundled package that declares no icon (docs/providers/CONTRACT.md, clause M-92). One for every such type, so the icon
 * tells nothing about the engine.
 */
export const NEUTRAL_ENGINE_ICON = "database";

/**
 * An engine's logo by membership in the generated index, and its label by the current backend's served engine list
 * first, never a branch on a type id. A bundled engine always has an index entry, since the build fails unless
 * DB_UI_CONFIG and SHIPPED_DATABASE_TYPES hold the same set (scripts/engine-icons.tsx), and so does each engine of a
 * bundled package that declares an icon, so only another type (an engine whose package declares no icon or is not
 * bundled, an unknown or a mistyped id) is drawn with NEUTRAL_ENGINE_ICON. readEngineIndex still refuses an index of the
 * wrong shape.
 */
export class EngineIcons {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly index: EngineIndex,
    /** The backend's served engine list, read only as it is kept now: a label never starts a backend. */
    private readonly catalog: Pick<BackendCatalog, "current">,
  ) {}

  /** The two generated files of an indexed type, else the neutral codicon. */
  iconPath(type: string): { readonly light: vscode.Uri; readonly dark: vscode.Uri } | vscode.ThemeIcon {
    if (!Object.hasOwn(this.index, type)) return new vscode.ThemeIcon(NEUTRAL_ENGINE_ICON);
    return {
      light: vscode.Uri.joinPath(this.extensionUri, "media", "engines", `${type}.light.svg`),
      dark: vscode.Uri.joinPath(this.extensionUri, "media", "engines", `${type}.dark.svg`),
    };
  }

  /**
   * The display name the current backend's engines/list answer carries for a type it lists (a package engine's
   * declared one included), else the index's label of an indexed type (a bundled engine before any backend answered),
   * else the type itself.
   */
  label(type: string): string {
    const served = this.catalog.current()?.engines.find((engine) => engine.type === type);
    if (served !== undefined) return served.label;
    return Object.hasOwn(this.index, type) ? this.index[type].label : type;
  }
}

/** Each role's codicon (builder's call in part 3): exhaustive, so a role LibreDB adds fails the typecheck. */
export const ROLE_ICONS: Readonly<Record<ObjectRole, string>> = {
  relation: "table",
  routine: "symbol-method",
  attached: "symbol-method",
  group: "folder-library",
  config: "file-code",
};

/** Every node but a connection, whose icon is its engine logo, or the neutral codicon, from EngineIcons. */
export type IconNode = Exclude<TreeNode, { readonly node: "connection" }>;

/** The codicon of every node but a connection; undefined for an empty node and an object with no role. */
export function nodeIcon(node: IconNode): vscode.ThemeIcon | undefined {
  switch (node.node) {
    case "invalid":
      return new vscode.ThemeIcon("error");
    case "container":
      return new vscode.ThemeIcon("symbol-namespace");
    case "group":
    case "folder":
      return new vscode.ThemeIcon("folder");
    case "object":
      return node.role === undefined ? undefined : new vscode.ThemeIcon(ROLE_ICONS[node.role]);
    case "column":
      return new vscode.ThemeIcon(node.column.isPrimary ? "key" : "symbol-field");
    case "empty":
      return undefined;
    case "error":
      return new vscode.ThemeIcon("error", new vscode.ThemeColor("list.errorForeground"));
  }
}
