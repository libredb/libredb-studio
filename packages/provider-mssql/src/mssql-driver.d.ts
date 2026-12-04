/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The `mssql` driver ships no type declarations of its own, and this package's sessions read it through the few names
 * below, each typed loosely, as Studio's own shim did (src/types/db-drivers.d.ts at 99045ca7a, moved here with the
 * provider). The session and the connection module are the only importers.
 */
declare module "mssql" {
  const mssql: any;
  namespace mssql {
    type ConnectionPool = any;
    type Transaction = any;
    type Request = any;
    type config = any;
    type IResult = any;
  }
  export = mssql;
}
