/**
 * The SDK's TLS failure classifier (`@libredb/provider-sdk/net`), which the cluster access review and the OpenShift OAuth
 * client read to tell a TLS failure from a network one. Server-only: the SDK module imports Node built-ins.
 */
export { isTlsFailureCode } from "@libredb/provider-sdk/net";
