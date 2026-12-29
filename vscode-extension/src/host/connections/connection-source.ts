// Where the backend client reads a connection at open (part 2, "Reading at open"): the profile checked against its
// engine's current engines/list answer, then joined to its secrets from SecretStorage, a secret this machine lacks
// asked for in a masked box, and Enter Credentials after an open the server refused. What the person types is stored
// only once connection/open has succeeded, and no typed value outlives the read it belongs to.
import type * as vscode from "vscode";
import { unknownTypeSentence } from "@/lib/db/type-id-sentences";
import type { EngineCatalog, EngineForm } from "../../protocol";
import type { BackendError, ConnectionSource, SourcedConnection } from "../backend-client";
import { type ConnectionStore, UnknownConnectionError } from "./connection-store";
import { fieldLabel, pathLabel } from "./field-prompts";
import { classesOf, openRefusal, type ProfileEntry, toWireConnection } from "./profile";

export const MISSING_SECRET_PROMPT =
  "Not stored on this machine. LibreDB stores it in VS Code's secret storage once the connection opens.";
export const REASK_PROMPT = "LibreDB replaces the stored value in VS Code's secret storage once the connection opens.";
export const ENTER_CREDENTIALS = "Enter Credentials";

/**
 * An open the person declined, by Escape in a secret prompt or by declining Enter Credentials (builder's call 12).
 * refusal is the open's error when the decline answered Enter Credentials, so a caller can still show why it failed.
 */
export class CredentialsNotGivenError extends Error {
  constructor(
    connectionName: string,
    readonly refusal?: BackendError,
  ) {
    super(`No credentials were given for ${connectionName}, so it stays not connected.`);
    this.name = "CredentialsNotGivenError";
  }
}

export interface SourceDeps {
  readonly store: Pick<ConnectionStore, "get" | "revision" | "readSecrets" | "storeSecrets">;
  /** BackendCatalog.read (src/host/backend-catalog.ts): the catalogue of the current backend process. */
  readonly catalog: () => Promise<EngineCatalog>;
  readonly window: Pick<typeof vscode.window, "showInputBox" | "showErrorMessage">;
  readonly workspace: Pick<typeof vscode.workspace, "isTrusted">;
}

export class ProfileConnectionSource implements ConnectionSource {
  constructor(private readonly deps: SourceDeps) {}

  revision(connectionId: string): number {
    return this.deps.store.revision(connectionId);
  }

  /**
   * The stored secrets, each missing one asked for; Escape rejects CredentialsNotGivenError with nothing stored. A
   * profile its engine's answer refuses rejects with the refusal's sentence before any secret is read or asked for.
   */
  async read(connectionId: string): Promise<SourcedConnection> {
    // Taken before any prompt: an edit while the person types leaves this open stale, so the next request reopens.
    const revision = this.deps.store.revision(connectionId);
    const entry = this.entry(connectionId);
    const form = await this.formOf(entry);
    const { values, missing } = await this.deps.store.readSecrets(connectionId);
    const typed = await this.ask(entry.name, form, missing, MISSING_SECRET_PROMPT);
    return this.sourced(entry, form, revision, { ...values, ...typed }, typed);
  }

  /** After an open answered AUTH_ERROR or CONNECTION_ERROR: undefined when the profile lists no secretFields, else every listed path asked again. */
  async reask(connectionId: string, error: BackendError): Promise<SourcedConnection | undefined> {
    const revision = this.deps.store.revision(connectionId);
    const entry = this.entry(connectionId);
    const paths = entry.secretFields ?? [];
    if (paths.length === 0) return undefined;
    const form = await this.formOf(entry);
    const choice = await this.deps.window.showErrorMessage(
      error.message,
      dialogOptions(error.fixStatement),
      ENTER_CREDENTIALS,
    );
    if (choice !== ENTER_CREDENTIALS) throw new CredentialsNotGivenError(entry.name, error);
    const typed = await this.ask(entry.name, form, paths, REASK_PROMPT, error);
    return this.sourced(entry, form, revision, typed, typed);
  }

  private entry(connectionId: string): ProfileEntry {
    const entry = this.deps.store.get(connectionId);
    if (entry === undefined) throw new UnknownConnectionError(connectionId);
    return entry;
  }

  /**
   * The engine of `entry` as the current engines/list answer lists it, once that answer admits the profile.
   *
   * @throws {Error} With the type's sentence (`unknownTypeSentence`) where the answer lists no engine
   * of the profile's type, else with `openRefusal`'s sentence where the profile does not hold to its engine's classes.
   */
  private async formOf(entry: ProfileEntry): Promise<EngineForm> {
    const { engines } = await this.deps.catalog();
    const form = engines.find((engine) => engine.type === entry.type);
    if (form === undefined) throw new Error(unknownTypeSentence(entry.type));
    const refusal = openRefusal(entry, form);
    if (refusal !== undefined) throw new Error(refusal);
    return form;
  }

  /**
   * One masked box per path, in order, titled with the engine's label for a field it declares for itself; Escape in any
   * of them declines the open, carrying the refusal a reask answers.
   */
  private async ask(
    name: string,
    form: EngineForm,
    paths: readonly string[],
    prompt: string,
    refusal?: BackendError,
  ): Promise<Record<string, string>> {
    const typed: Record<string, string> = {};
    for (const path of paths) {
      // oxlint-disable-next-line no-await-in-loop -- one box at a time: the person answers each before the next opens.
      const value = await this.deps.window.showInputBox({
        title: `${name}: ${labelOf(form, path)}`,
        prompt,
        password: true,
        ignoreFocusOut: true,
      });
      if (value === undefined) throw new CredentialsNotGivenError(name, refusal);
      typed[path] = value;
    }
    return typed;
  }

  private sourced(
    entry: ProfileEntry,
    form: EngineForm,
    revision: number,
    secrets: Readonly<Record<string, string>>,
    typed: Readonly<Record<string, string>>,
  ): SourcedConnection {
    return {
      params: {
        connection: toWireConnection(entry, secrets, classesOf(form)),
        posture: { allowExternalFileAccess: this.deps.workspace.isTrusted },
      },
      revision,
      // The client calls this once connection/open has succeeded, never otherwise.
      opened: async () => {
        if (Object.values(typed).some((value) => value !== "")) await this.deps.store.storeSecrets(entry.id, typed);
      },
    };
  }
}

/** A secret path's label: the engine's for a field it declares for itself, else `pathLabel`'s. */
function labelOf(form: EngineForm, path: string): string {
  const declared = form.fields.find((field) => field.name === path && field.declared !== null);
  return declared === undefined ? pathLabel(path) : fieldLabel(declared);
}

/** A modal dialog, with the fix statement as its detail when the answer carried one. */
function dialogOptions(fixStatement: string | undefined): vscode.MessageOptions {
  return fixStatement === undefined ? { modal: true } : { modal: true, detail: fixStatement };
}
