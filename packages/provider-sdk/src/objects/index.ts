/**
 * The pure order and spelling of object paths a provider lists its objects in: for now the order alone
 * (`comparePaths`), segment by segment with a prefix above every path that extends it.
 * It is pure and names no engine, and the entry imports nothing outside its own directory, so it loads in a browser
 * as on a server.
 * Studio orders its listings with the same function, so a provider package and Studio compute one order for one SDK
 * version: a package bundles its own copy of the SDK.
 */
export { comparePaths } from "./object-path";
