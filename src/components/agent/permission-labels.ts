/** What the agent may do, in the words of the permission menu and of the login page (#3891). */
import type { AgentPermission } from "@/lib/agent/types";

export const PERMISSIONS: Readonly<Record<AgentPermission, { readonly name: string; readonly body: string }>> = {
  "read-data": {
    name: "Can read data",
    body: "Runs read-only queries to answer. It cannot change anything.",
  },
  "suggest-only": {
    name: "Only suggests queries",
    body: "Reads table and column names from the database. Does not read your rows and does not run the query it writes.",
  },
  "server-activity": {
    name: "Reads server activity",
    body: "Reads server activity. It reads what the server reports about itself and runs no query.",
  },
};
