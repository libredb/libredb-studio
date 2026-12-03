// For the typecheck only: the child bundles root modules written against Bun's types.
// The etcd connection options read typeof Bun for runtimeReportsTlsCause.
// Declaring it here, rather than loading Bun's types, keeps Bun's globals out of extension code.
declare const Bun: unknown;
