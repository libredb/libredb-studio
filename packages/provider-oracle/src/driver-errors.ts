/**
 * The `oracledb` driver's error row: what its errors say, read by the package's classifier (`mapDriverError` in
 * ./errors): Thin-mode refusals (#538), the error numbers of a refused statement and of a refused caller, and the ORA-
 * words of a connection the listener refused and of a missing table. A copy of Studio's row
 * (src/lib/db/providers/sql/oracle-driver-errors.ts at 06446c4c0) but for two changes the package's Thin mode makes:
 * the Thick-mode client load failure (`describeOracleClientLoadFailure`) is not copied, since the package loads no
 * Oracle Client, and no Thin-mode refusal names Thick mode as its remedy any more.
 */
import type { AccessRefusal, DriverErrorClassifier } from "@libredb/provider-sdk/errors";

/**
 * What every Thin-mode refusal ends with, written once: the package bundles node-oracledb's Thin mode alone, so a
 * refusal's remedy is a change on the server or the account, never a client setting.
 */
const ORACLE_THIN_MODE_ONLY = "This Studio connects to Oracle in node-oracledb's Thin mode only.";

/**
 * Why node-oracledb's Thin mode refused this connection, or `null` if the error
 * is not a Thin-mode refusal at all.
 *
 * Until #538 only `NJS-138` was recognised. The rest fell through to the generic
 * retryable connection error, which tells the operator to try again for a
 * condition that will never clear on its own - the exact defect #228 fixed for
 * `NJS-138`.
 *
 * `message` is expected already lower-cased (`mapDriverError` does that once).
 */
export function describeOracleThinModeRefusal(message: string): string | null {
  if (message.includes("njs-138")) {
    return "Oracle server version predates 12.1, which Thin mode does not support";
  }
  if (message.includes("njs-116")) {
    return (
      "the account's password verifier is 10G-only, and Thin mode can only use a 12C verifier. " +
      "A DBA can fix this by resetting the account's password, which writes " +
      "a 12C verifier (given a suitable SQLNET.ALLOWED_LOGON_VERSION_SERVER)"
    );
  }
  if (message.includes("njs-533")) {
    return (
      "the server requires Oracle Native Network Encryption or data integrity checksumming, " +
      "which Thin mode does not implement"
    );
  }
  if (message.includes("njs-529")) {
    // ERR_WALLET_TYPE_NOT_SUPPORTED in the driver's lib/errors.js. Its text says
    // nothing about Thin mode, so the generic substring below never catches it,
    // and it is the one refusal here with a way out on the client: Thin mode
    // reads PEM, so converting the wallet is enough.
    return (
      "Thin mode reads only a PEM wallet, and this one is not PEM (typically an sso-only " +
      "cwallet.sso). Convert it to ewallet.pem " +
      "(orapki wallet pkcs12_to_pem, or openssl against the PKCS#12)"
    );
  }
  if (message.includes("njs-089")) {
    // Measured against node-oracledb 6.10.0's own source rather than assumed:
    // NJS-089 is raised for CLIENT-side features (heterogeneous pooling in
    // lib/thin/pool.js, some database object types in lib/thin/dbObject.js,
    // Advanced Queuing in aqArray.js and aqBase.js, a few protocol features in
    // withData.js). It is not the code for Kerberos, LDAP naming or a wallet.
    return "this uses a client-side feature Thin mode does not implement";
  }
  if (message.includes("not supported by node-oracledb in thin mode")) {
    return "the driver reports a feature Thin mode does not implement";
  }
  return null;
}

/**
 * Oracle error numbers for a statement the server parsed or ran and refused (#1427): unique
 * constraint (1), the `ORA-009xx` parse and name-resolution range, NOT NULL (1400, 1407),
 * invalid number (1722), a value larger than its column (1438, 12899), date format errors
 * (1830 to 1861), check and referential constraints (2290 to 2292) and a PL/SQL compilation
 * error (6550). Insufficient privileges (1031) is an access refusal (`ORACLE_ACCESS_REFUSALS`).
 */
function isOracleStatementError(errorNum: number): boolean {
  return (
    errorNum === 1 ||
    (errorNum >= 900 && errorNum <= 999) ||
    errorNum === 1400 ||
    errorNum === 1407 ||
    errorNum === 1438 ||
    errorNum === 1722 ||
    (errorNum >= 1830 && errorNum <= 1861) ||
    (errorNum >= 2290 && errorNum <= 2292) ||
    errorNum === 6550 ||
    errorNum === 12899
  );
}

/**
 * Oracle error numbers of an access refusal, from Oracle's error help: ORA-01031 insufficient privileges and ORA-01045
 * a user without CREATE SESSION; ORA-01017 an invalid credential, ORA-01005 a null password, ORA-28000 a locked
 * account and ORA-28001 an expired one.
 */
const ORACLE_ACCESS_REFUSALS: ReadonlyMap<number, AccessRefusal> = new Map([
  [1031, "privilege"],
  [1045, "privilege"],
  [1017, "credential"],
  [1005, "credential"],
  [28000, "credential"],
  [28001, "credential"],
]);

/**
 * `oracledb`'s row. Its Thin-mode refusals are read BEFORE the access refusals on purpose: NJS-116 carries no server
 * code and its own text is "password verifier type 0x... is not supported by node-oracledb in Thin mode", so the
 * `password` word would otherwise turn a configuration problem into "wrong credentials" and send the operator to reset
 * something that is not broken. The driver puts its error number in `errorNum` (`900` for `ORA-00900`). ORA-01017 is
 * an access refusal, and its words count where the error carries no code.
 */
export const ORACLE_DRIVER_ERRORS = Object.freeze({
  driver: "oracledb",
  configRefusal: (message: string, error: Error): string | null => {
    const reason = describeOracleThinModeRefusal(message);
    return reason ? `${reason}: ${error.message}. ${ORACLE_THIN_MODE_ONLY}` : null;
  },
  credentialWords: Object.freeze(["ora-01017"]),
  accessRefusal: (fields) =>
    typeof fields.errorNum === "number" ? ORACLE_ACCESS_REFUSALS.get(fields.errorNum) : undefined,
  carriesCode: (fields) => typeof fields.errorNum === "number",
  statementFault: (fields) =>
    typeof fields.errorNum === "number" && isOracleStatementError(fields.errorNum) ? true : undefined,
  late: (message: string, error: Error) => {
    if (message.includes("ora-12541") || message.includes("ora-12154") || message.includes("tns:")) {
      return { kind: "connection", message: `Failed to connect to Oracle: ${error.message}` };
    }
    if (message.includes("ora-00942")) {
      return { kind: "query", message: `Table or view does not exist: ${error.message}`, keepsPosition: false };
    }
    return undefined;
  },
} satisfies DriverErrorClassifier);
