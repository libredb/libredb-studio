/**
 * Why a request to an HTTP-speaking engine never got an answer, in the user's terms (#1431).
 *
 * The wording is the SDK's (`describeFetchFailure`, `networkFailureKind` and `NetworkFailureKind` of
 * `@libredb/provider-sdk/net`), where its measured shapes are written down; this module re-exports it for the
 * providers that still import it here, so a legacy provider and a provider package word one failure alike.
 */
export { describeFetchFailure, type NetworkFailureKind, networkFailureKind } from "@libredb/provider-sdk/net";
