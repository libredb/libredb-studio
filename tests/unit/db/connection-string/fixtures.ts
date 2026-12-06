/** The smallest valid seed entry for a type, after `validConn` in `tests/unit/seed/types.test.ts`. */
export function seedBase(type: string): Record<string, unknown> {
  return {
    id: "test-pg",
    name: "Test PG",
    type,
    host: "localhost",
    port: 5432,
    roles: ["admin"],
  };
}
