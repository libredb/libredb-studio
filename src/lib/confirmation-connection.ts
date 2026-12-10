import type { DatabaseConnection } from "@/lib/types";

/**
 * A confirmation runs only on the connection it was raised on.
 *
 * A dialog that asks the operator to confirm a run (a Terminate, a whole-database operation, a typed or per-row
 * maintenance dialog) records the connection shown when it opens. The connection shown can change while the dialog is
 * open without the operator: another tab deletes the connection, or a storage sync drops it, and the page shows the
 * next one. So at confirm time the handler that sends asks `confirmationRefusal` first, and sends nothing when it
 * answers a sentence. The connection is compared by id only: an edited connection keeps its id and is the same one.
 */

/** The connection a confirmation was raised on: its id, which decides, and the name and database the dialog draws. */
export type RaisedOn = Readonly<Pick<DatabaseConnection, "id" | "name" | "database">>;

/** The title of the notification that says a confirmation was refused. */
export const CONFIRMATION_REFUSED_TITLE = "Confirmation Refused";

/** The connection a confirmation opened now is raised on: a copy, so a later edit of the record cannot move it. */
export function raisedOn(connection: DatabaseConnection): RaisedOn {
  return { id: connection.id, name: connection.name, database: connection.database };
}

/** A connection's name as a sentence writes it: an empty name is said, not left as a gap. */
function spoken(name: string): string {
  return name === "" ? "a connection with no name" : name;
}

/**
 * Why a confirmation raised on `raised` must not run with `current` shown now, or null when it may: both name the same
 * connection id, or neither names a connection.
 */
export function confirmationRefusal(
  raised: RaisedOn | null,
  current: Pick<DatabaseConnection, "id" | "name"> | null,
): string | null {
  if ((raised?.id ?? null) === (current?.id ?? null)) return null;
  const confirmed = raised === null ? "with no connection selected" : `for ${spoken(raised.name)}`;
  const now =
    current === null ? "no connection is selected now" : `the connection selected now is ${spoken(current.name)}`;
  return `Nothing was run: this was confirmed ${confirmed}, and ${now}.`;
}
