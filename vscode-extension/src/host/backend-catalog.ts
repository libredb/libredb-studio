// The catalogue a backend answered engines/list with, kept per backend process, since a backend's catalog can change
// between its starts (M6). Add Connection reads it, and the Connections tree reads the current one to draw a profile's
// availability, so the host holds no engine list of its own.
import * as vscode from "vscode";
import type { EngineCatalog } from "../protocol";
import type { ServedCatalog } from "./backend-client";
import type { BackendLink } from "./backend-supervisor";

/**
 * The last answer is kept with the generation of the child that answered it, and is current while `link`'s generation
 * equals it; once the supervisor has started a new backend it is stale, and the next read loads again. After a crash
 * the kept answer stays current until the supervisor starts the next backend, whose generation makes it stale.
 */
export class BackendCatalog implements vscode.Disposable {
  private kept: ServedCatalog | undefined;
  private readonly changes = new vscode.EventEmitter<void>();
  /** Fired each time read keeps a new answer; never for a cached answer or a failed load. */
  readonly onDidChange: vscode.Event<void> = this.changes.event;

  constructor(
    private readonly link: Pick<BackendLink, "generation">,
    private readonly load: () => Promise<ServedCatalog>,
  ) {}

  /** The current answer, loading it (which starts a backend when none runs) when none is kept; a failed load is not kept, and concurrent reads each load. */
  async read(): Promise<EngineCatalog> {
    const current = this.current();
    if (current !== undefined) return current;
    this.kept = await this.load();
    this.changes.fire();
    return this.kept.catalog;
  }

  /** The kept answer while it is the current backend's, else undefined; never loads, so it never starts a backend. */
  current(): EngineCatalog | undefined {
    return this.kept !== undefined && this.kept.generation === this.link.generation ? this.kept.catalog : undefined;
  }

  dispose(): void {
    this.changes.dispose();
  }
}

/** Whether the catalogue lists an engine of exactly this type: no normalisation, and a prototype key is no engine. */
export function listsEngine(catalog: EngineCatalog, type: string): boolean {
  return catalog.engines.some((engine) => engine.type === type);
}
