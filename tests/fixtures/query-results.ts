import type { QueryResult } from "@/lib/types";

export const mockSelectResult: QueryResult = {
  rows: [
    { id: 1, name: "Alice", email: "alice@example.com" },
    { id: 2, name: "Bob", email: "bob@example.com" },
    { id: 3, name: "Charlie", email: "charlie@example.com" },
  ],
  fields: ["id", "name", "email"],
  rowCount: 3,
  executionTime: 12,
};
