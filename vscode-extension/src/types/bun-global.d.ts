// For the typecheck only: the child bundles root modules written against Bun's types.
// runtimeReportsTlsCause in the etcd and Oxia connection options reads typeof Bun.
// Declaring it here, rather than loading Bun's types, keeps Bun's globals out of extension code.
declare const Bun: unknown;
